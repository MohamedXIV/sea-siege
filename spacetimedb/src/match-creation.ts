import { SenderError, type ReducerCtx } from "spacetimedb/server";
import type spacetimedb from "./schema.ts";
import { MATCH_CAPACITY, validMatchCapacity } from "./sim/capacity-policy.ts";
import { renewLobbyExpiry } from "./lobby-lifecycle.ts";
import { generateDeterministicWorld } from "./sim/worldgen.ts";
import { generateMaterialNodes } from "./sim/material-world.ts";
import { factionKey } from "./sim/faction-ownership.ts";
import { ADVANCED_RESOURCE_KINDS, materialBalanceKey } from "./sim/materials.ts";
import { ECONOMY_RULES } from "./sim/economy.ts";
import { CONSTRUCTION_RULES, initialStructures } from "./sim/construction.ts";

/** Shared authoritative creation path, NOT registered as a reducer.
 * Tests exercise full engine capacity without a network bypass. */
export function createEngineMatch(ctx: ReducerCtx<typeof spacetimedb.schemaType>, maxSlots: number): void {
  if (!validMatchCapacity(maxSlots, MATCH_CAPACITY.engineMaxSlots)) throw new SenderError("Invalid engine capacity");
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
}
