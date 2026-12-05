import type { Identity } from "spacetimedb";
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

type Ctx = ReducerCtx<typeof spacetimedb.schemaType>;

/** Shared authoritative human-seat initialization used by createEngineMatch,
 * joinMatch, and atomic matchmaking allocation so lobby/world state never drifts. */
export function seatHumanPlayer(
  ctx: Ctx,
  matchId: bigint,
  identity: Identity,
  slot: number,
): void {
  const fKey = factionKey(matchId, slot);
  ctx.db.matchMember.insert({
    id: 0n, matchId, identity, slot, factionKey: fKey,
  });
  ctx.db.factionState.insert({
    id: 0n, matchId, slot, factionKey: fKey, controller: "human",
    salvage: CONSTRUCTION_RULES.startingSalvage,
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
      id: 0n, matchId, ownerSlot: base.ownerSlot,
      kind: base.kind, channel: definition.channel, gridX: base.gridX, gridY: base.gridY,
      width: base.width, height: base.height, hp: definition.hp,
      lastFiredAtUs: -1n, turretAngleDeg: 0,
      level: 1, upgradeRemainingUs: 0n, upgradeStartedAtUs: 0n,
      complete: true, connected: true,
      completeAtUs: ctx.timestamp.microsSinceUnixEpoch,
    });
  }
  // The launch vessel must NOT spawn inside its solid 3×3 Command Core.
  const initialX = spawn.gridX - 1.5;
  const initialY = spawn.gridY + 1.5;
  ctx.db.ship.insert({
    id: 0n,
    matchId,
    ownerSlot: slot, factionKey: fKey,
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

/** Shared authoritative creation path, NOT registered as a reducer.
 * Tests exercise full engine capacity without a network bypass. */
export function createEngineMatch(
  ctx: Ctx,
  maxSlots: number,
  hostIdentity: Identity = ctx.sender,
  origin: "manual" | "casual_matchmaking" | "ranked_matchmaking" = "manual",
): bigint {
  if (origin === "ranked_matchmaking" && (!ctx.senderAuth.isInternal || !validMatchCapacity(maxSlots)))
    throw new SenderError("Ranked creation is internal-only and launch-capped");
  if (!validMatchCapacity(maxSlots, MATCH_CAPACITY.engineMaxSlots)) throw new SenderError("Invalid engine capacity");
  // Choose the seed on the authoritative server, not from a player-supplied value.
  // SpacetimeDB context RNG is deterministic for reducer execution, but is not
  // intended to be cryptographically unpredictable (fine for casual RTS maps).
  const seed = ctx.random.integerInRange(0, 0xffffffff);
  const world = generateDeterministicWorld(seed, maxSlots);
  const created = ctx.db.match.insert({
    id: 0n,
    host: hostIdentity,
    phase: "lobby",
    winnerSlot: -1, victoryReason: "", winningScore5: 0n,
    startedAtUs: 0n, endedAtUs: 0n,
    maxSlots,
    createdAt: ctx.timestamp,
  });
  ctx.db.matchOrigin.insert({matchId: created.id, source: origin});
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
  seatHumanPlayer(ctx, created.id, hostIdentity, 0);
  return created.id;
}
