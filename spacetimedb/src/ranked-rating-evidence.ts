import type { ReducerCtx } from "spacetimedb/server";
import type spacetimedb from "./schema.ts";
import { armRankedSettlementWake } from "./ranked-wakes.ts";
import { MATCH_CAPACITY } from "./sim/capacity-policy.ts";
import { RANKED_INTEGRATION_CANDIDATE } from "./sim/ranked-integration-candidate.ts";
import { RATING_CANDIDATE } from "./sim/rating-candidate.ts";
import { PLACEMENT_RULES } from "./sim/placement-policy.ts";
import type { RosterEntry } from "./sim/competitive-eligibility-policy.ts";
import { canonicalRatingInput, ratingScopeKey, ratingSnapshotKey } from "./sim/rating-ledger-policy.ts";

type Ctx = ReducerCtx<typeof spacetimedb.schemaType>;
type Roster = { rosterValid: boolean; entries: readonly RosterEntry[] };
type Entry = { accountId: bigint; ticketId: bigint; slot: number; memberId: bigint; factionId: bigint;
  minSlots: number; maxSlots: number; rating: number };

export const RANKED_SETTLEMENT_CANDIDATE = {
  maxAttempts: 3, leaseUs: 30_000_000n, retryDelayUs: 15_000_000n,
  inactiveDueUs: (1n << 63n) - 1n, maxGeneration: 0xffff_ffff,
} as const;

function validEntries(entries: readonly Entry[], size: number): boolean {
  return size >= MATCH_CAPACITY.minSlots && size <= MATCH_CAPACITY.publicMaxSlots &&
    entries.length === size && new Set(entries.map(e => e.accountId)).size === size &&
    new Set(entries.map(e => e.ticketId)).size === size &&
    new Set(entries.map(e => e.memberId)).size === size && new Set(entries.map(e => e.factionId)).size === size &&
    entries.every((e,i) => e.slot === i && e.accountId > 0n && e.ticketId > 0n && e.memberId > 0n && e.factionId > 0n &&
      e.minSlots >= MATCH_CAPACITY.minSlots && e.maxSlots <= MATCH_CAPACITY.publicMaxSlots &&
      e.minSlots <= size && size <= e.maxSlots &&
      Number.isInteger(e.rating) && e.rating >= RATING_CANDIDATE.minRating && e.rating <= RATING_CANDIDATE.maxRating);
}
function sameEntries(a: readonly Entry[], b: readonly Entry[]): boolean {
  return a.length === b.length && a.every((e,i) => {
    const f=b[i];
    return !!f && e.accountId===f.accountId && e.ticketId===f.ticketId && e.slot===f.slot &&
      e.memberId===f.memberId && e.factionId===f.factionId && e.rating===f.rating &&
      e.minSlots===f.minSlots && e.maxSlots===f.maxSlots;
  });
}
function sameRoster(entries: readonly Entry[], roster: Roster): boolean {
  return roster.rosterValid && roster.entries.length === entries.length &&
    entries.every(e => roster.entries.some(r => r.slot === e.slot && r.accountId === e.accountId &&
      r.memberId === e.memberId && r.factionId === e.factionId && r.controller === "human"));
}
export function hasMatchingRankedLocks(ctx: Ctx, matchId: bigint, entries: readonly Entry[]): boolean {
  let count=0;
  for(const lock of ctx.db.rankedAccountLock.matchId.filter(matchId)){
    if(++count>entries.length || !entries.some(e=>e.accountId===lock.accountId&&e.ticketId===lock.ticketId))return false;
  }
  return count===entries.length && entries.every(e=>{
    const lock=ctx.db.rankedAccountLock.accountId.find(e.accountId);
    return lock?.matchId===matchId&&lock.ticketId===e.ticketId;
  });
}
function validScope(seasonId:string,scopeKey:string,policyVersion:string,algorithmVersion:string):boolean {
  if(policyVersion!==RANKED_INTEGRATION_CANDIDATE.version||algorithmVersion!==RATING_CANDIDATE.version)return false;
  try{return ratingScopeKey(seasonId)===scopeKey;}catch{return false;}
}

/** Called only by existing host-authorized start for a server-created ranked
 * candidate. Fail closed on changed verification/assignment/scope. No active
 * ranked entrypoint exists; this is new-version evidence, not launch approval. */
export function captureRankedStartCandidate(ctx: Ctx, matchId: bigint, now: bigint, roster: Roster): void {
  const match=ctx.db.match.id.find(matchId), a=ctx.db.rankedAssignment.matchId.find(matchId);
  const policy=ctx.db.rankedPilotPolicy.id.find(0);
  if(!match||match.phase!=="lobby"||!match.host.isEqual(ctx.sender)||
     ctx.db.matchOrigin.matchId.find(matchId)?.source!=="ranked_matchmaking"||
     !a||a.disposition!=="outstanding"||!validEntries(a.entries,match.maxSlots)||
     !validScope(a.seasonId,a.scopeKey,a.policyVersion,a.algorithmVersion)||
     !sameRoster(a.entries,roster)||!hasMatchingRankedLocks(ctx,matchId,a.entries)||
     a.assignedAtUs>now||now!==ctx.timestamp.microsSinceUnixEpoch||
     !policy||policy.seasonId!==a.seasonId||policy.policyVersion!==a.policyVersion||
     policy.algorithmVersion!==a.algorithmVersion||(policy.phase!=="open"&&policy.phase!=="draining")||
     policy.startsAtUs>a.assignedAtUs||(policy.endsAtUs!==0n&&a.assignedAtUs>=policy.endsAtUs)||
     ctx.db.rankedStartCandidate.matchId.find(matchId))
    throw new Error("Invalid ranked start evidence");
  for(const e of a.entries){
    const account=ctx.db.playerAccount.id.find(e.accountId),member=ctx.db.matchMember.id.find(e.memberId);
    const verified=ctx.db.rankedVerification.accountId.find(e.accountId);
    const snapshot=ctx.db.playerRating.snapshotKey.find(ratingSnapshotKey(a.seasonId,e.accountId));
    if(!account||!member||!account.identity.isEqual(member.identity)||
       !ctx.db.playerProfile.accountId.find(e.accountId)||!verified?.verified||
       !verified.identity.isEqual(account.identity)||(snapshot?.rating??RATING_CANDIDATE.initialRating)!==e.rating)
      throw new Error("Ranked participant no longer eligible");
  }
  ctx.db.rankedStartCandidate.insert({matchId,assignedAtUs:a.assignedAtUs,startedAtUs:now,
    seasonId:a.seasonId,scopeKey:a.scopeKey,policyVersion:a.policyVersion,algorithmVersion:a.algorithmVersion,
    placementVersion:PLACEMENT_RULES.version,entries:a.entries});
}

/** Reconstruct immutable input from retained evidence, not live world state.
 * Positive result is only for the unregistered isolated candidate worker. */
export function deriveRankedRatingInput(ctx:Ctx,matchId:bigint){
  const match=ctx.db.match.id.find(matchId),a=ctx.db.rankedAssignment.matchId.find(matchId);
  const start=ctx.db.rankedStartCandidate.matchId.find(matchId),p=ctx.db.matchPlacement.matchId.find(matchId);
  if(!match||match.phase!=="finished"||ctx.db.matchOrigin.matchId.find(matchId)?.source!=="ranked_matchmaking"||
     !a||a.disposition!=="outstanding"||!start||!validEntries(a.entries,match.maxSlots)||
     !validScope(a.seasonId,a.scopeKey,a.policyVersion,a.algorithmVersion)||
     start.assignedAtUs!==a.assignedAtUs||start.startedAtUs!==match.startedAtUs||start.startedAtUs<a.assignedAtUs||
     start.seasonId!==a.seasonId||start.scopeKey!==a.scopeKey||start.policyVersion!==a.policyVersion||
     start.algorithmVersion!==a.algorithmVersion||start.placementVersion!==PLACEMENT_RULES.version||
     !sameEntries(a.entries,start.entries)||!hasMatchingRankedLocks(ctx,matchId,a.entries)||
     !p?.complete||p.version!==start.placementVersion||p.entries.length!==a.entries.length||
     new Set(p.entries.map(e=>e.slot)).size!==a.entries.length||
     a.entries.some(e=>!p.entries.some(r=>r.slot===e.slot)))return null;
  try{
    const input=canonicalRatingInput({matchId,seasonId:a.seasonId,startedAtUs:match.startedAtUs,endedAtUs:match.endedAtUs,
      placements:a.entries.map(e=>({accountId:e.accountId,rank:p.entries.find(r=>r.slot===e.slot)!.rank}))});
    return {input,assignment:a,start};
  }catch{return null;}
}

/** Terminal commit writes a durable item, never runs rating arithmetic.
 * Invalid evidence creates a blocked audit item and leaves locks held.
 * Both finish paths call this only for ranked origin. */
export function recordRankedRatingOutbox(ctx:Ctx,matchId:bigint,roster:Roster):void {
  if(!ctx.senderAuth.isInternal)throw new Error("Ranked outbox is internal-only");
  const match=ctx.db.match.id.find(matchId);
  if(!match||match.phase!=="finished"||ctx.db.matchOrigin.matchId.find(matchId)?.source!=="ranked_matchmaking"||
     ctx.db.rankedRatingOutbox.matchId.find(matchId))return;
  const derived=deriveRankedRatingInput(ctx,matchId);
  const a=ctx.db.rankedAssignment.matchId.find(matchId);
  const valid=!!derived&&sameRoster(derived.assignment.entries,roster);
  ctx.db.rankedRatingOutbox.insert({matchId,seasonId:a?.seasonId??"",scopeKey:a?.scopeKey??"",
    policyVersion:a?.policyVersion??"",algorithmVersion:a?.algorithmVersion??"",
    assignedAtUs:a?.assignedAtUs??0n,startedAtUs:match.startedAtUs,endedAtUs:match.endedAtUs,
    placements:valid?derived!.input.placements:[],state:valid?"pending":"blocked",attempts:0,generation:0,
    dueAtUs:valid?ctx.timestamp.microsSinceUnixEpoch:RANKED_SETTLEMENT_CANDIDATE.inactiveDueUs,
    reason:valid?"":"invalid-terminal-evidence"});
  if(valid)armRankedSettlementWake(ctx,matchId,ctx.timestamp.microsSinceUnixEpoch);
}
