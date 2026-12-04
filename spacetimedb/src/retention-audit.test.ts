import { expect, it } from "vitest";
import { ConnectionId, TimeDuration } from "spacetimedb";
import { createModuleTestHarness, TestAuth } from "spacetimedb/server/test-utils";
import spacetimedb, * as moduleExports from "./index";
import { auditMatchRetention } from "./retention-audit.ts";
import { MATCH_RULES } from "./sim/match-outcome.ts";
import { LOBBY_RULES } from "./sim/lobby-policy.ts";

const auth = (sub: string, id: bigint) => TestAuth.fromJwtPayload(
  JSON.stringify({ iss: "https://retention.test.invalid", sub }), new ConnectionId(id));

it("inventories every match-scoped row without deleting anything; blocks active and incomplete results", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const host = auth("retention-host", 1001n), guest = auth("retention-guest", 1002n), internal = TestAuth.internal();
  const create = () => {
    test.withReducerTx(host, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
    return [...test.db.match.iter()].at(-1)!.id;
  };
  const finishedId = create(), lobbyId = create();
  const inspect = (id: bigint) => {
    let result: ReturnType<typeof auditMatchRetention> = null;
    test.withReducerTx(internal, ctx => { result = auditMatchRetention(ctx.db, id); });
    return result as ReturnType<typeof auditMatchRetention>;
  };
  expect(inspect(999999n)).toBeNull();
  const initial = inspect(lobbyId)!;
  expect(initial.reviewEligible).toBe(false);
  expect(initial.reasons).toContain("not-terminal");
  expect(initial.runtime.worldChunk).toBe(16);
  expect(initial.runtime.ship).toBe(1);
  expect(initial.runtime.structure).toBe(7);
  expect(initial.schedules.lobbyExpiry).toBe(1);
  test.withReducerTx(guest, ctx => moduleExports.joinMatch(ctx, { matchId: finishedId }));
  test.withReducerTx(host, ctx => moduleExports.startMatch(ctx, { matchId: finishedId }));
  expect(inspect(finishedId)!.reasons).toContain("not-terminal");
  test.clock.advance(TimeDuration.fromMillis(MATCH_RULES.durationMs));
  const deadline = [...test.db.matchDeadline.matchId.filter(finishedId)][0]!;
  test.withReducerTx(internal, ctx => {
    moduleExports.finishMatchAtDeadline(ctx, { arg: deadline });
    // Emulate successful one-shot auto-removal in the in-memory harness only.
    if (ctx.db.matchDeadline.scheduledId.find(deadline.scheduledId))
      ctx.db.matchDeadline.scheduledId.delete(deadline.scheduledId);
  });
  const report = inspect(finishedId)!;
  expect(report.reviewEligible, report.reasons.join(",")).toBe(true);
  expect(report.durable).toEqual({ match: 1, matchMember: 2, factionState: 2, matchFinalStanding: 2 });
  expect(report.runtime.ship).toBe(2);
  expect(report.runtime.structure).toBe(14);
  expect(Object.values(report.schedules).every(n => n === 0)).toBe(true);
  expect(inspect(finishedId)).toEqual(report);
  expect(inspect(lobbyId)).toEqual(initial);
  console.log("RETENTION_FIXTURE " + JSON.stringify({ ...report, matchId: String(report.matchId) }));
  const standing = [...test.db.matchFinalStanding.matchId.filter(finishedId)][0]!;
  test.withReducerTx(internal, ctx => ctx.db.matchFinalStanding.id.delete(standing.id));
  expect(inspect(finishedId)!.reviewEligible).toBe(false);
  expect(inspect(finishedId)!.reasons).toContain("incomplete-standings");
});

it("reviews cancelled and expired unplayed lobbies separately, and rejects a terminal record with pending work", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const host = auth("closed-host", 1011n), internal = TestAuth.internal();
  test.withReducerTx(host, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const cancelled = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(host, ctx => moduleExports.createMatch(ctx, { maxSlots: 4 }));
  const expired = [...test.db.match.iter()].find(row => row.id !== cancelled)!.id;
  test.withReducerTx(host, ctx => moduleExports.cancelLobby(ctx, { matchId: cancelled }));
  test.clock.advance(TimeDuration.fromMillis(LOBBY_RULES.idleTimeoutMs));
  const timer = test.db.lobbyExpiry.matchId.find(expired)!;
  test.withReducerTx(internal, ctx => moduleExports.expireLobby(ctx, { arg: timer }));
  test.withReducerTx(internal, ctx => {
    for (const id of [cancelled, expired]) {
      const report = auditMatchRetention(ctx.db, id)!;
      expect(report.reviewEligible, report.reasons.join(",")).toBe(true);
      expect(report.durable.matchFinalStanding).toBe(0);
      expect(report.runtimeRows).toBeGreaterThan(0);
      expect(report.runtime.ship).toBe(1);
      console.log("RETENTION_FIXTURE " + JSON.stringify({ ...report, matchId: String(report.matchId) }));
    }
    ctx.db.lobbyExpiry.insert({ ...timer, scheduledId: 0n, matchId: cancelled });
    expect(auditMatchRetention(ctx.db, cancelled)!.reasons).toContain("pending-schedules");
    expect(auditMatchRetention(ctx.db, cancelled)!.reviewEligible).toBe(false);
    expect(auditMatchRetention(ctx.db, expired)!.reviewEligible).toBe(true);
  });
});
