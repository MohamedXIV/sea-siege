import { ScheduleAt } from "spacetimedb";
import { t, SenderError } from "spacetimedb/server";
import spacetimedb, { combatSchedule } from "./schema.ts";
import { decodeTerrainChunks } from "./sim/navigation.ts";
import { matchStillActive } from "./sim/match-outcome.ts";
import { dispatchAim, dispatchFire, type WeaponSource } from "./sim/combat-command-dispatch.ts";
import { prepareStructureOnline, type StructureKind } from "./sim/construction.ts";
import { boundedDeltaSeconds, SHIP_MOTION_RULES } from "./sim/ship-motion.ts";
import {
  advanceTurret, desiredBearing, type TurretKind,
} from "./sim/turret-aim.ts";
import {
  COMBAT_RULES, prepareProjectileStep, terrainLineOfSight, weaponDefinition,
  type CombatBody,
} from "./sim/combat.ts";
import {
  ATTACK_RULES, dispatchAttackOrder, planAttackStep, type AttackableTarget,
} from "./sim/attack-order.ts";
import { dispatchMovement } from "./sim/world-command-dispatch.ts";
import { createThreatRouting, type CellPenalty } from "./sim/bot-threat-navigation.ts";
import { mayControlFaction } from "./sim/faction-ownership.ts";
import { chooseDefenseTarget } from "./sim/defense-targeting.ts";
import { calculateFinalStandings } from "./sim/final-standings.ts";
import { cancelMatchConstruction } from "./match-cleanup.ts";
import { queueTerminalCompaction } from "./retention-scheduler.ts";
import { recordAuthoritativeMatchResults } from "./player-stats.ts";
import { recordCompetitiveAssessment } from "./competitive-eligibility.ts";
import { recordEliminationBatch, recordMatchPlacements } from "./match-placements.ts";


/**
 * Clients may request a bearing but may not update turret angles directly.
 * This command intentionally does not accept/read enemy target IDs, so aiming
 * alone cannot be abused as a hidden-unit discovery oracle.
 */
export const aimWeapon = spacetimedb.reducer(
  { sourceType: t.string(), sourceId: t.u64(), desiredAngleDeg: t.f64() },
  (ctx, { sourceType, sourceId, desiredAngleDeg }) => {
    if (sourceType !== "ship" && sourceType !== "structure")
      throw new SenderError("Weapon unavailable");
    const vessel = sourceType === "ship" ? ctx.db.ship.id.find(sourceId) : undefined;
    const cannon = sourceType === "structure" ? ctx.db.structure.id.find(sourceId) : undefined;
    if (!vessel && (!cannon || cannon.kind !== "cannon"))
      throw new SenderError("Weapon unavailable");
    const matchId = vessel ? vessel.matchId : cannon!.matchId;
    const match = ctx.db.match.id.find(matchId);
    if (!match || !matchStillActive(match.phase, match.startedAtUs,
      ctx.timestamp.microsSinceUnixEpoch)) throw new SenderError("Match is not active");
    const member = Array.from(ctx.db.matchMember.matchId.filter(matchId))
      .find(row => row.identity.isEqual(ctx.sender));
    const faction = member ? Array.from(ctx.db.factionState.matchId.filter(matchId))
      .find(row => row.slot === member.slot && row.controller === "human") : undefined;
    if (!faction || faction.eliminated ||
        (vessel ? vessel.ownerSlot !== faction.slot : cannon!.ownerSlot !== faction.slot))
      throw new SenderError("Weapon unavailable");
    const source: WeaponSource = vessel
      ? { type: "ship", id: vessel.id, matchId, ownerSlot: vessel.ownerSlot,
          kind: vessel.kind, x: vessel.x, y: vessel.y, hp: vessel.hp,
          complete: true, connected: true, turretAngleDeg: vessel.turretAngleDeg,
          lastFiredAtUs: vessel.lastFiredAtUs }
      : { type: "structure", id: cannon!.id, matchId, ownerSlot: cannon!.ownerSlot,
          kind: cannon!.kind, x: cannon!.gridX + cannon!.width / 2,
          y: cannon!.gridY + cannon!.height / 2, hp: cannon!.hp,
          complete: cannon!.complete, connected: cannon!.connected,
          turretAngleDeg: cannon!.turretAngleDeg, lastFiredAtUs: cannon!.lastFiredAtUs };
    const result = dispatchAim({
      faction: { matchId, slot: faction.slot, controller: "human", eliminated: faction.eliminated },
      source, desiredAngleDeg,
    }, {
      clearAim: (type,id) => {
        for (const row of Array.from(ctx.db.turretAim.matchId.filter(matchId)))
          if (row.sourceType === type && row.sourceId === id)
            ctx.db.turretAim.id.delete(row.id);
      },
      upsertAim: (type,id,angle) => {
        const current = Array.from(ctx.db.turretAim.matchId.filter(matchId))
          .find(row => row.sourceType === type && row.sourceId === id);
        if(current){
          if(current.desiredAngleDeg!==angle)
            ctx.db.turretAim.id.update({...current,desiredAngleDeg:angle});
        }else ctx.db.turretAim.insert({
          id: 0n, matchId, sourceType: type, sourceId: id, desiredAngleDeg: angle,
        });
      },
      ensureCombatTick: () => {
        if (!Array.from(ctx.db.combatSchedule.matchId.filter(matchId)).length)
          ctx.db.combatSchedule.insert({
            scheduledId: 0n, matchId,
            scheduledAt: ScheduleAt.interval(COMBAT_RULES.tickMicroseconds),
            lastTickAt: ctx.timestamp,
          });
      },
    });
    if (!result.ok) throw new SenderError(result.reason);
  },
);

/**
 * Persistent RTS attack order. The combat scheduler owns the actual approach,
 * aim and fire loop; the client only names an authorized hostile target once.
 */
export const issueAttackOrder = spacetimedb.reducer(
  { shipId: t.u64(), targetType: t.string(), targetId: t.u64() },
  (ctx, { shipId, targetType, targetId }) => {
    if (targetType !== "ship" && targetType !== "structure")
      throw new SenderError("Target not visible or unavailable");
    const vessel = ctx.db.ship.id.find(shipId);
    if (!vessel) throw new SenderError("Cannot command another player's ship");
    const match = ctx.db.match.id.find(vessel.matchId);
    if (!match || !matchStillActive(match.phase, match.startedAtUs,
      ctx.timestamp.microsSinceUnixEpoch)) throw new SenderError("Match is not active");
    const member = Array.from(ctx.db.matchMember.matchId.filter(vessel.matchId))
      .find(row => row.identity.isEqual(ctx.sender));
    const faction = Array.from(ctx.db.factionState.matchId.filter(vessel.matchId))
      .find(row => row.slot === vessel.ownerSlot && row.controller === "human");
    if (!member || !faction ||
        !mayControlFaction(member.slot, vessel.ownerSlot, faction.eliminated))
      throw new SenderError("Cannot command another player's ship");

    const targetShip = targetType === "ship" ? ctx.db.ship.id.find(targetId) : undefined;
    const targetStructure = targetType === "structure"
      ? ctx.db.structure.id.find(targetId) : undefined;
    const target: AttackableTarget | null = targetShip
      ? {
          id: targetShip.id, matchId: targetShip.matchId,
          ownerSlot: targetShip.ownerSlot, type: "ship",
          x: targetShip.x, y: targetShip.y, hp: targetShip.hp,
        }
      : targetStructure
        ? {
            id: targetStructure.id, matchId: targetStructure.matchId,
            ownerSlot: targetStructure.ownerSlot, type: "structure",
            x: targetStructure.gridX + targetStructure.width / 2,
            y: targetStructure.gridY + targetStructure.height / 2,
            hp: targetStructure.hp,
          }
        : null;

    const result = dispatchAttackOrder({
      faction: {
        matchId: vessel.matchId, slot: faction.slot,
        controller: "human", eliminated: faction.eliminated,
      },
      ship: vessel, target, nowUs: ctx.timestamp.microsSinceUnixEpoch,
    }, {
      clearRoute: id => { ctx.db.shipRoute.shipId.delete(id); },
      clearHarvest: id => {
        ctx.db.harvestOrder.shipId.delete(id);
        ctx.db.materialHarvestOrder.shipId.delete(id);
      },
      upsertOrder: order => {
        const existing = ctx.db.attackOrder.shipId.find(order.shipId);
        if (existing) ctx.db.attackOrder.shipId.update({ ...existing, ...order });
        else ctx.db.attackOrder.insert(order);
      },
      stopShip: (id, revision) => {
        ctx.db.ship.id.update({
          ...vessel, velocityX: 0, velocityY: 0,
          targetX: vessel.x, targetY: vessel.y,
          revision, updatedAt: ctx.timestamp,
        });
      },
      ensureCombatTick: () => {
        if (!Array.from(ctx.db.combatSchedule.matchId.filter(vessel.matchId)).length)
          ctx.db.combatSchedule.insert({
            scheduledId: 0n, matchId: vessel.matchId,
            scheduledAt: ScheduleAt.interval(COMBAT_RULES.tickMicroseconds),
            lastTickAt: ctx.timestamp,
          });
      },
    });
    if (!result.ok) throw new SenderError(result.reason);
  },
);

/** Fire at a current server-observed target; no raw point-and-click blind attacks. */
export const fireWeapon = spacetimedb.reducer(
  { sourceType: t.string(), sourceId: t.u64(), targetType: t.string(), targetId: t.u64() },
  (ctx, { sourceType, sourceId, targetType, targetId }) => {
    if (sourceType !== "ship" && sourceType !== "structure")
      throw new SenderError("Weapon unavailable");
    if (targetType !== "ship" && targetType !== "structure")
      throw new SenderError("Target not visible or unavailable");
    const vessel = sourceType === "ship" ? ctx.db.ship.id.find(sourceId) : undefined;
    const cannon = sourceType === "structure" ? ctx.db.structure.id.find(sourceId) : undefined;
    if (!vessel && (!cannon || cannon.kind !== "cannon"))
      throw new SenderError("Weapon unavailable");
    const matchId = vessel ? vessel.matchId : cannon!.matchId;
    const match = ctx.db.match.id.find(matchId);
    if (!match || !matchStillActive(match.phase, match.startedAtUs,
      ctx.timestamp.microsSinceUnixEpoch)) throw new SenderError("Match is not active");
    const member = Array.from(ctx.db.matchMember.matchId.filter(matchId))
      .find(row => row.identity.isEqual(ctx.sender));
    const faction = member ? Array.from(ctx.db.factionState.matchId.filter(matchId))
      .find(row => row.slot === member.slot && row.controller === "human") : undefined;
    if (!faction || faction.eliminated ||
        (vessel ? vessel.ownerSlot !== faction.slot : cannon!.ownerSlot !== faction.slot))
      throw new SenderError("Weapon unavailable");
    const hostileShip = targetType === "ship" ? ctx.db.ship.id.find(targetId) : undefined;
    const hostileStructure = targetType === "structure" ?
      ctx.db.structure.id.find(targetId) : undefined;
    const world = ctx.db.worldConfig.matchId.find(matchId);
    if (!world) throw new SenderError("Missing world");
    const terrain = decodeTerrainChunks(
      world.mapCells, Array.from(ctx.db.worldChunk.matchId.filter(matchId)),
    );
    const source: WeaponSource = vessel
      ? { type: "ship", id: vessel.id, matchId, ownerSlot: vessel.ownerSlot,
          kind: vessel.kind, x: vessel.x, y: vessel.y, hp: vessel.hp,
          complete: true, connected: true, turretAngleDeg: vessel.turretAngleDeg,
          lastFiredAtUs: vessel.lastFiredAtUs }
      : { type: "structure", id: cannon!.id, matchId, ownerSlot: cannon!.ownerSlot,
          kind: cannon!.kind, x: cannon!.gridX + cannon!.width / 2,
          y: cannon!.gridY + cannon!.height / 2, hp: cannon!.hp,
          complete: cannon!.complete, connected: cannon!.connected,
          turretAngleDeg: cannon!.turretAngleDeg, lastFiredAtUs: cannon!.lastFiredAtUs };
    const target = hostileShip
      ? { id: hostileShip.id, matchId: hostileShip.matchId,
          ownerSlot: hostileShip.ownerSlot, type: "ship" as const,
          x: hostileShip.x, y: hostileShip.y, hp: hostileShip.hp }
      : hostileStructure
        ? { id: hostileStructure.id, matchId: hostileStructure.matchId,
            ownerSlot: hostileStructure.ownerSlot, type: "structure" as const,
            x: hostileStructure.gridX + hostileStructure.width / 2,
            y: hostileStructure.gridY + hostileStructure.height / 2,
            hp: hostileStructure.hp }
        : null;
    const result = dispatchFire({
      faction: { matchId, slot: faction.slot, controller: "human", eliminated: faction.eliminated },
      source, target, nowUs: ctx.timestamp.microsSinceUnixEpoch,
      targetVisible: true, terrain, mapCells: world.mapCells,
      projectileCount: Array.from(ctx.db.projectile.matchId.filter(matchId)).length,
    }, {
      markFired: (_,atUs) => {
        if (vessel) ctx.db.ship.id.update({
          ...vessel, lastFiredAtUs: atUs, updatedAt: ctx.timestamp,
        });
        else ctx.db.structure.id.update({ ...cannon!, lastFiredAtUs: atUs });
      },
      insertProjectile: shot => { ctx.db.projectile.insert({ id: 0n, ...shot }); },
      ensureCombatTick: () => {
        if (!Array.from(ctx.db.combatSchedule.matchId.filter(matchId)).length)
          ctx.db.combatSchedule.insert({
            scheduledId: 0n, matchId,
            scheduledAt: ScheduleAt.interval(COMBAT_RULES.tickMicroseconds),
            lastTickAt: ctx.timestamp,
          });
      },
    });
    if (!result.ok) throw new SenderError(result.reason);
  },
);

/** Impact-time projectiles; exactly one bounded tick per *moving match*. */
export const advanceCombat = spacetimedb.reducer(
  { onSchedule: combatSchedule },
  { arg: combatSchedule.rowType },
  (ctx, { arg }) => {


    /** Build one match-scoped server-owned collision snapshot, never a client collection. */
    function combatBodies(matchId: bigint): CombatBody[] {

      const bodies: CombatBody[] = [];
      for (const vessel of ctx.db.ship.matchId.filter(matchId)) {
        const faction = vessel.ownerSlot;
        if (vessel.hp <= 0) continue;
        bodies.push({
          entityType: "ship", id: vessel.id, faction, x: vessel.x, y: vessel.y,
          radius: vessel.radiusCells, hp: vessel.hp, kind: vessel.kind,
        });
      }
      for (const row of ctx.db.structure.matchId.filter(matchId)) {
        if (row.hp <= 0) continue;
        bodies.push({
          entityType: "structure", id: row.id, faction: row.ownerSlot,
          x: row.gridX, y: row.gridY, width: row.width, height: row.height,
          hp: row.hp, kind: row.kind,
        });
      }
      return bodies;
    }

    /** Remove obsolete steering intent when a source is eliminated. */
    function clearAim(sourceType: string, sourceId: bigint): void {
      for (const aim of Array.from(ctx.db.turretAim.matchId.filter(timer!.matchId))) {
        if (aim.sourceType === sourceType && aim.sourceId === sourceId)
          ctx.db.turretAim.id.delete(aim.id);
      }
    }

    /** Combat deaths never pay peaceful demolition refunds. */
    function destroyShip(id: bigint): void {
      clearAim("ship", id);
      ctx.db.harvestOrder.shipId.delete(id);
      ctx.db.materialHarvestOrder.shipId.delete(id);
      ctx.db.shipRefit.shipId.delete(id);
      ctx.db.shipRoute.shipId.delete(id);
      ctx.db.attackOrder.shipId.delete(id);
      // Orders that named the destroyed hull have no valid target anymore.
      const dying = ctx.db.ship.id.find(id);
      if (dying) {
        for (const order of Array.from(ctx.db.attackOrder.matchId.filter(dying.matchId)))
          if (order.targetType === "ship" && order.targetId === id)
            ctx.db.attackOrder.shipId.delete(order.shipId);
      }
      ctx.db.ship.id.delete(id);
    }
    function destroyStructure(id: bigint): void {
      const row = ctx.db.structure.id.find(id);
      if (!row) return;
      clearAim("structure", id);
      ctx.db.structure.id.delete(id);
      for (const order of Array.from(ctx.db.attackOrder.matchId.filter(row.matchId)))
        if (order.targetType === "structure" && order.targetId === id)
          ctx.db.attackOrder.shipId.delete(order.shipId);
      for (const timer of Array.from(ctx.db.constructionSchedule.structureId.filter(id)))
        ctx.db.constructionSchedule.scheduledId.delete(timer.scheduledId);
      if (row.kind === "shipyard") {
        for (const order of Array.from(ctx.db.productionOrder.yardId.filter(id)))
          ctx.db.productionOrder.id.delete(order.id);
      }
    }
    
    /** Immediately propagate support loss, then refresh all online flags. */
    function reconcileSupport(matchId: bigint): void {
      const config = ctx.db.worldConfig.matchId.find(matchId);
      if (!config) throw new Error("Missing combat world");
      const rows = Array.from(ctx.db.structure.matchId.filter(matchId));
      const platforms = rows.filter(row => row.kind === "platform" && row.complete && row.hp > 0);
      for (const st of rows) {
        if (st.channel !== "superstructure") continue;
        let supported = true;
        for (let dy = 0; dy < st.height && supported; dy++) for (let dx = 0; dx < st.width; dx++) {
          const x = st.gridX + dx, y = st.gridY + dy;
          if (!platforms.some(deck => deck.ownerSlot === st.ownerSlot &&
              x >= deck.gridX && x < deck.gridX + deck.width &&
              y >= deck.gridY && y < deck.gridY + deck.height)) {
            supported = false;
            break;
          }
        }
        if (!supported) destroyStructure(st.id);
      }
      const surviving = Array.from(ctx.db.structure.matchId.filter(matchId));
      const shapes = surviving.map(row => ({ ...row, kind: row.kind as StructureKind }));
      const online=prepareStructureOnline(shapes,config.mapCells);
      for (const st of surviving) {
        const connected = online({ ...st, kind: st.kind as StructureKind });
        if (st.connected !== connected) ctx.db.structure.id.update({ ...st, connected });
      }
    }
    
    /** An eliminated faction cannot retain controllable units or paid job queues. */
    function reconcileEliminations(matchId: bigint): void {
      const factions = Array.from(ctx.db.factionState.matchId.filter(matchId));
      const cores = Array.from(ctx.db.structure.matchId.filter(matchId))
        .filter((row) => row.kind === "command_core" && row.hp > 0);
      const living = new Set(cores.map((row) => row.ownerSlot));
      const newlyEliminated = factions.filter(faction => !living.has(faction.slot) && !faction.eliminated);
      if (newlyEliminated.length) recordEliminationBatch(ctx, matchId, newlyEliminated);
      for (const faction of newlyEliminated) {
        ctx.db.factionState.id.update({ ...faction, eliminated: true });
        for (const ship of Array.from(ctx.db.ship.matchId.filter(matchId)))
          if (ship.ownerSlot === faction.slot) destroyShip(ship.id);
        for (const st of Array.from(ctx.db.structure.matchId.filter(matchId)))
          if (st.ownerSlot === faction.slot) destroyStructure(st.id);
      }
      if (living.size > 1) return;
      const match = ctx.db.match.id.find(matchId);
      if (!match || !matchStillActive(match.phase, match.startedAtUs, ctx.timestamp.microsSinceUnixEpoch)) return;
      ctx.db.match.id.update({
        ...match, phase: "finished",
        winnerSlot: living.size === 1 ? [...living][0]! : -1,
        victoryReason: living.size === 1 ? "domination" : "mutual_destruction",
        winningScore5: 0n,
        endedAtUs: ctx.timestamp.microsSinceUnixEpoch,
      });
      // Report what survived at the moment the final Core fell. Keep a
      // durable server snapshot even though live world views now close.
      if (!Array.from(ctx.db.matchFinalStanding.matchId.filter(matchId)).length) {
        for (const row of calculateFinalStandings(
          Array.from(ctx.db.factionState.matchId.filter(matchId)),
          Array.from(ctx.db.structure.matchId.filter(matchId)),
          Array.from(ctx.db.ship.matchId.filter(matchId)),
          Array.from(ctx.db.materialBalance.matchId.filter(matchId)),
        )) ctx.db.matchFinalStanding.insert({ id: 0n, matchId, ...row });
      }
      recordMatchPlacements(ctx, matchId);
      recordCompetitiveAssessment(ctx, matchId);
      recordAuthoritativeMatchResults(ctx, matchId);
      // Cancel the one-shot deadline when combat has already decided the match.
      for (const pending of Array.from(ctx.db.matchDeadline.matchId.filter(matchId)))
        ctx.db.matchDeadline.scheduledId.delete(pending.scheduledId);
      // No further periodic economy / movement / combat activity after match finish.
      for (const job of Array.from(ctx.db.economySchedule.matchId.filter(matchId)))
        ctx.db.economySchedule.scheduledId.delete(job.scheduledId);
      for (const job of Array.from(ctx.db.motionSchedule.matchId.filter(matchId)))
        ctx.db.motionSchedule.scheduledId.delete(job.scheduledId);
      for (const job of Array.from(ctx.db.botSchedule.matchId.filter(matchId)))
        ctx.db.botSchedule.scheduledId.delete(job.scheduledId);
      cancelMatchConstruction(ctx,matchId);
      for (const job of Array.from(ctx.db.projectile.matchId.filter(matchId)))
        ctx.db.projectile.id.delete(job.id);
      for (const job of Array.from(ctx.db.turretAim.matchId.filter(matchId)))
        ctx.db.turretAim.id.delete(job.id);
      for (const job of Array.from(ctx.db.attackOrder.matchId.filter(matchId)))
        ctx.db.attackOrder.shipId.delete(job.shipId);
      for (const event of Array.from(ctx.db.combatImpact.matchId.filter(matchId)))
        ctx.db.combatImpact.id.delete(event.id);
      queueTerminalCompaction(ctx, matchId);
    }
    if (!ctx.senderAuth.isInternal) throw new Error("Combat scheduler is internal-only");
    const timer = ctx.db.combatSchedule.scheduledId.find(arg.scheduledId);
    if (!timer) return;
    const match = ctx.db.match.id.find(timer.matchId);
    if (!match || !matchStillActive(match.phase, match.startedAtUs, ctx.timestamp.microsSinceUnixEpoch)) {
      ctx.db.combatSchedule.scheduledId.delete(timer.scheduledId);
      return;
    }
    const seconds = boundedDeltaSeconds(
      timer.lastTickAt.microsSinceUnixEpoch, ctx.timestamp.microsSinceUnixEpoch,
    );
    if (seconds === 0) return;

    /**
     * Persistent Attack Target loop. Each order re-reads the live target,
     * plans an approach or engagement with pure geometry, then reuses the
     * SAME dispatchAim/dispatchFire validators as a manual command. The tick
     * never invents damage or a projectile; a denied shot simply waits.
     */
    const nowUs = ctx.timestamp.microsSinceUnixEpoch;
    // Impact events live long enough to reach a browser subscription, then
    // expire on this same match timer without persistent history growth.
    for (const event of Array.from(ctx.db.combatImpact.matchId.filter(timer.matchId)))
      if (nowUs - event.createdAtUs >= 850_000n)
        ctx.db.combatImpact.id.delete(event.id);
    const attackOrders = Array.from(ctx.db.attackOrder.matchId.filter(timer.matchId))
      .sort((a, b) => a.shipId < b.shipId ? -1 : a.shipId > b.shipId ? 1 : 0);
    // A fixed Cannon has no Move/Attack command, so its authoritative
    // defense automatically acquires hostile targets in its firing radius.
    const installedCannons = Array.from(ctx.db.structure.matchId.filter(timer.matchId))
      .filter(row => row.kind === "cannon" && row.complete && row.hp > 0)
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const activeCannons = installedCannons.filter(row => row.connected);
    let attackMapCells = 0;
    let attackTerrain: Uint8Array | null = null;
    let attackEnvironment: Readonly<{
      mapCells: number; terrain: Uint8Array;
      vessels: readonly { id: bigint; x: number; y: number; radius: number }[];
      footprints: readonly { x: number; y: number; width: number; height: number }[];
    }> | null = null;
    if (attackOrders.length || activeCannons.length) {
      const world = ctx.db.worldConfig.matchId.find(timer.matchId);
      if (!world) throw new Error("Missing combat world");
      attackMapCells = world.mapCells;
      attackTerrain = decodeTerrainChunks(
        world.mapCells, Array.from(ctx.db.worldChunk.matchId.filter(timer.matchId)),
      );
      // Collision geometry is only needed for an actual chase re-path.
      // Aiming, fire and fixed-defense scans don't need these extra arrays.
    }
    const getAttackEnvironment=()=>attackEnvironment??=( {
      mapCells:attackMapCells,terrain:attackTerrain!,
      vessels:Array.from(ctx.db.ship.matchId.filter(timer.matchId))
        .map(v=>({id:v.id,x:v.x,y:v.y,radius:v.radiusCells})),
      footprints:Array.from(ctx.db.structure.matchId.filter(timer.matchId))
        .filter(row=>row.channel==="surface")
        .map(row=>({x:row.gridX,y:row.gridY,width:row.width,height:row.height})),
    });
    const factionsBySlot=new Map(Array.from(ctx.db.factionState.matchId.filter(timer.matchId))
      .map(row=>[row.slot,row] as const));
    // Only engagements write these tables before the turret/projectile phase.
    // Keep local counts/groups current as the same ports commit mutations.
    const initialAims=Array.from(ctx.db.turretAim.matchId.filter(timer.matchId));
    const aimsBySource=new Map<string,typeof initialAims>();
    const aimKey=(type:string,id:bigint)=>type+":"+id.toString();
    for(const aim of initialAims){
      const key=aimKey(aim.sourceType,aim.sourceId);
      const group=aimsBySource.get(key)??[];
      group.push(aim);aimsBySource.set(key,group);
    }
    let projectileCount:number|undefined;
    let threatForSlot:((slot:number)=>CellPenalty|undefined)|undefined;
    const ensureMotionTick = (): void => {
      if (Array.from(ctx.db.motionSchedule.matchId.filter(timer.matchId)).length) return;
      ctx.db.motionSchedule.insert({
        scheduledId: 0n, matchId: timer.matchId,
        scheduledAt: ScheduleAt.interval(SHIP_MOTION_RULES.tickMicroseconds),
        lastTickAt: ctx.timestamp,
      });
    };
    const movementPorts = (shipId: bigint) => ({
      cancelHarvest: (id: bigint) => {
        ctx.db.harvestOrder.shipId.delete(id);
        ctx.db.materialHarvestOrder.shipId.delete(id);
      },
      setRoute: (next: Readonly<{
        shipId: bigint; matchId: bigint; cellPath: readonly number[];
        revision: bigint; repathAfterUs: bigint;
      }> | null) => {
        const existing = ctx.db.shipRoute.shipId.find(shipId);
        if (!next) {
          if (existing) ctx.db.shipRoute.shipId.delete(shipId);
        } else if (existing) {
          ctx.db.shipRoute.shipId.update({
            ...existing, cellPath: [...next.cellPath], cursor: 0,
            revision: next.revision, repathAfterUs: next.repathAfterUs,
          });
        } else {
          ctx.db.shipRoute.insert({ ...next, cellPath: [...next.cellPath], cursor: 0 });
        }
      },
      updateShip: (next: Readonly<{
        shipId: bigint; targetX: number; targetY: number;
        revision: bigint; stopImmediately: boolean;
      }>) => {
        const row = ctx.db.ship.id.find(next.shipId);
        if (!row) throw new Error("Ship disappeared during attack approach");
        ctx.db.ship.id.update({
          ...row, targetX: next.targetX, targetY: next.targetY,
          velocityX: next.stopImmediately ? 0 : row.velocityX,
          velocityY: next.stopImmediately ? 0 : row.velocityY,
          revision: next.revision, updatedAt: ctx.timestamp,
        });
      },
      ensureMotionTick,
    });
    /**
     * One shared authoritative engagement path for ships AND fixed Cannons.
     * It calls the very same dispatchAim/dispatchFire validators and writes
     * the same turret/projectile rows. Only target selection and ship approach
     * differ; there are no duplicated weapon/damage algorithms to maintain.
     */
    const engageWeapon = (
      source: WeaponSource,
      target: AttackableTarget,
      faction: Readonly<{
        matchId: bigint; slot: number; controller: "human" | "bot";
        eliminated: boolean;
      }>,
    ): void => {
      dispatchAim({
        faction, source, desiredAngleDeg: desiredBearing(source, target),
      }, {
        clearAim: (type, id) => {
          const key=aimKey(type,id);
          for(const aim of aimsBySource.get(key)??[])ctx.db.turretAim.id.delete(aim.id);
          aimsBySource.delete(key);
        },
        upsertAim: (type, id, angle) => {
          const key=aimKey(type,id);
          const group=aimsBySource.get(key);
          const current=group?.[0];
          if(current){
            if(current.desiredAngleDeg!==angle){
              const next={...current,desiredAngleDeg:angle};
              ctx.db.turretAim.id.update(next);
              group![0]=next;
            }
          }else{
            const next=ctx.db.turretAim.insert({id:0n,matchId:timer.matchId,
              sourceType:type,sourceId:id,desiredAngleDeg:angle});
            aimsBySource.set(key,[next]);
          }
        },
        ensureCombatTick: () => {},
      });
      // A denied shot stays denied: target, LOS, cooldown, alignment and
      // projectile count are never synthesized by the automatic controller.
      dispatchFire({
        faction, source, target, nowUs, terrain: attackTerrain!,
        mapCells: attackMapCells, targetVisible: true,
        projectileCount: projectileCount??=Array.from(ctx.db.projectile.matchId.filter(timer.matchId)).length,
      }, {
        markFired: (_, atUs) => {
          if (source.type === "ship") {
            const row = ctx.db.ship.id.find(source.id);
            if (row) ctx.db.ship.id.update({
              ...row, lastFiredAtUs: atUs, updatedAt: ctx.timestamp,
            });
          } else {
            const row = ctx.db.structure.id.find(source.id);
            if (row) ctx.db.structure.id.update({ ...row, lastFiredAtUs: atUs });
          }
        },
        insertProjectile: shot => {
          ctx.db.projectile.insert({id:0n,...shot});
          projectileCount!++;
        },
        ensureCombatTick: () => {},
      });
    };
    for (const order of attackOrders) {
      const vessel = ctx.db.ship.id.find(order.shipId);
      if (!vessel || vessel.hp <= 0 || vessel.matchId !== timer.matchId) {
        ctx.db.attackOrder.shipId.delete(order.shipId);
        continue;
      }
      const weapon = weaponDefinition(vessel.kind);
      const faction = factionsBySlot.get(vessel.ownerSlot);
      if (!weapon || !faction || faction.eliminated) {
        ctx.db.attackOrder.shipId.delete(order.shipId);
        continue;
      }
      let target: AttackableTarget | null = null;
      if (order.targetType === "ship") {
        const row = ctx.db.ship.id.find(order.targetId);
        if (row && row.hp > 0 && row.matchId === timer.matchId &&
            row.ownerSlot !== vessel.ownerSlot) {
          target = {
            id: row.id, matchId: row.matchId, ownerSlot: row.ownerSlot,
            type: "ship", x: row.x, y: row.y, hp: row.hp,
          };
        }
      } else if (order.targetType === "structure") {
        const row = ctx.db.structure.id.find(order.targetId);
        if (row && row.hp > 0 && row.matchId === timer.matchId &&
            row.ownerSlot !== vessel.ownerSlot) {
          target = {
            id: row.id, matchId: row.matchId, ownerSlot: row.ownerSlot,
            type: "structure",
            x: row.gridX + row.width / 2, y: row.gridY + row.height / 2, hp: row.hp,
          };
        }
      }
      // planAttackStep ignores LOS outside weapon range; skip that ray.
      const lineOfSight = Boolean(target && attackTerrain &&
        Math.hypot(vessel.x-target.x,vessel.y-target.y)<=Math.min(weapon.range,weapon.vision)&&
        terrainLineOfSight(
          { x: vessel.x, y: vessel.y }, { x: target.x, y: target.y },
          attackTerrain, attackMapCells,
        ));
      const plan = planAttackStep({
        ship: { x: vessel.x, y: vessel.y }, target,
        // dispatchFire enforces BOTH weapon.range and weapon.vision.
        // Siege has range=11 but vision=9.5: do not stop at 10 cells
        // and keep retrying a shot the server will never authorize.
        weaponRange: Math.min(weapon.range, weapon.vision),
        mapCells: attackMapCells, lineOfSight,
      });
      if (plan.kind === "cancel") {
        ctx.db.attackOrder.shipId.delete(order.shipId);
        continue;
      }
      const capability = {
        matchId: timer.matchId, slot: faction.slot,
        controller: (faction.controller === "bot" ? "bot" : "human") as "human" | "bot",
        eliminated: faction.eliminated,
      } as const;
      if (plan.kind === "chase") {
        // Only re-path when idle and outside the throttle. The motion schedule
        // owns the actual approach; the combat tick keeps re-evaluating range.
        if (!ctx.db.shipRoute.shipId.find(vessel.id) && nowUs >= order.nextChaseAtUs) {
          let issued = false;
          if(capability.controller==="bot"&&!threatForSlot){
            const hardSlots=new Set(Array.from(ctx.db.botController.matchId.filter(timer.matchId))
              .filter(row=>row.difficulty==="hard").map(row=>row.slot));
            threatForSlot=createThreatRouting(attackTerrain!,attackMapCells,activeCannons,hardSlots);
          }
          const cellPenalty=capability.controller==="bot"?threatForSlot?.(faction.slot):undefined;
          for (const destination of plan.destinations) {
            const moved = dispatchMovement({
              faction: capability, ship: vessel, destination,
              environment: getAttackEnvironment(), destinationVisible: true, cellPenalty,
            }, movementPorts(vessel.id));
            // A successful zero-length move does not represent a chase.
            if (moved.ok && ctx.db.shipRoute.shipId.find(vessel.id)) { issued = true; break; }
            if (moved.ok) break;
          }
          ctx.db.attackOrder.shipId.update({
            ...order,
            nextChaseAtUs: nowUs + (issued ? ATTACK_RULES.chaseRepathUs :
              capability.controller==="bot" ? ATTACK_RULES.botFailedRepathUs : ATTACK_RULES.humanFailedRepathUs),
          });
        }
        continue;
      }
      // Engage: stop the approach cleanly rather than drifting past a target.
      if (ctx.db.shipRoute.shipId.find(vessel.id) ||
          vessel.velocityX !== 0 || vessel.velocityY !== 0) {
        ctx.db.shipRoute.shipId.delete(vessel.id);
        ctx.db.ship.id.update({
          ...vessel, velocityX: 0, velocityY: 0, updatedAt: ctx.timestamp,
        });
      }
      const standing = ctx.db.ship.id.find(vessel.id) ?? vessel;
      const source: WeaponSource = {
        type: "ship", id: standing.id, matchId: timer.matchId,
        ownerSlot: standing.ownerSlot, kind: standing.kind,
        x: standing.x, y: standing.y, hp: standing.hp,
        complete: true, connected: true,
        turretAngleDeg: standing.turretAngleDeg,
        lastFiredAtUs: standing.lastFiredAtUs,
      };
      if (target) engageWeapon(source, target, capability);
    }

    if (activeCannons.length) {
      // Compute one match snapshot for all fixed defenses. No hidden sensors:
      // the battlefield is openly visible, but faction ownership still gates
      // fire and allies are never targeted.
      const targets: AttackableTarget[] = combatBodies(timer.matchId).map(body => ({
        id: body.id, matchId: timer.matchId, ownerSlot: body.faction,
        type: body.entityType,
        x: body.entityType === "ship" ? body.x : body.x + body.width / 2,
        y: body.entityType === "ship" ? body.y : body.y + body.height / 2,
        hp: body.hp,
      }));
      for (const cannon of activeCannons) {
        const faction = factionsBySlot.get(cannon.ownerSlot);
        if (!faction || faction.eliminated) continue;
        const source: WeaponSource = {
          type: "structure", id: cannon.id, matchId: timer.matchId,
          ownerSlot: cannon.ownerSlot, kind: "cannon",
          x: cannon.gridX + cannon.width / 2,
          y: cannon.gridY + cannon.height / 2,
          hp: cannon.hp, complete: cannon.complete, connected: cannon.connected,
          turretAngleDeg: cannon.turretAngleDeg,
          lastFiredAtUs: cannon.lastFiredAtUs,
        };
        const target = chooseDefenseTarget(source, targets, attackTerrain!, attackMapCells);
        if (target) engageWeapon(source, target, {
          matchId: timer.matchId, slot: faction.slot,
          controller: faction.controller === "bot" ? "bot" : "human",
          eliminated: faction.eliminated,
        });
      }
    }

    const aiming = [...aimsBySource.values()].flat()
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    for (const order of aiming) {
      const vessel = order.sourceType === "ship" ? ctx.db.ship.id.find(order.sourceId) : undefined;
      const cannon = order.sourceType === "structure" ? ctx.db.structure.id.find(order.sourceId) : undefined;
      if ((!vessel && !cannon) || (vessel && vessel.hp <= 0) ||
          (cannon && (cannon.kind !== "cannon" || !cannon.complete ||
                      !cannon.connected || cannon.hp <= 0))) {
        ctx.db.turretAim.id.delete(order.id);
        continue;
      }
      const kind = vessel ? vessel.kind : "cannon";
      if (!weaponDefinition(kind)) {
        ctx.db.turretAim.id.delete(order.id);
        continue;
      }
      const current = vessel ? vessel.turretAngleDeg : cannon!.turretAngleDeg;
      const stepped = advanceTurret(current, order.desiredAngleDeg, kind as TurretKind, seconds);
      if (stepped.angle !== current) {
        if (vessel) ctx.db.ship.id.update({
          ...vessel, turretAngleDeg: stepped.angle, updatedAt: ctx.timestamp,
        });
        else ctx.db.structure.id.update({ ...cannon!, turretAngleDeg: stepped.angle });
      }
      if (stepped.aligned) ctx.db.turretAim.id.delete(order.id);
    }
    const projectiles = Array.from(ctx.db.projectile.matchId.filter(timer.matchId))
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    let lostSurface = false;
    let lostCore = false;
    let stepProjectile:ReturnType<typeof prepareProjectileStep>|undefined;
    for (const row of projectiles) {
      // A projectile in free flight does not mutate collision bodies.
      // Re-read only after a real impact, including lethal/splash damage.
      stepProjectile ??= prepareProjectileStep(combatBodies(timer.matchId));
      const output = stepProjectile({
        x: row.x, y: row.y, vx: row.vx, vy: row.vy,
        sourceFaction: row.sourceFaction, damage: row.damage, splash: row.splash,
        structureMultiplier: row.structureMultiplier, remainingRange: row.remainingRange,
      }, seconds);
      if (!output.next) {
        // Never approximate an impact from the last displayed position. At a
        // hit use the actual swept server collision point; on range expiry
        // compute the exact final travel distance of this simulation step.
        const speed = Math.hypot(row.vx, row.vy);
        const travelled = Math.min(row.remainingRange, speed * seconds);
        const terminal = output.impact?.point ?? {
          x: row.x + row.vx / speed * travelled,
          y: row.y + row.vy / speed * travelled,
        };
        ctx.db.combatImpact.insert({
          id: 0n, matchId: timer.matchId, projectileId: row.id,
          kind: output.impact ? "hit" : "splash",
          x: terminal.x, y: terminal.y, createdAtUs: nowUs,
        });
      }
      if (output.impact) {
        stepProjectile = undefined;
        for (const hit of output.impact.hits) {
          if (hit.entityType === "ship") {
            const vessel = ctx.db.ship.id.find(hit.id);
            if (!vessel) continue;
            if (hit.damage >= vessel.hp) destroyShip(hit.id);
            else ctx.db.ship.id.update({ ...vessel, hp: vessel.hp - hit.damage });
          } else {
            const structure = ctx.db.structure.id.find(hit.id);
            if (!structure) continue;
            if(hit.damage>=structure.hp){
              if(structure.channel==="surface")lostSurface=true;
              if(structure.kind==="command_core")lostCore=true;
              destroyStructure(hit.id);
            }else ctx.db.structure.id.update({...structure,hp:structure.hp-hit.damage});
          }
        }
      }
      if (!output.next) ctx.db.projectile.id.delete(row.id);
      else ctx.db.projectile.id.update({
        ...row, x: output.next.x, y: output.next.y,
        remainingRange: output.next.remainingRange,
      });
    }
    // HP-only damage cannot change deck connectivity or the set of living
    // cores. Preserve end-of-projectile-batch reconciliation on topology loss.
    if(lostSurface)reconcileSupport(timer.matchId);
    if(lostCore)reconcileEliminations(timer.matchId);
    // Core loss can close the match in this very transaction. Do not let
    // the pre-impact cannon snapshot or remaining-work calculation retain
    // its periodic combat timer after the authoritative terminal snapshot.
    if(ctx.db.match.id.find(timer.matchId)?.phase!=="active"){
      ctx.db.combatSchedule.scheduledId.delete(timer.scheduledId);
      return;
    }
    const remaining = Array.from(ctx.db.projectile.matchId.filter(timer.matchId)).length;
    const pendingAim = Array.from(ctx.db.turretAim.matchId.filter(timer.matchId)).length;
    const pendingAttacks = Array.from(ctx.db.attackOrder.matchId.filter(timer.matchId)).length;
    const pendingImpacts = Array.from(ctx.db.combatImpact.matchId.filter(timer.matchId)).length;
    if (remaining === 0 && pendingAim === 0 && pendingAttacks === 0 &&
        installedCannons.length === 0 && pendingImpacts === 0)
      ctx.db.combatSchedule.scheduledId.delete(timer.scheduledId);
    else ctx.db.combatSchedule.scheduledId.update({
      ...timer, lastTickAt: ctx.timestamp,
    });
  },
);
