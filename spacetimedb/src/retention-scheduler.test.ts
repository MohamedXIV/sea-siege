import { expect, it } from "vitest";
import { ConnectionId, ScheduleAt, TimeDuration } from "spacetimedb";
import { createModuleTestHarness, TestAuth } from "spacetimedb/server/test-utils";
import spacetimedb, * as moduleExports from "./index";
import { queueTerminalCompaction } from "./retention-scheduler.ts";
import { auditMatchRetention } from "./retention-audit.ts";
import { RETENTION_RULES } from "./sim/retention-policy.ts";

const auth = (sub: string, id: bigint) => TestAuth.fromJwtPayload(
  JSON.stringify({ iss: "https://retention-schedule.test.invalid", sub }), new ConnectionId(id));

it("queues newly terminal lobbies once, honors grace and resumes one bounded batch per wake", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const host = auth("host", 1301n), guest = auth("guest", 1302n), internal = TestAuth.internal();
  const create = () => {
    test.withReducerTx(host, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
    return [...test.db.match.iter()].at(-1)!.id;
  };
  const closed = create(), other = create(), legacy = create();
  test.withReducerTx(host, ctx => moduleExports.cancelLobby(ctx, { matchId: closed }));
  const first = test.db.retentionSchedule.matchId.find(closed)!;
  const progress = test.db.retentionProgress.matchId.find(closed)!;
  expect(first.dueAtUs - progress.endedAtUs).toBe(BigInt(RETENTION_RULES.diagnosticGraceMs)*1000n);
  expect(progress.status).toBe("queued");
  test.withReducerTx(internal, ctx => {
    queueTerminalCompaction(ctx, closed);
    queueTerminalCompaction(ctx, other);
    // Historical terminal row not transitioned through the current lifecycle.
    const old = ctx.db.match.id.find(legacy)!;
    ctx.db.match.id.update({...old, phase:"cancelled", endedAtUs:ctx.timestamp.microsSinceUnixEpoch});
    const node = [...ctx.db.salvageNode.matchId.filter(closed)][0]!;
    for(let i=0;i<RETENTION_RULES.maxRowsPerBatch*2;i++)ctx.db.salvageNode.insert({...node,id:0n});
  });
  expect(test.db.retentionSchedule.count()).toBe(1n);
  expect(test.db.retentionProgress.matchId.find(legacy)).toBeNull();
  expect(() => test.withReducerTx(guest, ctx => moduleExports.compactMatchRuntime(ctx,{arg:first}))).toThrow("internal-only");
  expect(() => test.withReducerTx(internal, ctx => moduleExports.compactMatchRuntime(ctx,{arg:first}))).toThrow("not elapsed");
  let rows=0, otherRows=0;
  test.withReducerTx(internal, ctx => {
    rows=auditMatchRetention(ctx.db,closed)!.runtimeRows;
    otherRows=auditMatchRetention(ctx.db,other)!.runtimeRows;
  });
  test.clock.advance(TimeDuration.fromMillis(RETENTION_RULES.diagnosticGraceMs));
  test.withReducerTx(internal, ctx => moduleExports.compactMatchRuntime(ctx,{arg:first}));
  expect(test.db.retentionProgress.matchId.find(closed)?.deletedRows).toBe(BigInt(RETENTION_RULES.maxRowsPerBatch));
  const successor=test.db.retentionSchedule.matchId.find(closed)!;
  expect(successor.scheduledId).not.toBe(first.scheduledId);
  test.withReducerTx(internal, ctx => moduleExports.compactMatchRuntime(ctx,{arg:first}));
  expect(test.db.retentionSchedule.matchId.find(closed)).toEqual(successor);
  let steps=1;
  while(test.db.retentionSchedule.matchId.find(closed)){
    const job=test.db.retentionSchedule.matchId.find(closed)!;
    test.clock.advance(TimeDuration.fromMillis(RETENTION_RULES.nextBatchDelayMs));
    test.withReducerTx(internal, ctx=>moduleExports.compactMatchRuntime(ctx,{arg:job}));
    expect(++steps).toBeLessThanOrEqual(Math.ceil(rows/RETENTION_RULES.maxRowsPerBatch)+1);
  }
  expect(test.db.retentionProgress.matchId.find(closed)?.status).toBe("complete");
  expect(test.db.retentionProgress.matchId.find(closed)?.deletedRows).toBe(BigInt(rows));
  test.withReducerTx(internal,ctx=>{
    expect(auditMatchRetention(ctx.db,closed)!.runtimeRows).toBe(0);
    expect(auditMatchRetention(ctx.db,other)!.runtimeRows).toBe(otherRows);
    queueTerminalCompaction(ctx,closed);
  });
  expect(test.db.retentionSchedule.count()).toBe(0n);
  expect(test.db.match.id.find(closed)?.phase).toBe("cancelled");
  expect([...test.db.matchMember.matchId.filter(closed)]).toHaveLength(1);
  expect(moduleExports.myCompletedStandings(test.viewContext(host))).toEqual([]);
});

it("blocks pending construction rather than retrying; orphan callback cannot mutate unrelated world",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const host=auth("host",1311n),internal=TestAuth.internal();
  test.withReducerTx(host,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}));
  const id=[...test.db.match.iter()][0]!.id;
  test.withReducerTx(host,ctx=>moduleExports.cancelLobby(ctx,{matchId:id}));
  const structure=[...test.db.structure.matchId.filter(id)][0]!;
  const job=test.db.retentionSchedule.matchId.find(id)!;
  test.withReducerTx(internal,ctx=>{
    ctx.db.constructionSchedule.insert({scheduledId:0n,structureId:structure.id,scheduledAt:ScheduleAt.time(job.dueAtUs)});
    const orphan=ctx.db.constructionSchedule.insert({scheduledId:0n,structureId:999999999n,scheduledAt:ScheduleAt.time(job.dueAtUs)});
    // Missing target exits before any world mutation; in real runtime one-shot
    // is consumed on success. No global orphan deletion or attribution.
    moduleExports.completeConstruction(ctx,{arg:orphan});
    expect(ctx.db.structure.id.find(structure.id)).toEqual(structure);
  });
  test.clock.advance(TimeDuration.fromMillis(RETENTION_RULES.diagnosticGraceMs));
  test.withReducerTx(internal,ctx=>moduleExports.compactMatchRuntime(ctx,{arg:job}));
  expect(test.db.retentionProgress.matchId.find(id)?.status).toBe("blocked");
  expect(test.db.retentionProgress.matchId.find(id)?.reason).toContain("pending-schedules");
  expect(test.db.retentionSchedule.matchId.find(id)).toBeNull();
  expect(test.db.structure.id.find(structure.id)).toEqual(structure);
});
