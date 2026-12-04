import type { ReducerCtx } from "spacetimedb/server";
import type spacetimedb from "./schema.ts";
import { inspectRetentionEligibility } from "./retention-audit.ts";
import { RETENTION_RULES } from "./sim/retention-policy.ts";

type Ctx = ReducerCtx<typeof spacetimedb.schemaType>;
export type CompactionBatch =
  | { status: "blocked"; deleted: 0; reasons: string[] }
  | { status: "more" | "complete"; deleted: number };

/**
 * One transaction, one match, at most maxRowsPerBatch deletions. No public API,
 * public reducer registration, legacy backfill or deployment here.
 * Scheduled caller rechecks terminal generation; construction timers attached
 * to this match must be absent. Orphans lack a target and cannot mutate a match.
 * Resume via remaining indexed rows; no offset or client-provided cursor.
 */
export function compactTerminalMatchBatch(ctx: Ctx, matchId: bigint): CompactionBatch {
  if (!ctx.senderAuth.isInternal) throw new Error("Retention compaction is internal-only");
  const db = ctx.db;
  const match = db.match.id.find(matchId);
  const block = (...reasons: string[]): CompactionBatch => ({ status: "blocked", deleted: 0, reasons });
  if (!match) return block("missing-match");
  const eligibility = inspectRetentionEligibility(db, matchId);
  if (!eligibility?.reviewEligible) return block(...(eligibility?.reasons ?? ["missing-match"]));
  const nowUs = ctx.timestamp.microsSinceUnixEpoch;
  if (nowUs < match.endedAtUs + BigInt(RETENTION_RULES.diagnosticGraceMs) * 1000n)
    return block("diagnostic-grace");
  let deleted = 0;
  function remove<T>(rows: Iterable<T>, erase: (row: T) => void): void {
    const remaining = RETENTION_RULES.maxRowsPerBatch - deleted;
    if (remaining <= 0) return;
    const batch: T[] = [];
    for (const row of rows) {
      batch.push(row);
      if (batch.length === remaining) break;
    }
    // Materialize only the bounded slice before mutating the indexed table.
    for (const row of batch) { erase(row); deleted++; }
  }
  // Dependency-first: orders and refits before ships/structures, then world.
  remove(db.attackOrder.matchId.filter(matchId), row => db.attackOrder.shipId.delete(row.shipId));
  remove(db.shipRoute.matchId.filter(matchId), row => db.shipRoute.shipId.delete(row.shipId));
  remove(db.harvestOrder.matchId.filter(matchId), row => db.harvestOrder.shipId.delete(row.shipId));
  remove(db.materialHarvestOrder.matchId.filter(matchId), row => db.materialHarvestOrder.shipId.delete(row.shipId));
  remove(db.shipRefit.matchId.filter(matchId), row => db.shipRefit.shipId.delete(row.shipId));
  remove(db.productionOrder.matchId.filter(matchId), row => db.productionOrder.id.delete(row.id));
  remove(db.projectile.matchId.filter(matchId), row => db.projectile.id.delete(row.id));
  remove(db.turretAim.matchId.filter(matchId), row => db.turretAim.id.delete(row.id));
  remove(db.combatImpact.matchId.filter(matchId), row => db.combatImpact.id.delete(row.id));
  remove(db.ship.matchId.filter(matchId), row => db.ship.id.delete(row.id));
  remove(db.structure.matchId.filter(matchId), row => db.structure.id.delete(row.id));
  remove(db.botController.matchId.filter(matchId), row => db.botController.id.delete(row.id));
  remove(db.materialBalance.matchId.filter(matchId), row => db.materialBalance.id.delete(row.id));
  remove(db.materialNode.matchId.filter(matchId), row => db.materialNode.id.delete(row.id));
  remove(db.salvageNode.matchId.filter(matchId), row => db.salvageNode.id.delete(row.id));
  remove(db.worldChunk.matchId.filter(matchId), row => db.worldChunk.id.delete(row.id));
  remove(db.worldSpawn.matchId.filter(matchId), row => db.worldSpawn.id.delete(row.id));
  if (deleted < RETENTION_RULES.maxRowsPerBatch && db.worldConfig.matchId.find(matchId)) {
    db.worldConfig.matchId.delete(matchId);
    deleted++;
  }
  return { status: deleted === RETENTION_RULES.maxRowsPerBatch ? "more" : "complete", deleted };
}
