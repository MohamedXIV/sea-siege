import type { ReducerCtx } from "spacetimedb/server";
import type spacetimedb from "./schema.ts";

type Db = ReducerCtx<typeof spacetimedb.schemaType>["db"];

function count(rows: Iterable<unknown>): number {
  let result = 0;
  for (const _ of rows) result++;
  return result;
}

/**
 * Read-only, one-match inventory for isolated tests and future operator tooling.
 * Not exported from the module entrypoint, not a reducer, not a public view.
 * All lookups use existing match/structure indexes; no global sweep.
 * Review eligibility is NOT authorization to delete or a byte/billing estimate.
 */
export function inspectRetentionEligibility(db: Db, matchId: bigint) {
  const match = db.match.id.find(matchId);
  if (!match) return null;
  const members = [...db.matchMember.matchId.filter(matchId)];
  const factions = [...db.factionState.matchId.filter(matchId)];
  const standings = [...db.matchFinalStanding.matchId.filter(matchId)];
  const durable = {
    match: 1,
    matchMember: members.length,
    factionState: factions.length,
    matchFinalStanding: standings.length,
  };
  let constructionSchedule = 0;
  for (const row of db.structure.matchId.filter(matchId))
    constructionSchedule += count(db.constructionSchedule.structureId.filter(row.id));
  const schedules = {
    constructionSchedule,
    motionSchedule: count(db.motionSchedule.matchId.filter(matchId)),
    combatSchedule: count(db.combatSchedule.matchId.filter(matchId)),
    economySchedule: count(db.economySchedule.matchId.filter(matchId)),
    botSchedule: count(db.botSchedule.matchId.filter(matchId)),
    matchDeadline: count(db.matchDeadline.matchId.filter(matchId)),
    lobbyExpiry: db.lobbyExpiry.matchId.find(matchId) ? 1 : 0,
  };
  const reasons: string[] = [];
  const finished = match.phase === "finished";
  const closedLobby = match.phase === "cancelled" || match.phase === "expired";
  if (!finished && !closedLobby) reasons.push("not-terminal");
  if (Object.values(schedules).some(n => n > 0)) reasons.push("pending-schedules");
  const factionSlots = new Map(factions.map(f => [f.slot, f]));
  const memberSlots = new Set(members.map(m => m.slot));
  if (factionSlots.size !== factions.length || factions.length === 0 ||
      factions.some(f => f.slot >= match.maxSlots || !["human", "bot"].includes(f.controller)))
    reasons.push("invalid-faction-ledger");
  if (memberSlots.size !== members.length ||
      new Set(members.map(m => m.identity.toHexString())).size !== members.length ||
      !members.some(m => m.identity.isEqual(match.host) && m.slot === 0) ||
      members.some(m => {
        const faction = factionSlots.get(m.slot);
        return !faction || faction.controller !== "human" || faction.factionKey !== m.factionKey;
      }) ||
      factions.some(f => f.controller === "human" && !memberSlots.has(f.slot)))
    reasons.push("invalid-membership-ledger");
  if (finished) {
    const standingSlots = new Set(standings.map(s => s.slot));
    if (factions.length < 2 || standingSlots.size !== standings.length ||
        standings.length !== factions.length ||
        standings.some(s => factionSlots.get(s.slot)?.controller !== s.controller))
      reasons.push("incomplete-standings");
    if (match.endedAtUs <= match.startedAtUs ||
        !["domination", "mutual_destruction", "time_limit"].includes(match.victoryReason) ||
        (match.victoryReason === "mutual_destruction"
          ? match.winnerSlot !== -1
          : !standings.some(s => s.slot === match.winnerSlot && !s.eliminated)))
      reasons.push("invalid-result");
    if (match.victoryReason === "time_limit" &&
        !standings.some(s => s.slot === match.winnerSlot && s.score5 === match.winningScore5))
      reasons.push("invalid-winning-score");
  }
  if (closedLobby && (match.startedAtUs !== 0n || match.endedAtUs < match.createdAt.microsSinceUnixEpoch ||
      standings.length !== 0 || match.winnerSlot !== -1 || match.victoryReason !== ""))
    reasons.push("ambiguous-closed-lobby");
  return {
    matchId, phase: match.phase, durable, schedules,
    reviewEligible: reasons.length === 0,
    reasons,
  };
}

/** Full row counts only for diagnostics, not the per-batch cleanup hot path. */
export function auditMatchRetention(db: Db, matchId: bigint) {
  const eligibility = inspectRetentionEligibility(db, matchId);
  if (!eligibility) return null;
  const runtime = {
    worldConfig: db.worldConfig.matchId.find(matchId) ? 1 : 0,
    worldSpawn: count(db.worldSpawn.matchId.filter(matchId)),
    worldChunk: count(db.worldChunk.matchId.filter(matchId)),
    ship: count(db.ship.matchId.filter(matchId)),
    shipRefit: count(db.shipRefit.matchId.filter(matchId)),
    shipRoute: count(db.shipRoute.matchId.filter(matchId)),
    structure: count(db.structure.matchId.filter(matchId)),
    salvageNode: count(db.salvageNode.matchId.filter(matchId)),
    materialNode: count(db.materialNode.matchId.filter(matchId)),
    materialBalance: count(db.materialBalance.matchId.filter(matchId)),
    botController: count(db.botController.matchId.filter(matchId)),
    harvestOrder: count(db.harvestOrder.matchId.filter(matchId)),
    materialHarvestOrder: count(db.materialHarvestOrder.matchId.filter(matchId)),
    productionOrder: count(db.productionOrder.matchId.filter(matchId)),
    projectile: count(db.projectile.matchId.filter(matchId)),
    turretAim: count(db.turretAim.matchId.filter(matchId)),
    attackOrder: count(db.attackOrder.matchId.filter(matchId)),
    combatImpact: count(db.combatImpact.matchId.filter(matchId)),
  };
  return {
    ...eligibility, runtime,
    runtimeRows: Object.values(runtime).reduce((sum, n) => sum + n, 0),
  };
}

/** Offline/isolated integrity audit. Never called by gameplay or by every cleanup
 * batch. Missing structures have no matchId on legacy construction timers. */
export function auditOrphanConstructionSchedules(db: Db): bigint[] {
  const orphanIds: bigint[] = [];
  for (const timer of db.constructionSchedule.iter())
    if (!db.structure.id.find(timer.structureId)) orphanIds.push(timer.scheduledId);
  return orphanIds;
}
