import { MATCH_CAPACITY } from "./capacity-policy.ts";
import { MATCHMAKING_RULES, ticketExpiryDeadlineUs } from "./matchmaking-policy.ts";
import { RATING_CANDIDATE } from "./rating-candidate.ts";
import { ratingScopeKey } from "./rating-ledger-policy.ts";

/** Experimental server-side selection only. No reducer, scheduler, schema
 * or production matchmaking imports this module. Values require review. */
export const SKILL_MATCHMAKING_CANDIDATE = {
  version: "skill-matchmaking-v0",
  bands: [
    { waitMs: 0, radiusPoints: 100 },
    { waitMs: 15_000, radiusPoints: 150 },
    { waitMs: 30_000, radiusPoints: 250 },
    { waitMs: 60_000, radiusPoints: 400 },
  ],
  maxCandidates: MATCHMAKING_RULES.maxActiveQueuedTickets,
  maxSearchSteps: 8192,
} as const;

export type SkillTicket = Readonly<{
  id: bigint; accountId: bigint; identityKey: string; scopeKey: string;
  rating: number; minSlots: number; maxSlots: number;
  createdAtUs: bigint; expiresAtUs: bigint;
  // Derived from authoritative assignment and unsettled rating state, not client.
  busy: boolean;
}>;
export type ExcludedPair = Readonly<{ a: bigint; b: bigint }>;
export type SkillSearchResult<T> =
  | { kind: "matched"; group: T[]; searchSteps: number; pairChecks: number }
  | { kind: "waiting"; nextExpansionAtUs: bigint | null; searchSteps: number; pairChecks: number }
  | { kind: "budget_exhausted"; searchSteps: number; pairChecks: number };

function validId(id: bigint): boolean {
  return typeof id === "bigint" && id > 0n && id <= RATING_CANDIDATE.maxAccountId;
}

export function skillRadius(nowUs: bigint, createdAtUs: bigint): number {
  if (createdAtUs < 0n || nowUs < createdAtUs) throw new RangeError("Invalid skill search clock");
  const waitedUs = nowUs - createdAtUs;
  let radius: number = 0;
  for (const band of SKILL_MATCHMAKING_CANDIDATE.bands) {
    if (waitedUs >= BigInt(band.waitMs) * 1000n) radius = band.radiusPoints * RATING_CANDIDATE.pointsScale;
  }
  return radius;
}

function pairKey(a: bigint, b: bigint): string {
  return a < b ? a.toString()+":"+b.toString() : b.toString()+":"+a.toString();
}

function fifo(a: SkillTicket,b: SkillTicket): number {
  return a.createdAtUs < b.createdAtUs ? -1 : a.createdAtUs > b.createdAtUs ? 1 :
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** A conservative one-shot wake hint: only future band boundaries for live,
 * non-busy tickets with an unexcluded size-compatible counterpart. It does
 * not promise a match at that boundary. No wake at the final band or expiry.
 * Future orchestration also needs enqueue/cancel/capacity/settlement events. */
function nextExpansion<T extends SkillTicket>(live: readonly T[], blocked: Set<string>, nowUs: bigint): bigint | null {
  let next: bigint | null = null;
  for (const t of live) {
    if (!live.some(other => other.id !== t.id &&
      Math.max(other.minSlots,t.minSlots) <= Math.min(other.maxSlots,t.maxSlots) &&
      !blocked.has(pairKey(other.accountId,t.accountId)))) continue;
    for (const band of SKILL_MATCHMAKING_CANDIDATE.bands) {
      const at = t.createdAtUs + BigInt(band.waitMs)*1000n;
      if (at > nowUs && at < t.expiresAtUs && (next === null || at < next)) next = at;
    }
  }
  return next;
}

/**
 * Oldest feasible anchor, then largest mutually acceptable group for that
 * anchor, then lexicographic FIFO. Every pair must satisfy BOTH current
 * search radii and explicit server-supplied exclusions. No averaging that
 * hides extreme opponents. Candidate collection is already bounded by the
 * caller; reject rather than silently truncate over-cap input.
 *
 * Precompute at most C(64,2) pair checks. Bounded DFS counts each attempted
 * candidate extension, including rejected edges; never reports waiting if
 * budget exhausted. A future orchestrator needs a reviewed continuation
 * strategy (or tighter queue limit); repeatedly restarting an exhausted
 * search is not a liveness guarantee.
 */
export function selectSkillMatchCandidate<T extends SkillTicket>(
  tickets: readonly T[], seasonId: string, nowUs: bigint,
  excludedPairs: readonly ExcludedPair[] = [],
  searchBudget: number = SKILL_MATCHMAKING_CANDIDATE.maxSearchSteps,
): SkillSearchResult<T> {
  const rules = SKILL_MATCHMAKING_CANDIDATE;
  const scopeKey = ratingScopeKey(seasonId);
  if (nowUs < 0n || tickets.length > rules.maxCandidates ||
      !Number.isSafeInteger(searchBudget) || searchBudget < 1 || searchBudget > rules.maxSearchSteps)
    throw new RangeError("Invalid skill search bounds");
  if (excludedPairs.length > rules.maxCandidates*(rules.maxCandidates-1)/2)
    throw new RangeError("Too many pair exclusions");
  const ids = new Set<bigint>(), accounts = new Set<bigint>(), identities = new Set<string>();
  const live: T[] = [];
  for (const t of tickets) {
    if (!validId(t.id) || ids.has(t.id) || !validId(t.accountId) ||
        typeof t.identityKey !== "string" || !t.identityKey || t.identityKey.length > 128 ||
        t.scopeKey !== scopeKey || typeof t.busy !== "boolean" ||
        !Number.isInteger(t.rating) || t.rating < RATING_CANDIDATE.minRating || t.rating > RATING_CANDIDATE.maxRating ||
        !Number.isSafeInteger(t.minSlots) || !Number.isSafeInteger(t.maxSlots) ||
        t.minSlots < MATCH_CAPACITY.minSlots || t.maxSlots > MATCH_CAPACITY.publicMaxSlots || t.minSlots > t.maxSlots ||
        t.createdAtUs < 0n || t.createdAtUs > nowUs || t.expiresAtUs !== ticketExpiryDeadlineUs(t.createdAtUs))
      throw new RangeError("Invalid skill ticket");
    ids.add(t.id);
    if (nowUs >= t.expiresAtUs) continue;
    if (accounts.has(t.accountId) || identities.has(t.identityKey))
      throw new RangeError("Duplicate live skill assignment candidate");
    accounts.add(t.accountId); identities.add(t.identityKey);
    if (!t.busy) live.push(t);
  }
  const blocked = new Set<string>();
  for (const p of excludedPairs) {
    if (!validId(p.a) || !validId(p.b) || p.a === p.b) throw new RangeError("Invalid pair exclusion");
    blocked.add(pairKey(p.a,p.b));
  }
  live.sort(fifo);
  const radii = live.map(t=>skillRadius(nowUs,t.createdAtUs));
  const compatible = live.map(()=>live.map(()=>false));
  let pairChecks=0, searchSteps=0, exhausted=false;
  for(let i=0;i<live.length;i++)for(let j=i+1;j<live.length;j++){
    const a=live[i]!,b=live[j]!;
    pairChecks++;
    const ok = Math.abs(a.rating-b.rating)<=Math.min(radii[i]!,radii[j]!) &&
      !blocked.has(pairKey(a.accountId,b.accountId));
    compatible[i]![j]=ok; compatible[j]![i]=ok;
  }
  const accepts=(i:number,size:number)=>live[i]!.minSlots<=size&&size<=live[i]!.maxSlots;
  function extend(chosen:number[],next:number,size:number):number[]|null {
    if(chosen.length===size)return chosen;
    if(live.length-next<size-chosen.length)return null;
    for(let i=next;i<=live.length-(size-chosen.length);i++){
      if(searchSteps>=searchBudget){exhausted=true;return null;}
      searchSteps++;
      if(!accepts(i,size)||!chosen.every(j=>compatible[j]![i]))continue;
      const result=extend([...chosen,i],i+1,size);
      if(result||exhausted)return result;
    }
    return null;
  }
  for(let anchor=0;anchor<live.length;anchor++){
    for(let size=live[anchor]!.maxSlots;size>=live[anchor]!.minSlots;size--){
      const group=extend([anchor],anchor+1,size);
      if(group)return {kind:"matched",group:group.map(i=>live[i]!),searchSteps,pairChecks};
      if(exhausted)return {kind:"budget_exhausted",searchSteps,pairChecks};
    }
  }
  return {kind:"waiting",nextExpansionAtUs:nextExpansion(live,blocked,nowUs),searchSteps,pairChecks};
}
