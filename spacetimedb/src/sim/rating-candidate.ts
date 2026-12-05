/**
 * #74 experimental rating math. Only the unregistered candidate ledger
 * and tests consume this math; no live rating reducer. Parameters and placement policy
 * require owner approval. Integer centipoints; same pre-match snapshot for
 * every pair; fixed K shared by all players so pair deltas conserve points.
 */
import { MATCH_CAPACITY } from "./capacity-policy.ts";

export const RATING_CANDIDATE = {
  version: "normalized-pairwise-elo-v0",
  pointsScale: 100,
  initialRating: 150_000,
  k: 3_200,
  logisticScale: 40_000,
  minRating: -2_147_483_648,
  maxRating: 2_147_483_647,
  maxAccountId: (1n << 64n) - 1n,
} as const;

export type CandidatePlayer = Readonly<{ accountId: bigint; rating: number }>;
export type CandidatePlacement = Readonly<{ accountId: bigint; rank: number }>;
export type CandidateOutcome =
  | Readonly<{ kind: "placements"; placements: readonly CandidatePlacement[] }>
  | Readonly<{ kind: "winner_only"; winnerAccountId: bigint }>;
export type CandidateUpdate = Readonly<{ accountId: bigint; before: number; delta: number; after: number }>;

function requireAccountId(id: bigint): void {
  if (typeof id !== "bigint" || id <= 0n || id > RATING_CANDIDATE.maxAccountId)
    throw new RangeError("Invalid account ID");
}
function requireRating(rating: number): void {
  if (!Number.isInteger(rating) || rating < RATING_CANDIDATE.minRating || rating > RATING_CANDIDATE.maxRating)
    throw new RangeError("Invalid rating centipoints");
}
function compareAccount(a: bigint, b: bigint): number { return a < b ? -1 : a > b ? 1 : 0; }

/**
 * Validate competition ranks (1,2,2,4 or 1,1,3,4), exactly one placement
 * per participant. Tied ranks are explicit evidence, not inferred from
 * unknown loser ordering. Winner-only compares only winner vs each opponent.
 */
function placementRanks(players: readonly CandidatePlayer[], outcome: CandidateOutcome): Map<bigint, number> | null {
  const ids = new Set(players.map(p => p.accountId));
  if (outcome.kind === "winner_only") {
    if (!ids.has(outcome.winnerAccountId)) throw new RangeError("Unknown winner");
    return null;
  }
  if (outcome.kind !== "placements" || outcome.placements.length !== players.length)
    throw new RangeError("Incomplete placements");
  const ranks = new Map<bigint, number>();
  for (const entry of outcome.placements) {
    if (!ids.has(entry.accountId) || ranks.has(entry.accountId) ||
        !Number.isInteger(entry.rank) || entry.rank < 1 || entry.rank > players.length)
      throw new RangeError("Invalid placement");
    ranks.set(entry.accountId, entry.rank);
  }
  const sorted = [...ranks.values()].sort((a,b)=>a-b);
  for (let i=0;i<sorted.length;i++)
    if ((i===0 || sorted[i]!==sorted[i-1]) && sorted[i]!==i+1)
      throw new RangeError("Invalid competition ranks");
  return ranks;
}

export function evaluateRatingCandidate(
  input: readonly CandidatePlayer[],
  outcome: CandidateOutcome,
): CandidateUpdate[] {
  if (input.length < MATCH_CAPACITY.minSlots || input.length > MATCH_CAPACITY.publicMaxSlots)
    throw new RangeError("Unsupported rating roster size");
  const players = [...input].sort((a,b)=>compareAccount(a.accountId,b.accountId));
  const ids = new Set<bigint>();
  for (const player of players) {
    requireAccountId(player.accountId);
    requireRating(player.rating);
    if (ids.has(player.accountId)) throw new RangeError("Duplicate rating participant");
    ids.add(player.accountId);
  }
  const ranks = placementRanks(players, outcome);
  const deltas = players.map(()=>0);
  const pairK = RATING_CANDIDATE.k / (players.length - 1);
  for (let i=0;i<players.length;i++) for (let j=i+1;j<players.length;j++) {
    const a=players[i]!, b=players[j]!;
    let actual: number;
    if (ranks) {
      const ra=ranks.get(a.accountId)!, rb=ranks.get(b.accountId)!;
      actual=ra===rb ? 0.5 : ra<rb ? 1 : 0;
    } else {
      // Unknown relative placements of non-winners are NOT draws.
      if (outcome.kind !== "winner_only") throw new Error("Missing placements");
      if (a.accountId!==outcome.winnerAccountId && b.accountId!==outcome.winnerAccountId) continue;
      actual=a.accountId===outcome.winnerAccountId ? 1 : 0;
    }
    const expected=1/(1+10**((b.rating-a.rating)/RATING_CANDIDATE.logisticScale));
    const raw=pairK*(actual-expected);
    // Round one pair transfer once and apply its exact negative to opponent.
    // No asymmetric rounding or player-order dependence.
    const transfer=raw===0 ? 0 : Math.sign(raw)*Math.round(Math.abs(raw));
    deltas[i]! += transfer;
    deltas[j]! -= transfer;
  }
  return players.map((p,i)=>{
    const delta=deltas[i]!, after=p.rating+delta;
    requireRating(after); // fail closed, never silently clamp and mint points
    return {accountId:p.accountId,before:p.rating,delta,after};
  });
}

/** Candidate stable leaderboard sort: rating DESC, opaque account ID ASC.
 * Equal scores have equal skill rank; ID only orders the display/page, not
 * placement or rating. Key is fixed width ASCII for future indexed reads.
 * Scope (season, mode, algorithm version) must be separate in DB design.
 */
export function leaderboardOrderKey(record: CandidatePlayer): string {
  requireAccountId(record.accountId);
  requireRating(record.rating);
  return (RATING_CANDIDATE.maxRating-record.rating).toString(16).padStart(8,"0")
    + ":" + record.accountId.toString(16).padStart(16,"0");
}
