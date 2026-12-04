import { ScheduleAt } from "spacetimedb";
import type { ReducerCtx } from "spacetimedb/server";
import spacetimedb, { retentionSchedule } from "./schema.ts";
import { compactTerminalMatchBatch } from "./retention-compaction.ts";
import { RETENTION_RULES } from "./sim/retention-policy.ts";

type Ctx = ReducerCtx<typeof spacetimedb.schemaType>;

function schedule(ctx: Ctx, matchId: bigint, endedAtUs: bigint, dueAtUs: bigint): void {
  ctx.db.retentionSchedule.insert({
    scheduledId: 0n, matchId, endedAtUs, dueAtUs, scheduledAt: ScheduleAt.time(dueAtUs),
  });
}

/** Called only by trusted terminal transitions. No public enqueue/backfill.
 * One persistent marker prevents duplicate jobs even after completion. */
export function queueTerminalCompaction(ctx: Ctx, matchId: bigint): void {
  const match = ctx.db.match.id.find(matchId);
  if (!match || !["finished", "cancelled", "expired"].includes(match.phase)) return;
  if (ctx.db.retentionProgress.matchId.find(matchId) || ctx.db.retentionSchedule.matchId.find(matchId)) return;
  ctx.db.retentionProgress.insert({
    matchId, endedAtUs: match.endedAtUs, phase: match.phase,
    status: "queued", deletedRows: 0n, reason: "",
    updatedAtUs: ctx.timestamp.microsSinceUnixEpoch,
  });
  schedule(ctx, matchId, match.endedAtUs,
    match.endedAtUs + BigInt(RETENTION_RULES.diagnosticGraceMs) * 1000n);
}

export const compactMatchRuntime = spacetimedb.reducer(
  { onSchedule: retentionSchedule },
  { arg: retentionSchedule.rowType },
  (ctx, { arg }) => {
    if (!ctx.senderAuth.isInternal) throw new Error("Retention scheduler is internal-only");
    const timer = ctx.db.retentionSchedule.scheduledId.find(arg.scheduledId);
    if (!timer || timer.matchId !== arg.matchId || timer.dueAtUs !== arg.dueAtUs ||
        timer.endedAtUs !== arg.endedAtUs) return;
    const nowUs = ctx.timestamp.microsSinceUnixEpoch;
    if (nowUs < timer.dueAtUs) throw new Error("Retention deadline has not elapsed");
    const progress = ctx.db.retentionProgress.matchId.find(timer.matchId);
    const match = ctx.db.match.id.find(timer.matchId);
    // Consume this one-shot before inserting its unique-match successor.
    // Deletion and all progress updates are in the same reducer transaction.
    ctx.db.retentionSchedule.scheduledId.delete(timer.scheduledId);
    if (!progress || !["queued", "running"].includes(progress.status)) return;
    if (!match || match.endedAtUs !== timer.endedAtUs ||
        progress.endedAtUs !== timer.endedAtUs || match.phase !== progress.phase) {
      ctx.db.retentionProgress.matchId.update({
        ...progress, status: "blocked", reason: "terminal-generation-mismatch", updatedAtUs: nowUs,
      });
      return;
    }
    const batch = compactTerminalMatchBatch(ctx, timer.matchId);
    if (batch.status === "blocked") {
      ctx.db.retentionProgress.matchId.update({
        ...progress, status: "blocked", reason: batch.reasons.join(","), updatedAtUs: nowUs,
      });
      return; // Fail closed; operator review, no hot retry loop.
    }
    ctx.db.retentionProgress.matchId.update({
      ...progress, status: batch.status === "complete" ? "complete" : "running",
      deletedRows: progress.deletedRows + BigInt(batch.deleted), reason: "", updatedAtUs: nowUs,
    });
    if (batch.status === "more")
      schedule(ctx, timer.matchId, timer.endedAtUs, nowUs + BigInt(RETENTION_RULES.nextBatchDelayMs) * 1000n);
  },
);
