import { expect, it } from "vitest";
import { ConnectionId, ScheduleAt, TimeDuration } from "spacetimedb";
import { createModuleTestHarness, TestAuth } from "spacetimedb/server/test-utils";
import spacetimedb, * as moduleExports from "./index";
import { recordAuthoritativeMatchResults, rememberRecentMatchResult } from "./player-stats.ts";
import { recordMatchPlacements, recordEliminationBatch } from "./match-placements.ts";
import { compactTerminalMatchBatch } from "./retention-compaction.ts";
import { COMBAT_RULES } from "./sim/combat.ts";
import { LOBBY_RULES } from "./sim/lobby-policy.ts";
import { MATCH_RULES } from "./sim/match-outcome.ts";
import { RETENTION_RULES } from "./sim/retention-policy.ts";
import { STATS_RULES } from "./sim/stats-policy.ts";

const auth = (subject: string, conn: bigint) => TestAuth.fromJwtPayload(
  JSON.stringify({ iss: "https://stats.test.invalid", sub: subject }), new ConnectionId(conn));

function finishByDeadline(
  test: ReturnType<typeof createModuleTestHarness<typeof spacetimedb.schemaType>>,
  matchId: bigint,
): void {
  test.clock.advance(TimeDuration.fromMillis(MATCH_RULES.durationMs));
  const deadline = [...test.db.matchDeadline.matchId.filter(matchId)][0]!;
  test.withReducerTx(TestAuth.internal(), ctx => {
    moduleExports.finishMatchAtDeadline(ctx, { arg: deadline });
    if (ctx.db.matchDeadline.scheduledId.find(deadline.scheduledId)) {
      ctx.db.matchDeadline.scheduledId.delete(deadline.scheduledId);
    }
  });
}

function finishByCoreDestruction(
  test: ReturnType<typeof createModuleTestHarness<typeof spacetimedb.schemaType>>,
  matchId: bigint,
  destroyedSlots: readonly number[],
): void {
  const internal = TestAuth.internal();
  test.withReducerTx(internal, ctx => {
    for (const slot of destroyedSlots) {
      const core = [...ctx.db.structure.matchId.filter(matchId)]
        .find(row => row.ownerSlot === slot && row.kind === "command_core")!;
      ctx.db.structure.id.update({ ...core, hp: 1 });
      ctx.db.projectile.insert({
        id: 0n,
        matchId,
        sourceFaction: slot === 0 ? 1 : 0,
        sourceId: 0n,
        sourceType: "ship",
        firedAtUs: ctx.timestamp.microsSinceUnixEpoch,
        x: core.gridX + core.width / 2 - 0.1,
        y: core.gridY + core.height / 2,
        vx: 5,
        vy: 0,
        damage: 50,
        splash: 0,
        structureMultiplier: 1,
        remainingRange: 2,
      });
    }
    if (![...ctx.db.combatSchedule.matchId.filter(matchId)].length) {
      ctx.db.combatSchedule.insert({
        scheduledId: 0n,
        matchId,
        scheduledAt: ScheduleAt.interval(COMBAT_RULES.tickMicroseconds),
        lastTickAt: ctx.timestamp,
      });
    }
  });
  test.clock.advance(new TimeDuration(COMBAT_RULES.tickMicroseconds));
  const combat = [...test.db.combatSchedule.matchId.filter(matchId)][0]!;
  test.withReducerTx(internal, ctx => moduleExports.advanceCombat(ctx, { arg: combat }));
}

it("records authoritative domination, mutual_destruction, and time_limit results across pvp, mixed, and solo_bot buckets", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("stats-alice", 5101n), bob = auth("stats-bob", 5102n);
  test.withReducerTx(alice, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "stats_alice" }));
  test.withReducerTx(bob, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "stats_bob" }));
  const aliceId = moduleExports.myPlayerAccount(test.viewContext(alice))[0]!.accountId;
  const bobId = moduleExports.myPlayerAccount(test.viewContext(bob))[0]!.accountId;

  const statsOf = (who: typeof alice) => moduleExports.myPlayerStats(test.viewContext(who));
  const resultsOf = (who: typeof alice) => moduleExports.myRecentMatchResults(test.viewContext(who));
  expect(statsOf(alice)).toEqual([]);
  expect(resultsOf(alice)).toEqual([]);

  // 1) Pure PvP domination victory for alice (slot 0 destroys slot 1 core).
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const pvpDomId = [...test.db.match.iter()].at(-1)!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: pvpDomId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: pvpDomId }));
  finishByCoreDestruction(test, pvpDomId, [1]);
  expect(test.db.match.id.find(pvpDomId)?.victoryReason).toBe("domination");

  const alicePvpAfterDom = statsOf(alice).find(s => s.bucket === "pvp")!;
  const bobPvpAfterDom = statsOf(bob).find(s => s.bucket === "pvp")!;
  expect(alicePvpAfterDom.matchesPlayed).toBe(1);
  expect(alicePvpAfterDom.wins).toBe(1);
  expect(alicePvpAfterDom.dominationWins).toBe(1);
  expect(alicePvpAfterDom.timeLimitWins).toBe(0);
  expect(alicePvpAfterDom.losses).toBe(0);
  expect(alicePvpAfterDom.draws).toBe(0);
  expect(alicePvpAfterDom.lastMatchId).toBe(pvpDomId);
  expect(bobPvpAfterDom.matchesPlayed).toBe(1);
  expect(bobPvpAfterDom.losses).toBe(1);
  expect(bobPvpAfterDom.wins).toBe(0);

  const aliceDomResult = resultsOf(alice)[0]!;
  expect(aliceDomResult.matchId).toBe(pvpDomId);
  expect(aliceDomResult.accountId).toBe(aliceId);
  expect(aliceDomResult.matchKind).toBe("pvp");
  expect(aliceDomResult.competitiveEligible).toBe(false);
  expect(aliceDomResult.outcome).toBe("win");
  expect(aliceDomResult.victoryReason).toBe("domination");
  expect(aliceDomResult.humanCount).toBe(2);
  expect(aliceDomResult.botCount).toBe(0);
  expect(resultsOf(bob)[0]?.outcome).toBe("loss");
  expect(resultsOf(bob)[0]?.accountId).toBe(bobId);

  // 2) Pure PvP mutual_destruction draw (both cores fall on same combat tick).
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const pvpDrawId = [...test.db.match.iter()].at(-1)!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: pvpDrawId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: pvpDrawId }));
  finishByCoreDestruction(test, pvpDrawId, [0, 1]);
  expect(test.db.match.id.find(pvpDrawId)?.victoryReason).toBe("mutual_destruction");

  expect(statsOf(alice).find(s => s.bucket === "pvp")?.draws).toBe(1);
  expect(statsOf(alice).find(s => s.bucket === "pvp")?.matchesPlayed).toBe(2);
  expect(statsOf(bob).find(s => s.bucket === "pvp")?.draws).toBe(1);
  expect(resultsOf(alice)[0]?.outcome).toBe("draw");
  expect(resultsOf(bob)[0]?.outcome).toBe("draw");

  // 3) Mixed match (2 humans + 1 bot) finished at deadline -> bucket "mixed", competitiveEligible false.
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 3 }));
  const mixedId = [...test.db.match.iter()].at(-1)!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: mixedId }));
  test.withReducerTx(alice, ctx => moduleExports.addBot(ctx, { matchId: mixedId, difficulty: "normal" }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: mixedId }));
  finishByDeadline(test, mixedId);
  expect(test.db.match.id.find(mixedId)?.victoryReason).toBe("time_limit");

  const aliceMixed = statsOf(alice).find(s => s.bucket === "mixed")!;
  expect(aliceMixed.matchesPlayed).toBe(1);
  expect(aliceMixed.wins).toBe(1);
  expect(aliceMixed.timeLimitWins).toBe(1);
  expect(aliceMixed.dominationWins).toBe(0);
  expect(resultsOf(alice)[0]?.matchKind).toBe("mixed");
  expect(resultsOf(alice)[0]?.competitiveEligible).toBe(false);
  expect(resultsOf(alice)[0]?.humanCount).toBe(2);
  expect(resultsOf(alice)[0]?.botCount).toBe(1);

  // 4) Solo vs bot match (1 human + 1 bot) finished at deadline -> bucket "solo_bot", competitiveEligible false.
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const soloId = [...test.db.match.iter()].at(-1)!.id;
  test.withReducerTx(alice, ctx => moduleExports.addBot(ctx, { matchId: soloId, difficulty: "easy" }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: soloId }));
  finishByDeadline(test, soloId);

  expect(statsOf(alice).map(s => s.bucket)).toEqual(["mixed", "pvp", "solo_bot"]);
  expect(statsOf(alice).find(s => s.bucket === "solo_bot")?.matchesPlayed).toBe(1);
  expect(statsOf(bob).map(s => s.bucket)).toEqual(["mixed", "pvp"]);
  expect(resultsOf(alice)[0]?.matchKind).toBe("solo_bot");
  expect(resultsOf(alice)[0]?.competitiveEligible).toBe(false);
  expect(resultsOf(alice)[0]?.humanCount).toBe(1);
  expect(resultsOf(alice)[0]?.botCount).toBe(1);
});

it("excludes guests, bots, bot-only matches, cancelled/expired lobbies, and performs no retroactive backfill", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const internal = TestAuth.internal();
  const alice = auth("excl-alice", 5201n), guest = auth("excl-guest", 5202n);
  test.withReducerTx(alice, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "excl_alice" }));

  // Registered human vs unregistered guest: only alice gets recorded.
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const vsGuestId = [...test.db.match.iter()].at(-1)!.id;
  test.withReducerTx(guest, ctx => moduleExports.joinMatch(ctx, { matchId: vsGuestId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: vsGuestId }));
  finishByDeadline(test, vsGuestId);

  expect(test.db.playerMatchResult.count()).toBe(1n);
  expect(test.db.playerStats.count()).toBe(1n);
  expect(moduleExports.myPlayerStats(test.viewContext(guest))).toEqual([]);
  expect(moduleExports.myRecentMatchResults(test.viewContext(guest))).toEqual([]);

  // Guest registers AFTER match finish -> zero retroactive backfill.
  test.withReducerTx(guest, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "late_guest" }));
  expect(moduleExports.myPlayerStats(test.viewContext(guest))).toEqual([]);
  expect(moduleExports.myRecentMatchResults(test.viewContext(guest))).toEqual([]);

  // Cancelled and expired lobbies never produce stats or results.
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const cancelledId = [...test.db.match.iter()].at(-1)!.id;
  test.withReducerTx(alice, ctx => moduleExports.cancelLobby(ctx, { matchId: cancelledId }));

  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const expiredId = [...test.db.match.iter()].at(-1)!.id;
  test.clock.advance(TimeDuration.fromMillis(LOBBY_RULES.idleTimeoutMs));
  const expiryTimer = test.db.lobbyExpiry.matchId.find(expiredId)!;
  test.withReducerTx(internal, ctx => moduleExports.expireLobby(ctx, { arg: expiryTimer }));

  // Direct internal call on non-finished matches is a strict no-op; client caller is rejected.
  test.withReducerTx(internal, ctx => {
    recordAuthoritativeMatchResults(ctx, cancelledId);
    recordAuthoritativeMatchResults(ctx, expiredId);
  });
  expect(() => test.withReducerTx(alice, ctx => recordAuthoritativeMatchResults(ctx, vsGuestId)))
    .toThrow("internal-only");

  // 0-human bot-only finished match produces zero results/stats.
  test.withReducerTx(internal, ctx => {
    const botOnly = ctx.db.match.insert({
      id: 0n,
      host: ctx.sender,
      phase: "finished",
      maxSlots: 2,
      winnerSlot: 0,
      victoryReason: "domination",
      winningScore5: 0n,
      startedAtUs: 10n,
      endedAtUs: 100n,
      createdAt: ctx.timestamp,
    });
    for (const slot of [0, 1]) {
      ctx.db.factionState.insert({
        id: 0n,
        matchId: botOnly.id,
        slot,
        factionKey: `${botOnly.id}:${slot}`,
        controller: "bot",
        salvage: 0,
        totalSalvageGathered: 100n,
        eliminated: slot === 1,
      });
      ctx.db.matchFinalStanding.insert({
        id: 0n,
        matchId: botOnly.id,
        slot,
        controller: "bot",
        eliminated: slot === 1,
        coreHp: slot === 0 ? 2200 : 0,
        structures: slot === 0 ? 7 : 0,
        ships: slot === 0 ? 1 : 0,
        ironGathered: 100n,
        advancedGathered: 0n,
        score5: slot === 0 ? 14400n : 100n,
      });
    }
    recordAuthoritativeMatchResults(ctx, botOnly.id);
  });

  expect(test.db.playerMatchResult.count()).toBe(1n);
  expect(test.db.playerStats.count()).toBe(1n);
});

it("is idempotent on duplicate finalization, records rematches separately, and survives retention compaction", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const internal = TestAuth.internal();
  const alice = auth("idem-alice", 5301n), bob = auth("idem-bob", 5302n);
  test.withReducerTx(alice, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "idem_alice" }));
  test.withReducerTx(bob, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "idem_bob" }));

  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const firstMatchId = [...test.db.match.iter()].at(-1)!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: firstMatchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: firstMatchId }));
  finishByDeadline(test, firstMatchId);

  const statsAfterFirst = moduleExports.myPlayerStats(test.viewContext(alice));
  const resultsAfterFirst = moduleExports.myRecentMatchResults(test.viewContext(alice));
  expect(statsAfterFirst[0]?.matchesPlayed).toBe(1);
  expect(resultsAfterFirst).toHaveLength(1);

  // Re-invoking authoritative recording on the same finished match must NOT double-count.
  test.withReducerTx(internal, ctx => recordAuthoritativeMatchResults(ctx, firstMatchId));
  expect(test.db.playerMatchResult.count()).toBe(2n);
  expect(moduleExports.myPlayerStats(test.viewContext(alice))).toEqual(statsAfterFirst);
  expect(moduleExports.myRecentMatchResults(test.viewContext(alice))).toEqual(resultsAfterFirst);

  // Runtime compaction after diagnostic grace removes all runtime rows while preserving stats & results.
  test.clock.advance(TimeDuration.fromMillis(RETENTION_RULES.diagnosticGraceMs));
  let batches = 0;
  while (batches < 20) {
    let status: string = "";
    test.withReducerTx(internal, ctx => {
      status = compactTerminalMatchBatch(ctx, firstMatchId).status;
    });
    batches++;
    if (status === "complete") break;
  }
  expect([...test.db.ship.matchId.filter(firstMatchId)]).toHaveLength(0);
  expect([...test.db.worldChunk.matchId.filter(firstMatchId)]).toHaveLength(0);
  expect(moduleExports.myPlayerStats(test.viewContext(alice))).toEqual(statsAfterFirst);
  expect(moduleExports.myRecentMatchResults(test.viewContext(alice))).toEqual(resultsAfterFirst);

  // Rematch (new matchId) increments matchesPlayed and appends a second immutable result row.
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const rematchId = [...test.db.match.iter()].at(-1)!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: rematchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: rematchId }));
  finishByDeadline(test, rematchId);

  expect(moduleExports.myPlayerStats(test.viewContext(alice))[0]?.matchesPlayed).toBe(2);
  expect(moduleExports.myRecentMatchResults(test.viewContext(alice)).map(r => r.matchId))
    .toEqual([rematchId, firstMatchId]);
});

it("caps my_recent_match_results at 20 newest rows and enforces caller isolation without exposing raw Identity", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const internal = TestAuth.internal();
  const alice = auth("cap-alice", 5401n), bob = auth("cap-bob", 5402n), guest = auth("cap-guest", 5403n);
  test.withReducerTx(alice, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "cap_alice" }));
  test.withReducerTx(bob, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "cap_bob" }));
  const aliceId = moduleExports.myPlayerAccount(test.viewContext(alice))[0]!.accountId;
  const bobId = moduleExports.myPlayerAccount(test.viewContext(bob))[0]!.accountId;

  // Insert 25 finished match results for alice and 2 for bob via internal transaction.
  test.withReducerTx(internal, ctx => {
    for (let i = 1; i <= 25; i++) {
      const result = ctx.db.playerMatchResult.insert({
        id: 0n,
        resultKey: `${1000 + i}:${aliceId}`,
        matchId: BigInt(1000 + i),
        accountId: aliceId,
        slot: 0,
        matchKind: "pvp",
        competitiveEligible: false,
        outcome: i % 2 === 0 ? "win" : "loss",
        victoryReason: "domination",
        humanCount: 2,
        botCount: 0,
        coreHp: 2200,
        structures: 8,
        ships: 2,
        ironGathered: BigInt(i * 100),
        advancedGathered: 0n,
        score5: BigInt(15000 + i),
        endedAtUs: BigInt(i * 10_000_000),
      });
      rememberRecentMatchResult(ctx, aliceId, result.id);
    }
    for (let i = 1; i <= 2; i++) {
      const result = ctx.db.playerMatchResult.insert({
        id: 0n,
        resultKey: `${2000 + i}:${bobId}`,
        matchId: BigInt(2000 + i),
        accountId: bobId,
        slot: 1,
        matchKind: "solo_bot",
        competitiveEligible: false,
        outcome: "win",
        victoryReason: "time_limit",
        humanCount: 1,
        botCount: 1,
        coreHp: 2200,
        structures: 7,
        ships: 1,
        ironGathered: 500n,
        advancedGathered: 0n,
        score5: 14000n,
        endedAtUs: BigInt(i * 5_000_000),
      });
      rememberRecentMatchResult(ctx, bobId, result.id);
    }
    ctx.db.playerStats.insert({
      statsKey: `${aliceId}:pvp`,
      accountId: aliceId,
      bucket: "pvp",
      matchesPlayed: 25,
      wins: 12,
      losses: 13,
      draws: 0,
      dominationWins: 12,
      timeLimitWins: 0,
      totalIronGathered: 32500n,
      totalAdvancedGathered: 0n,
      bestScore5: 15025n,
      lastMatchId: 1025n,
      updatedAtUs: 250_000_000n,
    });
  });

  const aliceResults = moduleExports.myRecentMatchResults(test.viewContext(alice));
  expect(aliceResults).toHaveLength(STATS_RULES.recentMatchResultsLimit);
  expect(test.db.playerMatchResult.count()).toBe(27n);
  expect(test.db.recentPlayerResults.accountId.find(aliceId)?.resultIds).toEqual(aliceResults.map(r=>r.id));
  expect(test.db.recentPlayerResults.accountId.find(bobId)?.resultIds).toHaveLength(2);
  expect(aliceResults[0]?.matchId).toBe(1025n);
  expect(aliceResults.at(-1)?.matchId).toBe(1006n);
  expect(aliceResults.every(row => row.accountId === aliceId)).toBe(true);
  expect("identity" in aliceResults[0]!).toBe(false);

  const bobResults = moduleExports.myRecentMatchResults(test.viewContext(bob));
  expect(bobResults.map(row => row.matchId)).toEqual([2002n, 2001n]);
  expect(moduleExports.myPlayerStats(test.viewContext(bob))).toEqual([]);

  expect(moduleExports.myPlayerStats(test.viewContext(alice))).toHaveLength(1);
  expect("identity" in moduleExports.myPlayerStats(test.viewContext(alice))[0]!).toBe(false);
  expect(moduleExports.myPlayerStats(test.viewContext(guest))).toEqual([]);
  expect(moduleExports.myRecentMatchResults(test.viewContext(guest))).toEqual([]);
});


it("records authoritative placement batches in combat, ties and deadline snapshots with member-only lookup",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const internal=TestAuth.internal(), alice=auth("place-alice",5501n), bob=auth("place-bob",5502n), outsider=auth("place-out",5503n);
  const lookup=(who:typeof alice,matchId:bigint)=>moduleExports.getMyMatchPlacements(test.procedureContext(who),{matchId});
  const create=()=>{
    test.withReducerTx(alice,ctx=>moduleExports.createMatch(ctx,{maxSlots:4}));
    const id=[...test.db.match.iter()].at(-1)!.id;
    test.withReducerTx(bob,ctx=>moduleExports.joinMatch(ctx,{matchId:id}));
    for(let i=0;i<2;i++)test.withReducerTx(alice,ctx=>moduleExports.addBot(ctx,{matchId:id,difficulty:"easy"}));
    test.withReducerTx(alice,ctx=>moduleExports.startMatch(ctx,{matchId:id}));
    return id;
  };
  const id=create();
  expect(lookup(alice,id)).toEqual([]);
  expect(()=>test.withReducerTx(alice,ctx=>recordMatchPlacements(ctx,id))).toThrow("internal-only");
  expect(()=>test.withReducerTx(alice,ctx=>recordEliminationBatch(ctx,id,[]))).toThrow("internal-only");
  // Two cores fall together, leaving two survivors; a later combat batch
  // eliminates Bob, preserving the original tied third-place batch.
  finishByCoreDestruction(test,id,[2,3]);
  expect(test.db.match.id.find(id)?.phase).toBe("active");
  const early=[...test.db.factionElimination.matchId.filter(id)].sort((a,b)=>a.slot-b.slot);
  expect(early.map(r=>[r.slot,r.batch])).toEqual([[2,1],[3,1]]);
  expect(early[0]?.observedAtUs).toBe(early[1]?.observedAtUs);
  finishByCoreDestruction(test,id,[1]);
  expect(test.db.match.id.find(id)?.winnerSlot).toBe(0);
  const result=lookup(alice,id);
  expect(result[0]?.complete).toBe(true);
  expect(result[0]?.entries).toEqual([{slot:0,rank:1},{slot:1,rank:2},{slot:2,rank:3},{slot:3,rank:3}]);
  expect(lookup(bob,id)).toEqual(result);
  expect(lookup(outsider,id)).toEqual([]);
  expect(lookup(auth("place-alice",5599n),id)).toEqual(result);
  expect([...test.db.factionElimination.matchId.filter(id)].filter(e=>e.slot===1)[0]?.batch).toBe(2);
  test.withReducerTx(internal,ctx=>recordMatchPlacements(ctx,id));
  expect(test.db.matchPlacement.count()).toBe(1n);
  expect(lookup(alice,id)).toEqual(result);

  // Compaction intentionally excludes durable placement evidence.
  test.clock.advance(TimeDuration.fromMillis(RETENTION_RULES.diagnosticGraceMs));
  for(let i=0;i<100;i++){
    const batch=test.withReducerTx(internal,ctx=>compactTerminalMatchBatch(ctx,id));
    if(batch.status==="complete")break;
    expect(batch.status).toBe("more");
  }
  expect([...test.db.ship.matchId.filter(id)]).toHaveLength(0);
  expect(lookup(alice,id)).toEqual(result);
  expect([...test.db.factionElimination.matchId.filter(id)]).toHaveLength(3);

  const deadlineId=create();
  finishByCoreDestruction(test,deadlineId,[2,3]);
  finishByDeadline(test,deadlineId);
  const deadlineResult=lookup(alice,deadlineId)[0]!;
  expect(deadlineResult.complete).toBe(true);
  expect(deadlineResult.entries.filter(e=>e.slot>=2).map(e=>e.rank)).toEqual([3,3]);
});

it("legacy missing elimination evidence remains incomplete and does not prevent finalization",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const internal=TestAuth.internal(),alice=auth("legacy-place-a",5601n),bob=auth("legacy-place-b",5602n);
  test.withReducerTx(alice,ctx=>moduleExports.createMatch(ctx,{maxSlots:3}));
  const id=[...test.db.match.iter()].at(-1)!.id;
  test.withReducerTx(bob,ctx=>moduleExports.joinMatch(ctx,{matchId:id}));
  test.withReducerTx(alice,ctx=>moduleExports.addBot(ctx,{matchId:id,difficulty:"easy"}));
  test.withReducerTx(alice,ctx=>moduleExports.startMatch(ctx,{matchId:id}));
  test.withReducerTx(internal,ctx=>{
    const f=[...ctx.db.factionState.matchId.filter(id)].find(row=>row.slot===2)!;
    ctx.db.factionState.id.update({...f,eliminated:true});
    const core=[...ctx.db.structure.matchId.filter(id)].find(row=>row.ownerSlot===2&&row.kind==="command_core")!;
    ctx.db.structure.id.delete(core.id);
  });
  finishByDeadline(test,id);
  expect(test.db.match.id.find(id)?.phase).toBe("finished");
  const snapshot=moduleExports.getMyMatchPlacements(test.procedureContext(alice),{matchId:id})[0]!;
  expect(snapshot.complete).toBe(false);
  expect(snapshot.reason).toBe("missing-elimination-evidence");
  expect(snapshot.entries).toEqual([]);
  // Existing terminal snapshot cannot be upgraded by duplicate recording.
  test.withReducerTx(internal,ctx=>recordMatchPlacements(ctx,id));
  expect(test.db.matchPlacement.count()).toBe(1n);
});
