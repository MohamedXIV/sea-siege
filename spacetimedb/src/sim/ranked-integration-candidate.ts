import { MATCH_CAPACITY } from "./capacity-policy.ts";
import { ticketExpiryDeadlineUs } from "./matchmaking-policy.ts";
import { RATING_CANDIDATE } from "./rating-candidate.ts";
import { leaderboardScanKey, LEADERBOARD_CANDIDATE, LEDGER_LIMITS, ratingScopeKey, ratingSnapshotKey, scopedRatingOrderKey, type RatingSnapshot } from "./rating-ledger-policy.ts";
import { selectSkillMatchCandidate, SKILL_MATCHMAKING_CANDIDATE, type ExcludedPair, type SkillSearchResult, type SkillTicket } from "./skill-matchmaking-candidate.ts";

/** Isolated candidate only. No production admission, reducer, scheduler or
 * rating writer imports this module. A verified account adapter does not yet
 * exist. Do not expose these server facts as reducer arguments. */
export const RANKED_INTEGRATION_CANDIDATE = {
  version: "ranked-integration-v0",
  maxQueuedTickets: 20,
} as const;

function choose(n: number, k: number): number {
  if (k > n) return 0;
  let result = 1;
  for (let i = 1; i <= k; i++) result = result * (n - i + 1) / i;
  return result;
}

/** Each attempted DFS extension is a unique increasing tuple for one target
 * size. Count every possible tuple, including rejected edges. For sizes
 * 2..4 this is 3*C(n,2)+2*C(n,3)+C(n,4). No pruning assumption. */
export function rankedSearchUpperBound(n: number): number {
  if (!Number.isSafeInteger(n) || n < 0 || n > SKILL_MATCHMAKING_CANDIDATE.maxCandidates)
    throw new RangeError("Invalid ranked queue count");
  let bound = 0;
  for (let size = MATCH_CAPACITY.minSlots; size <= MATCH_CAPACITY.publicMaxSlots; size++)
    for (let depth = 2; depth <= size; depth++) bound += choose(n, depth);
  return bound;
}

/** Complete exact search of the entire capped canonical ranked queue, never
 * a truncated prefix. Call and assign in one future authoritative transaction.
 * Fresh invocations use current facts; no stale continuation or retry loop. */
export function selectRankedQueueCandidate<T extends SkillTicket>(
  tickets: readonly T[], seasonId: string, nowUs: bigint, excludedPairs: readonly ExcludedPair[] = [],
): Exclude<SkillSearchResult<T>, { kind: "budget_exhausted" }> {
  const cap = RANKED_INTEGRATION_CANDIDATE.maxQueuedTickets;
  if (tickets.length > cap) throw new RangeError("Ranked queue capacity invariant violated");
  if (cap > SKILL_MATCHMAKING_CANDIDATE.maxCandidates ||
      rankedSearchUpperBound(cap) > SKILL_MATCHMAKING_CANDIDATE.maxSearchSteps)
    throw new Error("Ranked queue exceeds proven search budget");
  const result = selectSkillMatchCandidate(tickets, seasonId, nowUs, excludedPairs);
  if (result.kind === "budget_exhausted")
    throw new Error("Ranked search exceeded proven bound");
  return result;
}

export type RankedRequest = Readonly<{ minSlots: number; maxSlots: number }>;
export type RankedAdmissionFacts = Readonly<{
  nowUs: bigint;
  callerIdentityKey: string;
  internalCaller: boolean;
  admissionOpen: boolean;
  season: null | Readonly<{
    id: string; policyVersion: string; algorithmVersion: string;
    phase: "open" | "draining" | "closed";
    startsAtUs: bigint; endsAtUs: bigint | null;
  }>;
  account: null | Readonly<{
    id: bigint; identityKey: string; profileExists: boolean;
    verification: "verified" | "unverified" | "unknown";
  }>;
  // One account-wide lock from ranked assignment through rating settlement.
  outstandingMatchId: bigint | null;
  hasQueuedTicket: boolean;
  // Canonical queued ranked rows, including overdue rows not yet removed.
  queuedCount: number;
  ratingSnapshot: RatingSnapshot | null;
}>;
export type RankedAdmissionPlan =
  | { ok: false; reason: string }
  | { ok: true; ticket: Omit<SkillTicket, "id">; policyVersion: string; seasonId: string; algorithmVersion: string };

/** New ticket planning only; retries/cancellation/quota and transaction
 * ownership belong to the eventual DB adapter. No authentication is performed
 * here: facts MUST be obtained from authenticated context and private rows.
 * A successful plan is not policy approval or authority to create a match. */
export function planRankedAdmissionCandidate(request: RankedRequest, facts: RankedAdmissionFacts): RankedAdmissionPlan {
  const deny = (reason: string): RankedAdmissionPlan => ({ ok: false, reason });
  const { nowUs, account, season, ratingSnapshot: snapshot } = facts;
  if (typeof nowUs !== "bigint" || nowUs < 0n) throw new RangeError("Invalid ranked admission clock");
  if (facts.internalCaller || !facts.callerIdentityKey || facts.callerIdentityKey.length > 128)
    return deny("player-identity-required");
  if (!Number.isSafeInteger(request.minSlots) || !Number.isSafeInteger(request.maxSlots) ||
      request.minSlots < MATCH_CAPACITY.minSlots || request.maxSlots > MATCH_CAPACITY.publicMaxSlots ||
      request.minSlots > request.maxSlots) return deny("unsupported-ranked-size");
  if (!facts.admissionOpen) return deny("admission-paused");
  if (!season || season.phase !== "open" ||
      season.policyVersion !== RANKED_INTEGRATION_CANDIDATE.version ||
      season.algorithmVersion !== RATING_CANDIDATE.version ||
      season.startsAtUs < 0n || nowUs < season.startsAtUs ||
      (season.endsAtUs !== null && (season.endsAtUs <= season.startsAtUs || nowUs >= season.endsAtUs)))
    return deny("ranked-scope-unavailable");
  const scopeKey = ratingScopeKey(season.id);
  if (!account || account.id <= 0n || account.id > RATING_CANDIDATE.maxAccountId ||
      account.identityKey !== facts.callerIdentityKey || !account.profileExists ||
      account.verification !== "verified") return deny("verified-account-required");
  if (facts.outstandingMatchId !== null) return deny("outstanding-ranked-assignment");
  if (facts.hasQueuedTicket) return deny("existing-ranked-ticket");
  if (!Number.isSafeInteger(facts.queuedCount) || facts.queuedCount < 0 ||
      facts.queuedCount > RANKED_INTEGRATION_CANDIDATE.maxQueuedTickets)
    throw new RangeError("Invalid canonical ranked queue count");
  if (facts.queuedCount === RANKED_INTEGRATION_CANDIDATE.maxQueuedTickets) return deny("ranked-queue-full");
  if (snapshot !== null && (
      snapshot.accountId !== account.id || snapshot.seasonId !== season.id || snapshot.scopeKey !== scopeKey ||
      snapshot.algorithmVersion !== RATING_CANDIDATE.version ||
      snapshot.snapshotKey !== ratingSnapshotKey(season.id, account.id) ||
      !Number.isInteger(snapshot.rating) || snapshot.rating < RATING_CANDIDATE.minRating ||
      snapshot.rating > RATING_CANDIDATE.maxRating ||
      !Number.isSafeInteger(snapshot.ratedMatches) || snapshot.ratedMatches < 1 ||
      snapshot.ratedMatches >= LEDGER_LIMITS.maxRatedMatches ||
      snapshot.lastMatchId <= 0n || snapshot.lastMatchId > RATING_CANDIDATE.maxAccountId ||
      snapshot.orderKey !== scopedRatingOrderKey(season.id, account.id, snapshot.rating) ||
      snapshot.leaderboardQualified !== (snapshot.ratedMatches >= LEADERBOARD_CANDIDATE.placementMatches) ||
      snapshot.leaderboardScanKey !== leaderboardScanKey(season.id, account.id, snapshot.rating, snapshot.leaderboardQualified)))
    throw new RangeError("Invalid ranked rating snapshot");
  return {
    ok: true, policyVersion: season.policyVersion, seasonId: season.id, algorithmVersion: season.algorithmVersion,
    ticket: { accountId: account.id, identityKey: facts.callerIdentityKey, scopeKey,
      rating: snapshot?.rating ?? RATING_CANDIDATE.initialRating,
      minSlots: request.minSlots, maxSlots: request.maxSlots, busy: false,
      createdAtUs: nowUs, expiresAtUs: ticketExpiryDeadlineUs(nowUs) },
  };
}
