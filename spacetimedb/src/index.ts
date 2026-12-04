import { ScheduleAt } from "spacetimedb";
import { t, SenderError } from "spacetimedb/server";
import spacetimedb, {
  motionSchedule, constructionSchedule, economySchedule, combatSchedule,
  ship, matchMember, factionState,
} from "./schema.ts";
import { deadlineMicroseconds } from "./sim/match-outcome.ts";
import { renewLobbyExpiry, requireLobbyWithinDeadline, disarmLobbyExpiry } from "./lobby-lifecycle.ts";
import { factionKey, mayControlFaction } from "./sim/faction-ownership.ts";
import { matchStillActive } from "./sim/match-outcome.ts";
export default spacetimedb;
export { myMaterialDeposits, myMaterialBalances } from "./material-views.ts";
import { generateDeterministicWorld } from "./sim/worldgen.ts";
import { generateMaterialNodes } from "./sim/material-world.ts";
import { ADVANCED_RESOURCE_KINDS, materialBalanceKey } from "./sim/materials.ts";
import { ECONOMY_RULES, creditSalvage, shipDefinition } from "./sim/economy.ts";
import { BOT_RULES } from "./sim/bot-policy.ts";
import { COMBAT_RULES } from "./sim/combat.ts";
import { dispatchMovement, dispatchConstruction } from "./sim/world-command-dispatch.ts";
import { planBoxConstruction } from "./sim/box-construction.ts";
import { nextWorkshopUpgrade } from "./sim/workshop.ts";
import { decodeTerrainChunks, findTerrainPath } from "./sim/navigation.ts";
import { createThreatRouting, type CellPenalty } from "./sim/bot-threat-navigation.ts";
import { advanceShipOnRoute, boundedDeltaSeconds, SHIP_MOTION_RULES } from "./sim/ship-motion.ts";
import { shipSpeedMultiplier, NO_SHIP_REFITS } from "./sim/ship-refits.ts";
import {
  CONSTRUCTION_RULES, initialStructures, structureDefinition, structureOnline, prepareStructureOnline,
  type StructureKind, type StructureShape,
} from "./sim/construction.ts";
import {
  prepareVesselSweep,
} from "./sim/collision.ts";

/**
 * Minimal REAL SpacetimeDB module for Sea Siege (not a browser authority clone).
 * Only non-secret lobby metadata is public. Membership and ship state are private
 * until an authenticated, identity-filtered view deliberately exposes them.
 *
 * Server-side motion, construction, salvage and shipyard queues are implemented
 * as source code. Fog-safe views and real runtime integration remain pending.
 * This module has NOT been published or integration-tested yet.
 */


/** Creates lobby + host's ship atomically. Join/start rules will expand in #4/#14. */
export const createMatch = spacetimedb.reducer(
  { maxSlots: t.u32() },
  (ctx, { maxSlots }) => {
    if (maxSlots < 2 || maxSlots > 8) throw new SenderError("Matches support 2–8 slots");
    // Choose the seed on the authoritative server, not from a player-supplied value.
    // SpacetimeDB context RNG is deterministic for reducer execution, but is not
    // intended to be cryptographically unpredictable (fine for casual RTS maps).
    const seed = ctx.random.integerInRange(0, 0xffffffff);
    const world = generateDeterministicWorld(seed, maxSlots);
    const created = ctx.db.match.insert({
      id: 0n,
      host: ctx.sender,
      phase: "lobby",
      winnerSlot: -1, victoryReason: "", winningScore5: 0n,
      startedAtUs: 0n, endedAtUs: 0n,
      maxSlots,
      createdAt: ctx.timestamp,
    });
    renewLobbyExpiry(ctx, created.id);
    ctx.db.worldConfig.insert({ matchId: created.id, seed, mapCells: world.mapCells });
    for (const spawn of world.spawns) {
      ctx.db.worldSpawn.insert({
        id: 0n, matchId: created.id, slot: spawn.slotIndex,
        gridX: spawn.gridX, gridY: spawn.gridY,
      });
    }
    for (const chunk of world.chunks) {
      ctx.db.worldChunk.insert({
        id: 0n, matchId: created.id,
        chunkX: chunk.chunkX, chunkY: chunk.chunkY,
        terrain: [...chunk.terrain],
      });
    }
    for (const node of world.deposits) {
      ctx.db.salvageNode.insert({
        id: 0n, matchId: created.id,
        gridX: node.gridX, gridY: node.gridY,
        capacity: node.capacity, remaining: node.capacity,
        regenPerSec: node.regenPerSec, contested: node.contested,
      });
    }
    // Advanced materials live alongside the legacy Salvage/Iron nodes. This
    // is additive: old persisted matches and currencies remain valid.
    for (const node of generateMaterialNodes(world)) {
      ctx.db.materialNode.insert({
        id: 0n, matchId: created.id, kind: node.kind,
        gridX: node.gridX, gridY: node.gridY,
        capacity: node.capacity, remaining: node.capacity,
        regenPerSec: node.regenPerSec, contested: node.contested,
      });
    }
    ctx.db.matchMember.insert({
      id: 0n, matchId: created.id, identity: ctx.sender, slot: 0,
      factionKey: factionKey(created.id, 0),
    });
    ctx.db.factionState.insert({
      id: 0n, matchId: created.id, slot: 0,
      factionKey: factionKey(created.id, 0), controller: "human",
      salvage: CONSTRUCTION_RULES.startingSalvage,
      totalSalvageGathered: 0n, eliminated: false,
    });
    for (const kind of ADVANCED_RESOURCE_KINDS) {
      ctx.db.materialBalance.insert({
        id: 0n, matchId: created.id, ownerSlot: 0,
        materialKey: materialBalanceKey(created.id, 0, kind),
        kind, amount: 0, totalGathered: 0n,
      });
    }
    const initial = world.spawns[0]!;
    for (const base of initialStructures(0, initial.gridX, initial.gridY)) {
      const definition = CONSTRUCTION_RULES.definitions[base.kind];
      ctx.db.structure.insert({
        id: 0n, matchId: created.id, ownerSlot: base.ownerSlot,
        kind: base.kind, channel: definition.channel, gridX: base.gridX, gridY: base.gridY,
        width: base.width, height: base.height, hp: definition.hp,
        lastFiredAtUs: -1n, turretAngleDeg: 0,
        level: 1, upgradeRemainingUs: 0n, upgradeStartedAtUs: 0n,
        complete: true, connected: true,
        completeAtUs: ctx.timestamp.microsSinceUnixEpoch,
      });
    }
    // The launch vessel must NOT spawn inside its solid 3×3 Command Core.
    const initialX = initial.gridX - 1.5;
    const initialY = initial.gridY + 1.5;
    ctx.db.ship.insert({
      id: 0n,
      matchId: created.id,
      ownerSlot: 0, factionKey: factionKey(created.id, 0),
      kind: "scout", hp: ECONOMY_RULES.ships.scout.hp,
      radiusCells: ECONOMY_RULES.ships.scout.radius,
      x: initialX,
      y: initialY,
      velocityX: 0,
      velocityY: 0,
      hullAngleDeg: 0,
      turretAngleDeg: 0,
      lastFiredAtUs: -1n,
      targetX: initialX,
      targetY: initialY,
      revision: 0n,
      updatedAt: ctx.timestamp,
    });
  },
);

/** A real identity claims at most one lobby seat; no simulated second-player client. */
export const joinMatch = spacetimedb.reducer(
  { matchId: t.u64() },
  (ctx, { matchId }) => {
    const lobby = ctx.db.match.id.find(matchId);
    if (!lobby || lobby.phase !== "lobby") throw new SenderError("Lobby unavailable");
    requireLobbyWithinDeadline(ctx, matchId);
    const occupied = new Set(Array.from(ctx.db.factionState.matchId.filter(matchId))
      .map(row => row.slot));
    for (const member of ctx.db.matchMember.matchId.filter(matchId)) {
      if (member.identity.isEqual(ctx.sender)) return; // reconnect / idempotent join
    }
    const slot = Array.from({ length: lobby.maxSlots }, (_, index) => index).find(index => !occupied.has(index));
    if (slot === undefined) throw new SenderError("Lobby full");
    ctx.db.matchMember.insert({
      id: 0n, matchId, identity: ctx.sender, slot,
      factionKey: factionKey(matchId, slot),
    });
    ctx.db.factionState.insert({
      id: 0n, matchId, slot, factionKey: factionKey(matchId, slot),
      controller: "human", salvage: CONSTRUCTION_RULES.startingSalvage,
      totalSalvageGathered: 0n, eliminated: false,
    });
    for (const kind of ADVANCED_RESOURCE_KINDS) {
      ctx.db.materialBalance.insert({
        id: 0n, matchId, ownerSlot: slot,
        materialKey: materialBalanceKey(matchId, slot, kind),
        kind, amount: 0, totalGathered: 0n,
      });
    }
    const spawn = Array.from(ctx.db.worldSpawn.matchId.filter(matchId)).find(row => row.slot === slot);
    if (!spawn) throw new SenderError("Missing server-owned spawn assignment");
    for (const base of initialStructures(slot, spawn.gridX, spawn.gridY)) {
      const definition = CONSTRUCTION_RULES.definitions[base.kind];
      ctx.db.structure.insert({
        id: 0n, matchId, ownerSlot: slot,
        kind: base.kind, channel: definition.channel, gridX: base.gridX, gridY: base.gridY,
        width: base.width, height: base.height, hp: definition.hp,
        lastFiredAtUs: -1n, turretAngleDeg: 0,
        level: 1, upgradeRemainingUs: 0n, upgradeStartedAtUs: 0n,
        complete: true, connected: true,
        completeAtUs: ctx.timestamp.microsSinceUnixEpoch,
      });
    }
    renewLobbyExpiry(ctx, matchId);
    const x = spawn.gridX - 1.5;
    const y = spawn.gridY + 1.5;
    ctx.db.ship.insert({
      id: 0n,
      matchId,
      ownerSlot: slot, factionKey: factionKey(matchId, slot),
      kind: "scout", hp: ECONOMY_RULES.ships.scout.hp,
      radiusCells: ECONOMY_RULES.ships.scout.radius,
      x,
      y,
      velocityX: 0,
      velocityY: 0,
      hullAngleDeg: 0,
      turretAngleDeg: 0,
      lastFiredAtUs: -1n,
      targetX: x,
      targetY: y,
      revision: 0n,
      updatedAt: ctx.timestamp,
    });
  },
);

export const startMatch = spacetimedb.reducer(
  { matchId: t.u64() },
  (ctx, { matchId }) => {
    const lobby = ctx.db.match.id.find(matchId);
    if (!lobby || lobby.phase !== "lobby") throw new SenderError("Lobby unavailable");
    if (!lobby.host.isEqual(ctx.sender)) throw new SenderError("Only the host may start");
    const occupiedFactions = Array.from(ctx.db.factionState.matchId.filter(matchId));
    if (occupiedFactions.length < 2) throw new SenderError("Need at least two actual members");
    requireLobbyWithinDeadline(ctx, matchId);
    disarmLobbyExpiry(ctx, matchId);
    const startUs = ctx.timestamp.microsSinceUnixEpoch;
    ctx.db.match.id.update({ ...lobby, phase: "active", startedAtUs: startUs });
    const deadlineUs = deadlineMicroseconds(startUs);
    ctx.db.matchDeadline.insert({
      scheduledId: 0n, matchId, deadlineUs,
      scheduledAt: ScheduleAt.time(deadlineUs),
    });
    ctx.db.economySchedule.insert({
      scheduledId: 0n, matchId,
      scheduledAt: ScheduleAt.interval(ECONOMY_RULES.tickMicroseconds),
      lastTickAt: ctx.timestamp, leftoverUs: 0n,
    });
    const bots=Array.from(ctx.db.botController.matchId.filter(matchId));
    if(bots.length){
      ctx.db.botSchedule.insert({
        scheduledId:0n,matchId,
        // Keep Hard's periodic clock. Other difficulties share a single
        // one-shot wake, initially on the same first decision as before.
        scheduledAt:bots.some(bot=>bot.difficulty==="hard")?
          ScheduleAt.interval(BOT_RULES.strategicTickUs):
          ScheduleAt.time(startUs+BOT_RULES.strategicTickUs),
      });
    }
  },
);

/** Movement orders are server-validated against private static and structure
 * occupancy. Issuing one also atomically cancels any harvesting assignment. */
export const issueShipOrder = spacetimedb.reducer(
  { shipId: t.u64(), targetX: t.f64(), targetY: t.f64() },
  (ctx, { shipId, targetX, targetY }) => {
    const current = ctx.db.ship.id.find(shipId);
    if (!current) throw new SenderError("Ship unavailable");
    const seat = Array.from(ctx.db.matchMember.matchId.filter(current.matchId))
      .find(row => row.identity.isEqual(ctx.sender));
    const faction = Array.from(ctx.db.factionState.matchId.filter(current.matchId))
      .find(row => row.slot === current.ownerSlot);
    if (!mayControlFaction(seat?.slot, current.ownerSlot,
      faction?.eliminated ?? true) || faction?.controller !== "human")
      throw new SenderError("Cannot command another player's ship");
    const match = ctx.db.match.id.find(current.matchId);
    if (!match || !matchStillActive(match.phase, match.startedAtUs, ctx.timestamp.microsSinceUnixEpoch)) throw new SenderError("Match is not active");
    const config = ctx.db.worldConfig.matchId.find(current.matchId);
    if (!config) throw new SenderError("Missing match world configuration");
    const terrain = decodeTerrainChunks(
      config.mapCells, Array.from(ctx.db.worldChunk.matchId.filter(current.matchId)),
    );
    const env = {
      mapCells: config.mapCells, terrain,
      vessels: Array.from(ctx.db.ship.matchId.filter(current.matchId)).map(vessel => ({
        id: vessel.id, x: vessel.x, y: vessel.y, radius: vessel.radiusCells,
      })),
      footprints: Array.from(ctx.db.structure.matchId.filter(current.matchId))
        .filter(row => row.channel === "surface")
        .map(row => ({ x: row.gridX, y: row.gridY, width: row.width, height: row.height })),
    };
    const result = dispatchMovement({
      faction: { matchId: current.matchId, slot: faction!.slot,
        controller: "human", eliminated: faction!.eliminated },
      ship: current, destination: { x: targetX, y: targetY },
      environment: env, destinationVisible: true,
    }, {
      cancelHarvest: id => {
        ctx.db.harvestOrder.shipId.delete(id);
        ctx.db.materialHarvestOrder.shipId.delete(id);
      },
      setRoute: order => {
        const existing = ctx.db.shipRoute.shipId.find(shipId);
        if (!order) {
          if (existing) ctx.db.shipRoute.shipId.delete(shipId);
        } else if (existing) {
          ctx.db.shipRoute.shipId.update({
            ...existing, cellPath: [...order.cellPath], cursor: 0,
            revision: order.revision, repathAfterUs: order.repathAfterUs,
          });
        } else {
          ctx.db.shipRoute.insert({
            ...order, cellPath: [...order.cellPath], cursor: 0,
          });
        }
      },
      updateShip: order => {
        ctx.db.ship.id.update({
          ...current, targetX: order.targetX, targetY: order.targetY,
          velocityX: order.stopImmediately ? 0 : current.velocityX,
          velocityY: order.stopImmediately ? 0 : current.velocityY,
          revision: order.revision, updatedAt: ctx.timestamp,
        });
      },
      ensureMotionTick: () => {
        if (!Array.from(ctx.db.motionSchedule.matchId.filter(current.matchId)).length) {
          ctx.db.motionSchedule.insert({
            scheduledId: 0n, matchId: current.matchId,
            scheduledAt: ScheduleAt.interval(SHIP_MOTION_RULES.tickMicroseconds),
            lastTickAt: ctx.timestamp,
          });
        }
      },
    });
    if (!result.ok) throw new SenderError(result.reason);
    // A successful move order replaces any persistent Attack Target order.
    ctx.db.attackOrder.shipId.delete(shipId);
  },
);

/** Private table, public per-identity view. Never publish raw ship rows. */
export const myShips = spacetimedb.view(
  { name: "my_ships", public: true },
  t.array(ship.rowType),
  (ctx) => Array.from(ctx.db.matchMember.identity.filter(ctx.sender)).flatMap(member => {
    const match=ctx.db.match.id.find(member.matchId);
    if(match?.phase!=="lobby"&&match?.phase!=="active")return [];
    // Preserve the indexed ownership lookup, including across historical
    // memberships. Do not scan all ships in a match or the whole database.
    return Array.from(ctx.db.ship.factionKey.filter(member.factionKey))
      .filter(vessel=>vessel.matchId===member.matchId&&vessel.ownerSlot===member.slot);
  }),
);

export const myMemberships = spacetimedb.view(
  { name: "my_memberships", public: true },
  t.array(matchMember.rowType),
  (ctx) => ctx.from.matchMember.where((row) => row.identity.eq(ctx.sender)),
);

/** Only authenticated human seats may subscribe to their own faction ledger. */
export const myFactionStates = spacetimedb.view(
  { name: "my_faction_states", public: true },
  t.array(factionState.rowType),
  (ctx) => ctx.from.matchMember
    .where(member => member.identity.eq(ctx.sender))
    .rightSemijoin(ctx.from.factionState, (member, faction) =>
      member.factionKey.eq(faction.factionKey)),
);

/** Cancel a route without teleportation; callers may only stop their own units. */
export const stopShip = spacetimedb.reducer(
  { shipId: t.u64() },
  (ctx, { shipId }) => {
    const current = ctx.db.ship.id.find(shipId);
    if (!current) throw new SenderError("Ship unavailable");
    const seat = Array.from(ctx.db.matchMember.matchId.filter(current.matchId))
      .find(row => row.identity.isEqual(ctx.sender));
    const faction = Array.from(ctx.db.factionState.matchId.filter(current.matchId))
      .find(row => row.slot === current.ownerSlot);
    if (!mayControlFaction(seat?.slot, current.ownerSlot,
      faction?.eliminated ?? true) || faction?.controller !== "human")
      throw new SenderError("Cannot command another player's ship");
    const lobby = ctx.db.match.id.find(current.matchId);
    if (!lobby || !matchStillActive(lobby.phase, lobby.startedAtUs, ctx.timestamp.microsSinceUnixEpoch)) throw new SenderError("Match is not active");
    ctx.db.shipRoute.shipId.delete(shipId);
    ctx.db.harvestOrder.shipId.delete(shipId);
    ctx.db.materialHarvestOrder.shipId.delete(shipId);
    // Stop also cancels an active Attack Target order.
    ctx.db.attackOrder.shipId.delete(shipId);
    ctx.db.ship.id.update({
      ...current,
      velocityX: 0, velocityY: 0,
      targetX: current.x, targetY: current.y,
      revision: current.revision + 1n,
      updatedAt: ctx.timestamp,
    });
  },
);

/**
 * The *real* scheduled SpacetimeDB reducer, owned by the database scheduler.
 * Delayed ticks use measured elapsed time (bounded to 250ms), not idealized
 * 100ms steps. Idle matches have no schedule row; a finished route removes it.
 *
 * The ship table is PRIVATE. A later view will disclose only visible enemies.
 */
export const advanceMatchSimulation = spacetimedb.reducer(
  { onSchedule: motionSchedule },
  { arg: motionSchedule.rowType },
  (ctx, { arg }) => {
    // Scheduled reducers can otherwise be called by network clients. Never
    // let an untrusted caller impersonate the authoritative simulation.
    if (!ctx.senderAuth.isInternal) throw new Error("Scheduled simulation is internal-only");
    const timer = ctx.db.motionSchedule.scheduledId.find(arg.scheduledId);
    if (!timer) return;
    const active = ctx.db.match.id.find(timer.matchId);
    if (!active || !matchStillActive(active.phase, active.startedAtUs, ctx.timestamp.microsSinceUnixEpoch)) {
      ctx.db.motionSchedule.scheduledId.delete(timer.scheduledId);
      return;
    }
    const seconds = boundedDeltaSeconds(
      timer.lastTickAt.microsSinceUnixEpoch,
      ctx.timestamp.microsSinceUnixEpoch,
    );
    if (seconds === 0) return;
    const world = ctx.db.worldConfig.matchId.find(timer.matchId);
    if (!world) throw new Error("World configuration missing for active match");

    const terrain = decodeTerrainChunks(
      world.mapCells,
      Array.from(ctx.db.worldChunk.matchId.filter(timer.matchId)),
    );
    // Deterministic ship-id ordering and updated positions prevent different
    // transaction iteration orders from deciding who may cross first.
    const matchShips = Array.from(ctx.db.ship.matchId.filter(timer.matchId));
    matchShips.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const bodies = matchShips.map(v => ({ id: v.id, x: v.x, y: v.y, radius: v.radiusCells }));
    const matchStructures=Array.from(ctx.db.structure.matchId.filter(timer.matchId));
    const footprints = matchStructures
      .filter(row => row.channel === "surface")
      .map(row => ({ x: row.gridX, y: row.gridY, width: row.width, height: row.height }));
    const env = { mapCells: world.mapCells, terrain, vessels: bodies, footprints };
    let threatForSlot:((slot:number)=>CellPenalty|undefined)|undefined;
    let routesRemaining = 0;
    for (let bodyIndex=0;bodyIndex<matchShips.length;bodyIndex++) {
      const vessel=matchShips[bodyIndex]!;
      const route = ctx.db.shipRoute.shipId.find(vessel.id);
      if (!route) continue;
      // Stale orders must never outlive their ship's current command revision.
      if (route.revision !== vessel.revision || route.matchId !== timer.matchId) {
        ctx.db.shipRoute.shipId.delete(vessel.id);
        continue;
      }
      const stepped = advanceShipOnRoute(
        {
          x: vessel.x, y: vessel.y,
          velocityX: vessel.velocityX, velocityY: vessel.velocityY,
          hullAngleDeg: vessel.hullAngleDeg,
        },
        route.cellPath, route.cursor, world.mapCells, seconds,
        shipSpeedMultiplier(ctx.db.shipRefit.shipId.find(vessel.id) ?? NO_SHIP_REFITS),
      );

      // Validate EACH actual travelled leg. A single start/end chord is not
      // equivalent when a tick passes a waypoint and turns; it can wrongly
      // cross blocked corners or miss real intermediate collisions.
      // One validated sweep for this vessel's exact legs and any re-path;
      // discard before moving the next body in the authoritative array.
      const sweep=stepped.traversedSegments.length?
        prepareVesselSweep(env,vessel.radiusCells,vessel.id):undefined;
      const clear=stepped.traversedSegments.every(segment=>sweep!(segment.from,segment.to));
      if (!clear) {
        routesRemaining++;
        const nowUs = ctx.timestamp.microsSinceUnixEpoch;
        if (nowUs >= route.repathAfterUs) {
          // Congested routes retry no more than once/second per ship. If a
          // future structure blocks the old path, seek a new legal route.
          if(!threatForSlot){
            const hardSlots=new Set(Array.from(ctx.db.botController.matchId.filter(timer.matchId))
              .filter(row=>row.difficulty==='hard').map(row=>row.slot));
            threatForSlot=createThreatRouting(terrain,world.mapCells,matchStructures,hardSlots);
          }
          const reroute = findTerrainPath(
            terrain, world.mapCells,
            { x: vessel.x, y: vessel.y },
            { x: vessel.targetX, y: vessel.targetY },
            {
              cellPenalty:threatForSlot(vessel.ownerSlot),
              blocked: (x,y)=>{
                const point={x:x+.5,y:y+.5};
                return !sweep!(point,point);
              },
            },
          );
          const reroutedCells = reroute?.waypoints.slice(1).map(
            point => Math.floor(point.y) * world.mapCells + Math.floor(point.x),
          );
          ctx.db.shipRoute.shipId.update({
            ...route,
            cellPath: reroutedCells && reroutedCells.length > 0 ? reroutedCells : route.cellPath,
            cursor: reroutedCells && reroutedCells.length > 0 ? 0 : route.cursor,
            repathAfterUs: nowUs + 1_000_000n,
          });
        }
        if (vessel.velocityX !== 0 || vessel.velocityY !== 0) {
          ctx.db.ship.id.update({
            ...vessel, velocityX: 0, velocityY: 0, updatedAt: ctx.timestamp,
          });
        }
        continue;
      }
      if (stepped.arrived) {
        ctx.db.shipRoute.shipId.delete(vessel.id);
      } else {
        routesRemaining++;
        if (stepped.cursor !== route.cursor) {
          ctx.db.shipRoute.shipId.update({ ...route, cursor: stepped.cursor });
        }
      }
      if (stepped.changed) {
        ctx.db.ship.id.update({
          ...vessel,
          ...stepped.ship,
          updatedAt: ctx.timestamp,
        });
        // matchShips and bodies share the same stable order. Later ships
        // see the actual newly committed position, not last tick's position.
        bodies[bodyIndex]={...bodies[bodyIndex]!,x:stepped.ship.x,y:stepped.ship.y};
      }
    }
    // Running one periodic reducer per *moving match* is much cheaper than
    // one schedule row per ship or an always-on tick for every empty lobby.
    if (routesRemaining === 0) {
      ctx.db.motionSchedule.scheduledId.delete(timer.scheduledId);
    } else {
      ctx.db.motionSchedule.scheduledId.update({
        ...timer, lastTickAt: ctx.timestamp,
      });
    }
  },
);

/** The caller's active match seat is the only source of construction ownership. */
export const placeStructure = spacetimedb.reducer(
  { matchId: t.u64(), kind: t.string(), gridX: t.u32(), gridY: t.u32() },
  (ctx, { matchId, kind, gridX, gridY }) => {
    const matchRow = ctx.db.match.id.find(matchId);
    if (!matchRow || !matchStillActive(matchRow.phase, matchRow.startedAtUs, ctx.timestamp.microsSinceUnixEpoch)) throw new SenderError("Match is not active");
    const member = Array.from(ctx.db.matchMember.matchId.filter(matchId))
      .find(row => row.identity.isEqual(ctx.sender));
    const faction = member ? Array.from(ctx.db.factionState.matchId.filter(matchId))
      .find(row => row.slot === member.slot && row.controller === "human") : undefined;
    if (!faction || faction.eliminated) throw new SenderError("Cannot construct in another player's match");
    const definition = structureDefinition(kind);
    if (!definition || kind === "command_core")
      throw new SenderError("Unknown or protected structure kind");
    const world = ctx.db.worldConfig.matchId.find(matchId);
    if (!world) throw new SenderError("Missing authoritative world");
    const terrain = decodeTerrainChunks(
      world.mapCells, Array.from(ctx.db.worldChunk.matchId.filter(matchId)),
    );
    const result = dispatchConstruction({
      faction: { matchId, slot: faction.slot, controller: "human",
        eliminated: faction.eliminated },
      request: {
        kind: kind as StructureKind, ownerSlot: faction.slot, gridX, gridY,
        salvage: faction.salvage, mapCells: world.mapCells, terrain,
        structures: Array.from(ctx.db.structure.matchId.filter(matchId))
          .map(row => ({ ...row, kind: row.kind as StructureKind })),
        deposits: [
          ...Array.from(ctx.db.salvageNode.matchId.filter(matchId))
            .map(row => ({ x: row.gridX, y: row.gridY })),
          ...Array.from(ctx.db.materialNode.matchId.filter(matchId))
            .map(row => ({ x: row.gridX, y: row.gridY })),
        ],
        hulls: Array.from(ctx.db.ship.matchId.filter(matchId))
          .map(row => ({ x: row.x, y: row.y, radius: row.radiusCells })),
      },
      nowUs: ctx.timestamp.microsSinceUnixEpoch, locationAllowed: true,
    }, {
      setBalance: salvage => {
        ctx.db.factionState.id.update({ ...faction, salvage });
      },
      insertStructure: row => ctx.db.structure.insert({
        id: 0n, ...row, lastFiredAtUs: -1n, turretAngleDeg: 0,
        level: 1, upgradeRemainingUs: 0n, upgradeStartedAtUs: 0n, complete: false,
      }).id,
      scheduleCompletion: (structureId, dueAtUs) => {
        ctx.db.constructionSchedule.insert({
          scheduledId: 0n, structureId,
          scheduledAt: ScheduleAt.time(dueAtUs),
        });
      },
    });
    if (!result.ok) throw new SenderError(result.reason);
  },
);

/**
 * Atomic box construction for the Gemini drag-to-build workflow.
 * The ENTIRE rectangle is validated before the first debit/insert. Normal
 * construction validators and schedules still apply to every individual
 * structure, with temporary connected virtual platform footprints enabling
 * construction beyond one cell from the originally completed base.
 *
 * Throwing SenderError aborts the whole SpacetimeDB transaction; there is
 * never a partially paid / partially built rectangle.
 */
export const placeStructuresBox = spacetimedb.reducer(
  {
    matchId: t.u64(), kind: t.string(),
    startX: t.u32(), startY: t.u32(), endX: t.u32(), endY: t.u32(),
  },
  (ctx, { matchId, kind, startX, startY, endX, endY }) => {
    const match = ctx.db.match.id.find(matchId);
    if (!match || !matchStillActive(match.phase, match.startedAtUs,
      ctx.timestamp.microsSinceUnixEpoch))
      throw new SenderError("Match is not active");
    const member = Array.from(ctx.db.matchMember.matchId.filter(matchId))
      .find(row => row.identity.isEqual(ctx.sender));
    const faction = member ? Array.from(ctx.db.factionState.matchId.filter(matchId))
      .find(row => row.slot === member.slot && row.controller === "human") : undefined;
    if (!faction || faction.eliminated)
      throw new SenderError("Cannot construct in another player's match");
    const definition = structureDefinition(kind);
    if (!definition || kind === "command_core")
      throw new SenderError("Unknown or protected structure kind");
    const world = ctx.db.worldConfig.matchId.find(matchId);
    if (!world) throw new SenderError("Missing authoritative world");
    const terrain = decodeTerrainChunks(
      world.mapCells, Array.from(ctx.db.worldChunk.matchId.filter(matchId)),
    );
    const originalStructures = Array.from(ctx.db.structure.matchId.filter(matchId))
      .map(row => ({ ...row, kind: row.kind as StructureKind }));
    const base = {
      kind: kind as StructureKind,
      ownerSlot: faction.slot,
      gridX: startX, gridY: startY,
      salvage: faction.salvage,
      mapCells: world.mapCells,
      terrain, structures: originalStructures,
      deposits: [
        ...Array.from(ctx.db.salvageNode.matchId.filter(matchId))
          .map(row => ({ x: row.gridX, y: row.gridY })),
        ...Array.from(ctx.db.materialNode.matchId.filter(matchId))
          .map(row => ({ x: row.gridX, y: row.gridY })),
      ],
      hulls: Array.from(ctx.db.ship.matchId.filter(matchId))
        .map(row => ({ x: row.x, y: row.y, radius: row.radiusCells })),
    };
    const plan = planBoxConstruction(base, endX, endY);
    if (plan.reason) throw new SenderError(plan.reason);

    // Reuse dispatchConstruction (debit, validation, timers) for each member
    // of the plan; prior batch-only footprints are virtually connected but
    // actual DB platforms remain incomplete until their completion events.
    const virtual: StructureShape[] = [];
    let remainingSalvage = faction.salvage;
    for (const [index, cell] of plan.cells.entries()) {
      const result = dispatchConstruction({
        faction: {
          matchId, slot: faction.slot, controller: "human",
          eliminated: faction.eliminated,
        },
        request: {
          ...base, gridX: cell.gridX, gridY: cell.gridY,
          salvage: remainingSalvage,
          structures: [...originalStructures, ...virtual],
        },
        nowUs: ctx.timestamp.microsSinceUnixEpoch,
        locationAllowed: true,
      }, {
        // Intermediate debits stay in the local validated wallet. The
        // transaction commits one final balance, never a partial rectangle.
        setBalance: salvage => { remainingSalvage=salvage; },
        insertStructure: row => ctx.db.structure.insert({
          id: 0n, ...row, lastFiredAtUs: -1n, turretAngleDeg: 0,
          level: 1, upgradeRemainingUs: 0n, upgradeStartedAtUs: 0n,
          complete: false,
        }).id,
        scheduleCompletion: (structureId, dueAtUs) => {
          ctx.db.constructionSchedule.insert({
            scheduledId: 0n, structureId,
            scheduledAt: ScheduleAt.time(dueAtUs),
          });
        },
      });
      if (!result.ok) throw new SenderError(result.reason);
      virtual.push({
        id: -BigInt(index + 1), kind: kind as StructureKind,
        ownerSlot: faction.slot,
        gridX: cell.gridX, gridY: cell.gridY,
        width: definition.width, height: definition.height,
        complete: true,
      });
    }
    if(remainingSalvage!==faction.salvage)
      ctx.db.factionState.id.update({...faction,salvage:remainingSalvage});
  },
);

/** Owner demolition applies refunds and recomputes live support in one transaction. */
export const demolishStructure = spacetimedb.reducer(
  { structureId: t.u64() },
  (ctx, { structureId }) => {
    const target = ctx.db.structure.id.find(structureId);
    if (!target) throw new SenderError("Structure unavailable");
    if (target.kind === "command_core") throw new SenderError("Command Core cannot be demolished");
    const matchRow = ctx.db.match.id.find(target.matchId);
    if (!matchRow || !matchStillActive(matchRow.phase, matchRow.startedAtUs, ctx.timestamp.microsSinceUnixEpoch)) throw new SenderError("Match is not active");
    const member = Array.from(ctx.db.matchMember.matchId.filter(target.matchId))
      .find(row => row.identity.isEqual(ctx.sender));
    const faction = member ? Array.from(ctx.db.factionState.matchId.filter(target.matchId))
      .find(row => row.slot === member.slot && row.controller === "human") : undefined;
    if (!member || !faction || faction.eliminated || faction.slot !== target.ownerSlot)
      throw new SenderError("Cannot demolish another faction's structure");
    const definition = structureDefinition(target.kind);
    if (!definition) throw new SenderError("Unknown stored structure kind");
    const world = ctx.db.worldConfig.matchId.find(target.matchId);
    if (!world) throw new SenderError("Missing authoritative world");
    const refund = Math.floor(definition.cost * (target.complete ? 0.5 : 0.75));
    let newSalvage = creditSalvage(faction.salvage, refund);
    // An uncompleted tier upgrade is refunded if the Workshop is demolished.
    // The pending paid work is deleted with the same structure transaction.
    if (target.kind === "workshop" && target.upgradeRemainingUs > 0n) {
      const pending = nextWorkshopUpgrade(target.level);
      if (pending) newSalvage = creditSalvage(newSalvage, pending.cost);
    }
    const removedYards = new Set<bigint>();
    if (target.kind === "shipyard") removedYards.add(target.id);
    if (newSalvage > 0xffffffff) throw new SenderError("Salvage overflow");
    ctx.db.structure.id.delete(target.id);
    for (const pending of ctx.db.constructionSchedule.structureId.filter(target.id)) {
      ctx.db.constructionSchedule.scheduledId.delete(pending.scheduledId);
    }
    // Any mounted building losing even one supporting cell collapses without a
    // second refund. Other structures may disconnect but remain as offline decks.
    let remaining = Array.from(ctx.db.structure.matchId.filter(target.matchId));
    const shapes = remaining.map(row => ({ ...row, kind: row.kind as StructureKind }));
    for (const row of remaining) {
      if (row.channel !== "superstructure") continue;
      const support = structureOnline({ ...row, kind: row.kind as StructureKind }, shapes, world.mapCells);
      const stillSupported = (() => {
        for (let dy = 0; dy < row.height; dy++) for (let dx = 0; dx < row.width; dx++) {
          const x = row.gridX + dx, y = row.gridY + dy;
          if (!remaining.some(s => s.channel === "surface" && s.ownerSlot === row.ownerSlot &&
            s.kind === "platform" && s.complete &&
            x >= s.gridX && x < s.gridX + s.width &&
            y >= s.gridY && y < s.gridY + s.height)) return false;
        }
        return true;
      })();
      if (!stillSupported) {
        if (row.kind === "shipyard") removedYards.add(row.id);
        if (row.kind === "workshop" && row.upgradeRemainingUs > 0n) {
          const pending = nextWorkshopUpgrade(row.level);
          if (pending) newSalvage = creditSalvage(newSalvage, pending.cost);
        }
        ctx.db.structure.id.delete(row.id);
        for (const pending of ctx.db.constructionSchedule.structureId.filter(row.id)) {
          ctx.db.constructionSchedule.scheduledId.delete(pending.scheduledId);
        }
      } else if (row.connected !== support) {
        ctx.db.structure.id.update({ ...row, connected: support });
      }
    }
    remaining = Array.from(ctx.db.structure.matchId.filter(target.matchId));
    const currentShapes = remaining.map(row => ({ ...row, kind: row.kind as StructureKind }));
    const online=prepareStructureOnline(currentShapes,world.mapCells);
    for (const row of remaining) {
      const connected = online({ ...row, kind: row.kind as StructureKind });
      if (row.connected !== connected) ctx.db.structure.id.update({ ...row, connected });
    }
    // Cancel all paid but not yet launched ships when their shipyard is
    // demolished or collapses. Refund once in this same authoritative transaction.
    for (const order of ctx.db.productionOrder.matchId.filter(target.matchId)) {
      if (!removedYards.has(order.yardId)) continue;
      const definition = shipDefinition(order.shipKind);
      if (!definition || order.ownerSlot !== member.slot) {
        throw new Error("Invalid shipyard queue ownership");
      }
      newSalvage = creditSalvage(newSalvage, definition.cost);
      ctx.db.productionOrder.id.delete(order.id);
    }
    ctx.db.factionState.id.update({ ...faction, salvage: newSalvage });
  },
);

/** One-shot completion executes as a trusted internal scheduled transaction. */
export const completeConstruction = spacetimedb.reducer(
  { onSchedule: constructionSchedule },
  { arg: constructionSchedule.rowType },
  (ctx, { arg }) => {
    if (!ctx.senderAuth.isInternal) throw new Error("Construction scheduler is internal-only");
    const pending = ctx.db.constructionSchedule.scheduledId.find(arg.scheduledId);
    if (!pending) return;
    const target = ctx.db.structure.id.find(pending.structureId);
    if (!target) return; // Demolition could have removed the supporting building.
    const phase = ctx.db.match.id.find(target.matchId);
    if (!phase || !matchStillActive(phase.phase, phase.startedAtUs, ctx.timestamp.microsSinceUnixEpoch)) return;
    if (target.complete) return;
    if (ctx.timestamp.microsSinceUnixEpoch < target.completeAtUs) {
      throw new Error("Construction completion executed before authoritative deadline");
    }
    const world = ctx.db.worldConfig.matchId.find(target.matchId);
    if (!world) throw new Error("Missing authoritative world");
    const rows=Array.from(ctx.db.structure.matchId.filter(target.matchId));
    // Project the completion before evaluating connectivity. Persist final
    // completion+connection in one write to the target (previously up to two).
    const shapes=rows.map(row=>({...row,kind:row.kind as StructureKind,
      complete:row.id===target.id||row.complete}));
    const online=prepareStructureOnline(shapes,world.mapCells);
    for(let index=0;index<rows.length;index++){
      const row=rows[index]!,shape=shapes[index]!;
      const connected=online(shape);
      if(row.complete!==shape.complete||row.connected!==connected)
        ctx.db.structure.id.update({...row,complete:shape.complete,connected});
    }
    // A completed Cannon must defend even without a nearby human-issued
    // attack. Keep one 10Hz combat scheduler for all cannons in the match;
    // it sleeps again once no live cannon/attack/projectile remains.
    if (target.kind === "cannon" &&
        !Array.from(ctx.db.combatSchedule.matchId.filter(target.matchId)).length) {
      ctx.db.combatSchedule.insert({
        scheduledId: 0n, matchId: target.matchId,
        scheduledAt: ScheduleAt.interval(COMBAT_RULES.tickMicroseconds),
        lastTickAt: ctx.timestamp,
      });
    }
  },
);


/** Reducers are exported by the module entrypoint for generated bindings and tests. */
export {
  orderHarvest, orderMaterialHarvest, enqueueShip, cancelShipProduction, advanceEconomy,
} from "./economy-reducers.ts";

export {
  repairStructure, repairShip, upgradeWorkshop,
} from "./workshop-reducers.ts";

export { aimWeapon, fireWeapon, issueAttackOrder, advanceCombat } from "./combat-reducers.ts";
export { myAttackOrders, myBattleProjectiles, myBattleImpacts } from "./combat-views.ts";

export { finishMatchAtDeadline } from "./match-reducers.ts";
export { myCompletedStandings } from "./match-result-views.ts";
export { publicLobbies, myMatches } from "./match-discovery-views.ts";
export { cancelLobby, expireLobby } from "./lobby-lifecycle.ts";
export { compactMatchRuntime } from "./retention-scheduler.ts";
export { refitShip } from "./ship-refit-reducers.ts";
export { myShipRefits } from "./ship-refit-views.ts";
export { myProductionJobs } from "./production-views.ts";

export { addBot, removeBot } from "./bot-reducers.ts";

export { advanceBots } from "./bot-simulation.ts";

export { myVisibleEnemies, myStructures } from "./visibility-views.ts";
export { myGeminiWorldChunks, myGeminiSalvage, myGeminiShips, myGeminiStructures } from "./gemini-world-views.ts";
