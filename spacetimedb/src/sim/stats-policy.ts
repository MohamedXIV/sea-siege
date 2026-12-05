/** Pure rules for #73 authoritative player statistics & match results.
 * No client-reported scores, no synthetic bot accounts, no retroactive backfill. */
export const STATS_RULES = {
  recentMatchResultsLimit: 20,
} as const;

export type MatchKind = "pvp" | "mixed" | "solo_bot";
export type ParticipantOutcome = "win" | "loss" | "draw";

export type PlayerStatsAggregate = Readonly<{
  statsKey: string;
  accountId: bigint;
  bucket: MatchKind;
  matchesPlayed: number;
  wins: number;
  losses: number;
  draws: number;
  dominationWins: number;
  timeLimitWins: number;
  totalIronGathered: bigint;
  totalAdvancedGathered: bigint;
  bestScore5: bigint;
  lastMatchId: bigint;
  updatedAtUs: bigint;
}>;

export type PlayerMatchResultDelta = Readonly<{
  accountId: bigint;
  matchId: bigint;
  matchKind: MatchKind;
  outcome: ParticipantOutcome;
  victoryReason: string;
  ironGathered: bigint;
  advancedGathered: bigint;
  score5: bigint;
  endedAtUs: bigint;
}>;

export type SortableMatchResult = Readonly<{
  id: bigint;
  matchId: bigint;
  endedAtUs: bigint;
}>;

/** Classifies a finished match by authoritative faction controllers.
 * Returns null for 0-human bot-only matches or invalid single-faction states. */
export function classifyMatchKind(humanCount: number, botCount: number): MatchKind | null {
  if (!Number.isSafeInteger(humanCount) || !Number.isSafeInteger(botCount) ||
      humanCount < 0 || botCount < 0) {
    throw new RangeError("Invalid match controller counts");
  }
  if (humanCount >= 2 && botCount === 0) return "pvp";
  if (humanCount >= 2 && botCount > 0) return "mixed";
  if (humanCount === 1 && botCount >= 1) return "solo_bot";
  return null;
}

/** All currently supported matches are unranked, including pure-human PvP.
 * Future ranked eligibility requires reviewed server-owned provenance,
 * roster/account eligibility at start, and an approved rating policy. */
export function isCompetitiveEligible(_matchKind: MatchKind | null): boolean {
  return false;
}

export function resolveParticipantOutcome(
  slot: number,
  winnerSlot: number,
  victoryReason: string,
): ParticipantOutcome {
  if (!Number.isSafeInteger(slot) || slot < 0 || !Number.isSafeInteger(winnerSlot) || winnerSlot < -1) {
    throw new RangeError("Invalid participant or winner slot");
  }
  if (victoryReason === "mutual_destruction" || winnerSlot === -1) return "draw";
  return winnerSlot === slot ? "win" : "loss";
}

export function playerMatchResultKey(matchId: bigint, accountId: bigint): string {
  return `${matchId}:${accountId}`;
}

export function playerStatsKey(accountId: bigint, bucket: MatchKind): string {
  return `${accountId}:${bucket}`;
}

export function emptyPlayerStats(accountId: bigint, bucket: MatchKind): PlayerStatsAggregate {
  return {
    statsKey: playerStatsKey(accountId, bucket),
    accountId,
    bucket,
    matchesPlayed: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    dominationWins: 0,
    timeLimitWins: 0,
    totalIronGathered: 0n,
    totalAdvancedGathered: 0n,
    bestScore5: 0n,
    lastMatchId: 0n,
    updatedAtUs: 0n,
  };
}

/** Pure monotonic accumulator for a deduplicated authoritative match result. */
export function applyResultToStats(
  current: PlayerStatsAggregate | null | undefined,
  result: PlayerMatchResultDelta,
): PlayerStatsAggregate {
  const prev = current ?? emptyPlayerStats(result.accountId, result.matchKind);
  if (prev.accountId !== result.accountId || prev.bucket !== result.matchKind) {
    throw new RangeError("Stats bucket mismatch");
  }
  const isWin = result.outcome === "win";
  return {
    statsKey: prev.statsKey,
    accountId: prev.accountId,
    bucket: prev.bucket,
    matchesPlayed: prev.matchesPlayed + 1,
    wins: prev.wins + (isWin ? 1 : 0),
    losses: prev.losses + (result.outcome === "loss" ? 1 : 0),
    draws: prev.draws + (result.outcome === "draw" ? 1 : 0),
    dominationWins: prev.dominationWins + (isWin && result.victoryReason === "domination" ? 1 : 0),
    timeLimitWins: prev.timeLimitWins + (isWin && result.victoryReason === "time_limit" ? 1 : 0),
    totalIronGathered: prev.totalIronGathered + result.ironGathered,
    totalAdvancedGathered: prev.totalAdvancedGathered + result.advancedGathered,
    bestScore5: result.score5 > prev.bestScore5 ? result.score5 : prev.bestScore5,
    lastMatchId: result.matchId,
    updatedAtUs: current ? (result.endedAtUs >= prev.updatedAtUs ? result.endedAtUs : prev.updatedAtUs) : result.endedAtUs,
  };
}

/** Deterministic newest-first ordering: endedAtUs desc, matchId desc, id desc. */
export function compareRecentMatchResults(a: SortableMatchResult, b: SortableMatchResult): number {
  if (a.endedAtUs !== b.endedAtUs) return a.endedAtUs > b.endedAtUs ? -1 : 1;
  if (a.matchId !== b.matchId) return a.matchId > b.matchId ? -1 : 1;
  if (a.id !== b.id) return a.id > b.id ? -1 : 1;
  return 0;
}

export function selectRecentMatchResults<T extends SortableMatchResult>(
  rows: readonly T[],
  limit: number = STATS_RULES.recentMatchResultsLimit,
): T[] {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError("Invalid recent results limit");
  if (limit === 0) return [];
  return [...rows].sort(compareRecentMatchResults).slice(0, limit);
}
