import { expect, it } from "vitest";
import { ConnectionId, ScheduleAt, TimeDuration } from "spacetimedb";
import { createModuleTestHarness, TestAuth } from "spacetimedb/server/test-utils";
import spacetimedb, * as moduleExports from "./index";
import { auditMatchRetention, auditOrphanConstructionSchedules } from "./retention-audit.ts";
import { compactTerminalMatchBatch, type CompactionBatch } from "./retention-compaction.ts";
import { RETENTION_RULES } from "./sim/retention-policy.ts";
import { MATCH_RULES } from "./sim/match-outcome.ts";

const auth = (sub: string, id: bigint) => TestAuth.fromJwtPayload(
  JSON.stringify({ iss: "https://compaction.test.invalid", sub }), new ConnectionId(id));

it("compacts terminal runtime in resumable bounded batches and retains exact authorized results", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const host = auth("host", 1201n), guest = auth("guest", 1202n), outsider = auth("outsider", 1203n);
  const internal = TestAuth.internal();
  const create = () => {
    test.withReducerTx(host, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
    return [...test.db.match.iter()].at(-1)!.id;
  };
  const finishedId = create(), activeId = create(), cancelledId = create();
  for (const id of [finishedId, activeId]) {
    test.withReducerTx(guest, ctx => moduleExports.joinMatch(ctx, { matchId: id }));
    test.withReducerTx(host, ctx => moduleExports.startMatch(ctx, { matchId: id }));
  }
  test.withReducerTx(host, ctx => moduleExports.cancelLobby(ctx, { matchId: cancelledId }));
  test.clock.advance(TimeDuration.fromMillis(MATCH_RULES.durationMs));
  const timer = [...test.db.matchDeadline.matchId.filter(finishedId)][0]!;
  test.withReducerTx(internal, ctx => {
    moduleExports.finishMatchAtDeadline(ctx, { arg: timer });
    if (ctx.db.matchDeadline.scheduledId.find(timer.scheduledId))
      ctx.db.matchDeadline.scheduledId.delete(timer.scheduledId);
  });
  const inspect = (id: bigint) => {
    let result: ReturnType<typeof auditMatchRetention> = null;
    test.withReducerTx(internal, ctx => { result = auditMatchRetention(ctx.db, id); });
    return result as ReturnType<typeof auditMatchRetention>;
  };
  const compact = (id: bigint) => {
    let result: CompactionBatch | null = null;
    test.withReducerTx(internal, ctx => { result = compactTerminalMatchBatch(ctx, id); });
    return result as unknown as CompactionBatch;
  };
  // A minimal duel may contain fewer than 64 rows. Expand this isolated
  // terminal fixture with synthetic resource rows solely to exercise batching.
  test.withReducerTx(internal, ctx => {
    const node = [...ctx.db.salvageNode.matchId.filter(finishedId)][0]!;
    for (let i = 0; i < RETENTION_RULES.maxRowsPerBatch * 2; i++)
      ctx.db.salvageNode.insert({ ...node, id: 0n });
  });
  const before = inspect(finishedId)!;
  expect(before.runtimeRows).toBeGreaterThan(RETENTION_RULES.maxRowsPerBatch);
  const activeBefore = inspect(activeId)!;
  const cancelledBefore = inspect(cancelledId)!;
  const match = test.db.match.id.find(finishedId);
  const standings = [...test.db.matchFinalStanding.matchId.filter(finishedId)];
  const members = [...test.db.matchMember.matchId.filter(finishedId)];
  const factions = [...test.db.factionState.matchId.filter(finishedId)];
  expect(() => test.withReducerTx(guest, ctx => compactTerminalMatchBatch(ctx, finishedId))).toThrow("internal-only");
  expect(compact(finishedId)).toEqual({ status: "blocked", deleted: 0, reasons: ["diagnostic-grace"] });
  test.clock.advance(TimeDuration.fromMillis(RETENTION_RULES.diagnosticGraceMs - 1));
  expect(compact(finishedId).status).toBe("blocked");
  expect(inspect(finishedId)).toEqual(before);
  test.clock.advance(TimeDuration.fromMillis(1));
  expect(compact(activeId).status).toBe("blocked");
  expect(compact(999999n).status).toBe("blocked");
  // Corrupt only a test fixture; incomplete durable records must fail closed.
  const standing = standings[0]!;
  test.withReducerTx(internal, ctx => ctx.db.matchFinalStanding.id.delete(standing.id));
  expect(compact(finishedId).status).toBe("blocked");
  test.withReducerTx(internal, ctx => ctx.db.matchFinalStanding.insert(standing));
  const durableStandings = [...test.db.matchFinalStanding.matchId.filter(finishedId)];
  const run = (id: bigint, expected: number) => {
    let removed = 0, batches = 0;
    for (;;) {
      const result = compact(id);
      expect(result.status).not.toBe("blocked");
      expect(result.deleted).toBeLessThanOrEqual(RETENTION_RULES.maxRowsPerBatch);
      removed += result.deleted;
      batches++;
      expect(batches).toBeLessThanOrEqual(Math.ceil(expected / RETENTION_RULES.maxRowsPerBatch) + 1);
      if (result.status === "complete") break;
    }
    expect(removed).toBe(expected);
    expect(compact(id)).toEqual({ status: "complete", deleted: 0 });
    expect(inspect(id)!.runtimeRows).toBe(0);
    console.log("COMPACTION_FIXTURE " + JSON.stringify({ matchId: String(id), removed, batches }));
  };
  const first = compact(finishedId);
  expect(first.status).toBe("more");
  expect(first.deleted).toBe(RETENTION_RULES.maxRowsPerBatch);
  // Simulate interruption: remaining rows are the persisted progress.
  expect(inspect(finishedId)!.runtimeRows).toBe(before.runtimeRows - first.deleted);
  run(finishedId, before.runtimeRows - first.deleted);
  run(cancelledId, cancelledBefore.runtimeRows);
  expect(test.db.match.id.find(finishedId)).toEqual(match);
  expect([...test.db.matchFinalStanding.matchId.filter(finishedId)]).toEqual(durableStandings);
  expect([...test.db.matchMember.matchId.filter(finishedId)]).toEqual(members);
  expect([...test.db.factionState.matchId.filter(finishedId)]).toEqual(factions);
  expect(moduleExports.myCompletedStandings(test.viewContext(host))).toHaveLength(2);
  expect(moduleExports.myCompletedStandings(test.viewContext(guest))).toHaveLength(2);
  expect(moduleExports.myCompletedStandings(test.viewContext(outsider))).toEqual([]);
  expect(inspect(activeId)).toEqual(activeBefore);
  expect(inspect(cancelledId)!.durable).toEqual(cancelledBefore.durable);
  const rematch = create();
  expect(inspect(rematch)!.runtimeRows).toBeGreaterThan(0);
});

it("detects orphan construction timers without silently deleting or attributing them", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  test.withReducerTx(TestAuth.internal(), ctx => {
    expect(auditOrphanConstructionSchedules(ctx.db)).toEqual([]);
    const orphan = ctx.db.constructionSchedule.insert({
      scheduledId: 0n, structureId: 999999n,
      scheduledAt: ScheduleAt.time(ctx.timestamp.microsSinceUnixEpoch + 1000n),
    });
    expect(auditOrphanConstructionSchedules(ctx.db)).toEqual([orphan.scheduledId]);
    expect(ctx.db.constructionSchedule.scheduledId.find(orphan.scheduledId)).toEqual(orphan);
  });
});
