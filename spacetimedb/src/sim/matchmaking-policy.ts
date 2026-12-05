/** Pure rules for #72 casual human matchmaking tickets.
 * Casual-only until #74 rating/leaderboards are approved; 2-4 public capacity;
 * no automatic bot fill; bounded scans and hard TTL expiry. */
export const MATCHMAKING_RULES = {
  allowedModes: ["casual"] as const,
  minSlots: 2,
  maxSlots: 4,
  ticketTtlMs: 5 * 60 * 1000,
  retryDelayMs: 15 * 1000,
  maxActiveQueuedTickets: 64,
  maxScanCandidates: 64,
  maxEnqueuesPerUtcHour: 120,
  maxIdentityEnqueuesPerUtcHour: 20,
  recentTicketsViewLimit: 10,
} as const;

export type MatchmakingMode = (typeof MATCHMAKING_RULES.allowedModes)[number];
export type MatchmakingTicketStatus = "queued" | "matched" | "cancelled" | "expired";

export type MatchmakingValidation =
  | { ok: true; mode: MatchmakingMode; minSlots: number; maxSlots: number }
  | { ok: false; reason: string };

export type MatchmakingCandidate = Readonly<{
  id: bigint;
  identityKey: string;
  mode: string;
  minSlots: number;
  maxSlots: number;
  createdAtUs: bigint;
}>;

export type ViewableMatchmakingTicket = Readonly<{
  id: bigint;
  status: string;
  createdAtUs: bigint;
}>;

export function ticketExpiryDeadlineUs(nowUs: bigint): bigint {
  if (nowUs < 0n) throw new RangeError("Invalid matchmaking clock");
  return nowUs + BigInt(MATCHMAKING_RULES.ticketTtlMs) * 1000n;
}

export function validateMatchmakingRequest(
  mode: string,
  minSlots: number,
  maxSlots: number,
): MatchmakingValidation {
  if (mode === "ranked") {
    return { ok: false, reason: "Ranked matchmaking is not enabled yet" };
  }
  if (!(MATCHMAKING_RULES.allowedModes as readonly string[]).includes(mode)) {
    return { ok: false, reason: "Unsupported matchmaking mode" };
  }
  if (
    !Number.isSafeInteger(minSlots) ||
    !Number.isSafeInteger(maxSlots) ||
    minSlots < MATCHMAKING_RULES.minSlots ||
    maxSlots > MATCHMAKING_RULES.maxSlots ||
    minSlots > maxSlots
  ) {
    return {
      ok: false,
      reason: `Matchmaking slots must satisfy ${MATCHMAKING_RULES.minSlots} <= minSlots <= maxSlots <= ${MATCHMAKING_RULES.maxSlots}`,
    };
  }
  return { ok: true, mode: mode as MatchmakingMode, minSlots, maxSlots };
}

function compareCandidatesFifo(a: MatchmakingCandidate, b: MatchmakingCandidate): number {
  if (a.createdAtUs !== b.createdAtUs) return a.createdAtUs < b.createdAtUs ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

/**
 * Deterministic FIFO mutual-compatibility solver.
 * Selects a group of N distinct-identity tickets including targetTicketId where
 * every ticket satisfies t.minSlots <= N <= t.maxSlots and t.mode === target.mode.
 * Prefers the largest immediately satisfiable N within [target.minSlots..target.maxSlots]
 * so older higher-minSlots tickets are not stranded behind newer smaller ranges.
 * Returned group is sorted by (createdAtUs, id) ascending (oldest ticket is host).
 */
export function selectCompatibleMatchGroup<T extends MatchmakingCandidate>(
  candidates: readonly T[],
  targetTicketId: bigint,
  maxScanCandidates: number = MATCHMAKING_RULES.maxScanCandidates,
): T[] | null {
  if (!Number.isSafeInteger(maxScanCandidates) || maxScanCandidates < MATCHMAKING_RULES.minSlots) {
    throw new RangeError("Invalid maxScanCandidates");
  }
  const target = candidates.find(c => c.id === targetTicketId);
  if (!target) return null;

  const sameMode = candidates.filter(c => c.mode === target.mode).sort(compareCandidatesFifo);
  const bounded = sameMode.slice(0, maxScanCandidates);
  if (!bounded.some(c => c.id === target.id)) {
    bounded[bounded.length - 1] = target;
    bounded.sort(compareCandidatesFifo);
  }

  // Deduplicate by identityKey so a single identity can never match with itself.
  // Keep target for target.identityKey and oldest ticket for every other identity.
  const seenIdentities = new Set<string>([target.identityKey]);
  const others: T[] = [];
  for (const candidate of bounded) {
    if (candidate.id === target.id || seenIdentities.has(candidate.identityKey)) continue;
    seenIdentities.add(candidate.identityKey);
    others.push(candidate);
  }

  const upper = Math.min(target.maxSlots, MATCHMAKING_RULES.maxSlots);
  const lower = Math.max(target.minSlots, MATCHMAKING_RULES.minSlots);
  for (let size = upper; size >= lower; size--) {
    const compatibleOthers = others.filter(c => c.minSlots <= size && size <= c.maxSlots);
    if (compatibleOthers.length >= size - 1) {
      return [target, ...compatibleOthers.slice(0, size - 1)].sort(compareCandidatesFifo);
    }
  }
  return null;
}

/** Active queued ticket(s) first, then recent terminal tickets newest-first, capped at limit. */
export function selectMyMatchmakingTickets<T extends ViewableMatchmakingTicket>(
  rows: readonly T[],
  limit: number = MATCHMAKING_RULES.recentTicketsViewLimit,
): T[] {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError("Invalid ticket view limit");
  if (limit === 0) return [];
  const newestFirst = (a: T, b: T) => {
    if (a.createdAtUs !== b.createdAtUs) return a.createdAtUs > b.createdAtUs ? -1 : 1;
    if (a.id !== b.id) return a.id > b.id ? -1 : 1;
    return 0;
  };
  const queued = rows.filter(r => r.status === "queued").sort(newestFirst);
  const terminal = rows.filter(r => r.status !== "queued").sort(newestFirst);
  return [...queued, ...terminal].slice(0, limit);
}
