import test from "node:test";
import assert from "node:assert/strict";
import {
  STATS_RULES,
  applyResultToStats,
  classifyMatchKind,
  emptyPlayerStats,
  isCompetitiveEligible,
  playerMatchResultKey,
  playerStatsKey,
  resolveParticipantOutcome,
  selectRecentMatchResults,
} from "../spacetimedb/src/sim/stats-policy.ts";

test("classifies match kinds strictly by human and bot controller counts", () => {
  assert.equal(classifyMatchKind(2, 0), "pvp");
  assert.equal(classifyMatchKind(4, 0), "pvp");
  assert.equal(classifyMatchKind(2, 1), "mixed");
  assert.equal(classifyMatchKind(2, 2), "mixed");
  assert.equal(classifyMatchKind(1, 1), "solo_bot");
  assert.equal(classifyMatchKind(1, 3), "solo_bot");
  assert.equal(classifyMatchKind(0, 2), null);
  assert.equal(classifyMatchKind(0, 8), null);
  assert.equal(classifyMatchKind(1, 0), null);
  assert.equal(classifyMatchKind(0, 0), null);
  assert.throws(() => classifyMatchKind(-1, 2), RangeError);
  assert.throws(() => classifyMatchKind(2, -1), RangeError);
  assert.throws(() => classifyMatchKind(1.5, 1), RangeError);
});

test("restricts competitive eligibility exclusively to pure human PvP", () => {
  assert.equal(isCompetitiveEligible("pvp"), true);
  assert.equal(isCompetitiveEligible("mixed"), false);
  assert.equal(isCompetitiveEligible("solo_bot"), false);
  assert.equal(isCompetitiveEligible(null), false);
});

test("resolves participant outcomes for domination, time_limit, and mutual_destruction", () => {
  assert.equal(resolveParticipantOutcome(0, 0, "domination"), "win");
  assert.equal(resolveParticipantOutcome(1, 0, "domination"), "loss");
  assert.equal(resolveParticipantOutcome(1, 1, "time_limit"), "win");
  assert.equal(resolveParticipantOutcome(0, 1, "time_limit"), "loss");
  assert.equal(resolveParticipantOutcome(0, -1, "mutual_destruction"), "draw");
  assert.equal(resolveParticipantOutcome(1, -1, "mutual_destruction"), "draw");
  assert.equal(resolveParticipantOutcome(0, 0, "mutual_destruction"), "draw");
  assert.throws(() => resolveParticipantOutcome(-1, 0, "domination"), RangeError);
  assert.throws(() => resolveParticipantOutcome(0, -2, "domination"), RangeError);
});

test("builds deterministic deduplication and stats bucket keys", () => {
  assert.equal(playerMatchResultKey(42n, 7n), "42:7");
  assert.equal(playerStatsKey(7n, "pvp"), "7:pvp");
  assert.equal(playerStatsKey(7n, "mixed"), "7:mixed");
  assert.equal(playerStatsKey(7n, "solo_bot"), "7:solo_bot");
});

test("accumulates authoritative match results monotonically without mutating prior snapshot", () => {
  const first = applyResultToStats(null, {
    accountId: 9n,
    matchId: 101n,
    matchKind: "pvp",
    outcome: "win",
    victoryReason: "domination",
    ironGathered: 1200n,
    advancedGathered: 150n,
    score5: 18500n,
    endedAtUs: 1_000_000n,
  });
  assert.deepEqual(first, {
    statsKey: "9:pvp",
    accountId: 9n,
    bucket: "pvp",
    matchesPlayed: 1,
    wins: 1,
    losses: 0,
    draws: 0,
    dominationWins: 1,
    timeLimitWins: 0,
    totalIronGathered: 1200n,
    totalAdvancedGathered: 150n,
    bestScore5: 18500n,
    lastMatchId: 101n,
    updatedAtUs: 1_000_000n,
  });

  const second = applyResultToStats(first, {
    accountId: 9n,
    matchId: 102n,
    matchKind: "pvp",
    outcome: "win",
    victoryReason: "time_limit",
    ironGathered: 800n,
    advancedGathered: 50n,
    score5: 22000n,
    endedAtUs: 2_000_000n,
  });
  assert.equal(second.matchesPlayed, 2);
  assert.equal(second.wins, 2);
  assert.equal(second.dominationWins, 1);
  assert.equal(second.timeLimitWins, 1);
  assert.equal(second.totalIronGathered, 2000n);
  assert.equal(second.totalAdvancedGathered, 200n);
  assert.equal(second.bestScore5, 22000n);
  assert.equal(second.lastMatchId, 102n);
  assert.equal(second.updatedAtUs, 2_000_000n);
  assert.equal(first.matchesPlayed, 1);

  const third = applyResultToStats(second, {
    accountId: 9n,
    matchId: 103n,
    matchKind: "pvp",
    outcome: "draw",
    victoryReason: "mutual_destruction",
    ironGathered: 300n,
    advancedGathered: 0n,
    score5: 500n,
    endedAtUs: 3_000_000n,
  });
  assert.equal(third.matchesPlayed, 3);
  assert.equal(third.draws, 1);
  assert.equal(third.bestScore5, 22000n);

  const fourth = applyResultToStats(third, {
    accountId: 9n,
    matchId: 104n,
    matchKind: "pvp",
    outcome: "loss",
    victoryReason: "domination",
    ironGathered: 100n,
    advancedGathered: 25n,
    score5: 1000n,
    endedAtUs: 4_000_000n,
  });
  assert.equal(fourth.matchesPlayed, 4);
  assert.equal(fourth.losses, 1);
  assert.equal(fourth.dominationWins, 1);
  assert.equal(fourth.totalIronGathered, 2400n);
  assert.equal(fourth.totalAdvancedGathered, 225n);

  assert.throws(
    () =>
      applyResultToStats(emptyPlayerStats(9n, "mixed"), {
        accountId: 9n,
        matchId: 105n,
        matchKind: "pvp",
        outcome: "win",
        victoryReason: "domination",
        ironGathered: 0n,
        advancedGathered: 0n,
        score5: 0n,
        endedAtUs: 5_000_000n,
      }),
    RangeError,
  );
});

test("orders recent match results newest-first and caps output at STATS_RULES.recentMatchResultsLimit", () => {
  assert.equal(STATS_RULES.recentMatchResultsLimit, 20);
  const rows = Array.from({ length: 25 }, (_, i) => ({
    id: BigInt(i + 1),
    matchId: BigInt(100 + i),
    endedAtUs: BigInt((i === 23 ? 24 : i) * 1_000_000),
  }));
  const selected = selectRecentMatchResults(rows);
  assert.equal(selected.length, 20);
  // Both i=24 (matchId 124) and i=23 (matchId 123) share endedAtUs 24_000_000; higher matchId sorts first.
  assert.equal(selected[0].matchId, 124n);
  assert.equal(selected[1].matchId, 123n);
  assert.equal(selected[2].matchId, 22n + 100n);
  assert.equal(selected[19].matchId, 105n);
  // Input array is not mutated.
  assert.equal(rows[0].matchId, 100n);
  assert.deepEqual(selectRecentMatchResults(rows, 0), []);
});
