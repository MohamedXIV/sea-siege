import { expect, it } from "vitest";
import { ConnectionId, TimeDuration } from "spacetimedb";
import { createModuleTestHarness, TestAuth } from "spacetimedb/server/test-utils";
import spacetimedb, * as moduleExports from "./index";
import { generateDeterministicWorld } from "./sim/worldgen.ts";
import { LOBBY_RULES } from "./sim/lobby-policy.ts";
import { createEngineMatch } from "./match-creation.ts";
import { MATCH_CAPACITY } from "./sim/capacity-policy.ts";

const auth = (subject: string, connectionId: bigint) =>
  TestAuth.fromJwtPayload(
    JSON.stringify({ iss: "https://test.sea-siege.invalid", sub: subject }),
    new ConnectionId(connectionId)
  );

it("enforces launch capacity at the public reducer and rolls back invalid creation", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n);
  for (const maxSlots of [1, 5, 6, 8, 9])
    expect(() => test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots })))
      .toThrow("2–4");
  expect(test.db.match.count()).toBe(0n);

  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  expect(test.db.match.count()).toBe(1n);
  expect(test.db.ship.count()).toBe(1n);
  expect(test.db.worldChunk.count()).toBe(16n); // 56 cells => 4x4 chunks
  expect(test.db.worldSpawn.count()).toBe(2n);
  expect(test.db.salvageNode.count()).toBe(8n);
  const match = [...test.db.match.iter()][0]!;
  expect(Object.prototype.hasOwnProperty.call(match, "seed")).toBe(false);
  expect(test.db.worldConfig.matchId.find(match.id)?.mapCells).toBe(56);
});

it("prevents guest start and unauthorized ship orders", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n);
  const bob = auth("bob", 2n);

  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  const ownShip = [...test.db.ship.iter()][0]!;

  expect(() => test.withReducerTx(bob, ctx => moduleExports.startMatch(ctx, { matchId })))
    .toThrow("Only the host");
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  expect(() => test.withReducerTx(bob, ctx => moduleExports.issueShipOrder(ctx, { shipId: ownShip.id, targetX: 32, targetY: 30 })))
    .toThrow("Cannot command another");
  expect(() => test.withReducerTx(alice, ctx => moduleExports.issueShipOrder(ctx, { shipId: ownShip.id, targetX: -5, targetY: 30 })))
    .toThrow("out of bounds");

  // Other players now count as navigational hull blockers: pick a clear cell
  // next to the host's protected 3x3 spawn instead of targeting the guest hull.
  test.withReducerTx(alice, ctx => moduleExports.issueShipOrder(ctx, {
    shipId: ownShip.id, targetX: ownShip.x + 1, targetY: ownShip.y,
  }));
  expect(test.db.ship.id.find(ownShip.id)?.targetX).toBe(ownShip.x + 1);
  expect(test.db.shipRoute.shipId.find(ownShip.id)?.cellPath.length).toBeGreaterThan(0);
});

it("identity-filtered views do not reveal another faction's ships or slots", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n);
  const bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));

  const aliceShips = moduleExports.myShips(test.viewContext(alice));
  const bobShips = moduleExports.myShips(test.viewContext(bob));
  expect(aliceShips).toHaveLength(1);
  expect(bobShips).toHaveLength(1);
  expect(aliceShips[0]?.id).not.toBe(bobShips[0]?.id);
  expect(test.runQuery(moduleExports.myMemberships(test.viewContext(alice)))).toHaveLength(1);
});

it("persists consistent seeded terrain and assigns guest to another valid spawn", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n);
  const bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => createEngineMatch(ctx, 6));
  const matchId = [...test.db.match.iter()][0]!.id;
  const config = test.db.worldConfig.matchId.find(matchId)!;
  expect(config.seed).toBeGreaterThanOrEqual(0);
  expect(config.seed).toBeLessThanOrEqual(0xffffffff);
  expect(config.mapCells).toBe(72);
  const expectedWorld = generateDeterministicWorld(config.seed, 6);
  const firstChunk = [...test.db.worldChunk.iter()].find(row => row.chunkX === 0 && row.chunkY === 0)!;
  expect([...firstChunk.terrain]).toEqual(expectedWorld.chunks[0]!.terrain);
  expect(test.db.worldChunk.count()).toBe(25n);
  expect(test.db.worldSpawn.count()).toBe(6n);
  expect(test.db.salvageNode.count()).toBe(18n);
  const first = [...test.db.ship.iter()][0]!;
  const spawn0 = [...test.db.worldSpawn.iter()].find(row => row.slot === 0)!;
  expect(first.x).toBe(spawn0.gridX - 1.5); // scout launches outside the core
  expect(first.y).toBe(spawn0.gridY + 1.5);
  expect([...test.db.structure.matchId.filter(matchId)].filter(row => row.ownerSlot === 0)).toHaveLength(7);
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  const ships = [...test.db.ship.iter()];
  expect(ships).toHaveLength(2);
  const guestSpawn = [...test.db.worldSpawn.iter()].find(row => row.slot === 1)!;
  expect(ships[1]!.x).toBe(guestSpawn.gridX - 1.5);
  expect(ships[1]!.y).toBe(guestSpawn.gridY + 1.5);
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  expect(test.db.ship.count()).toBe(2n);
  expect(test.db.matchMember.count()).toBe(2n);
});

it("rejects destinations outside each match's actual map size", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n);
  const bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const ownShip = [...test.db.ship.iter()][0]!;
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.issueShipOrder(ctx, { shipId: ownShip.id, targetX: 64, targetY: 20 })
  )).toThrow("Destination out of bounds");
});

it("rejects impassable terrain and keeps an existing ship route unchanged", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n);
  const bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const own = [...test.db.ship.iter()][0]!;
  test.withReducerTx(alice, ctx => moduleExports.issueShipOrder(ctx, {
    shipId: own.id, targetX: own.x + 1, targetY: own.y,
  }));
  const routeBefore = test.db.shipRoute.shipId.find(own.id)!;
  const seed = test.db.worldConfig.matchId.find(matchId)!.seed;
  const world = generateDeterministicWorld(seed, 2);
  const blocked = world.cells.findIndex(value => value >= 2);
  expect(blocked).toBeGreaterThanOrEqual(0);
  const blockedX = blocked % world.mapCells + 0.5;
  const blockedY = Math.floor(blocked / world.mapCells) + 0.5;
  expect(() => test.withReducerTx(alice, ctx => moduleExports.issueShipOrder(ctx, {
    shipId: own.id, targetX: blockedX, targetY: blockedY,
  }))).toThrow("Destination unreachable");
  expect(test.db.shipRoute.shipId.find(own.id)).toEqual(routeBefore);
});

it("scheduled ship movement advances only under internal authority and expires when idle", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n);
  const bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const vessel = [...test.db.ship.iter()].find(row => row.ownerSlot === 0)!;

  // A spawn's 3x3 area is clear by construction, so the adjacent cell is legal.
  const targetX = vessel.x + 1;
  const targetY = vessel.y;
  test.withReducerTx(alice, ctx =>
    moduleExports.issueShipOrder(ctx, { shipId: vessel.id, targetX, targetY })
  );
  expect(test.db.motionSchedule.count()).toBe(1n);
  // Reissuing an order in the same match must not create a second timer.
  test.withReducerTx(alice, ctx =>
    moduleExports.issueShipOrder(ctx, { shipId: vessel.id, targetX, targetY })
  );
  expect(test.db.motionSchedule.count()).toBe(1n);
  const timer = [...test.db.motionSchedule.iter()][0]!;
  expect(() => test.withReducerTx(bob, ctx =>
    moduleExports.advanceMatchSimulation(ctx, { arg: timer })
  )).toThrow("internal-only");
  expect(test.db.ship.id.find(vessel.id)?.x).toBe(vessel.x);

  test.clock.advance(TimeDuration.fromMillis(100));
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.advanceMatchSimulation(ctx, { arg: timer })
  );
  const moved = test.db.ship.id.find(vessel.id)!;
  expect(moved.x).toBeGreaterThan(vessel.x);
  expect(moved.x).toBeLessThanOrEqual(vessel.x + 0.2 + 1e-8);
  expect(moved.updatedAt.microsSinceUnixEpoch)
    .toBeGreaterThan(vessel.updatedAt.microsSinceUnixEpoch);

  for (let i = 0; i < 30 && test.db.motionSchedule.count() > 0n; i++) {
    test.clock.advance(TimeDuration.fromMillis(100));
    const nextTimer = [...test.db.motionSchedule.iter()][0]!;
    test.withReducerTx(TestAuth.internal(), ctx =>
      moduleExports.advanceMatchSimulation(ctx, { arg: nextTimer })
    );
  }
  const arrived = test.db.ship.id.find(vessel.id)!;
  expect(arrived.x).toBe(targetX);
  expect(arrived.y).toBe(targetY);
  expect(arrived.velocityX).toBe(0);
  expect(test.db.shipRoute.count()).toBe(0n);
  expect(test.db.motionSchedule.count()).toBe(0n);
});

it("stop orders are authorized, halt movement, and let the lazy timer expire", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n);
  const bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const vessel = [...test.db.ship.iter()][0]!;
  test.withReducerTx(alice, ctx =>
    moduleExports.issueShipOrder(ctx, {
      shipId: vessel.id, targetX: vessel.x + 1, targetY: vessel.y,
    })
  );
  expect(() => test.withReducerTx(bob, ctx =>
    moduleExports.stopShip(ctx, { shipId: vessel.id })
  )).toThrow("Cannot command another");
  test.withReducerTx(alice, ctx =>
    moduleExports.stopShip(ctx, { shipId: vessel.id })
  );
  expect(test.db.shipRoute.count()).toBe(0n);
  const stopped = test.db.ship.id.find(vessel.id)!;
  expect(stopped.targetX).toBe(stopped.x);
  expect(stopped.velocityX).toBe(0);
  test.clock.advance(TimeDuration.fromMillis(100));
  const timer = [...test.db.motionSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.advanceMatchSimulation(ctx, { arg: timer })
  );
  expect(test.db.motionSchedule.count()).toBe(0n);
  expect(test.db.ship.id.find(vessel.id)?.x).toBe(stopped.x);
});

it("never accepts a destination occupied by another ship", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n);
  const bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const vessels = [...test.db.ship.iter()];
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.issueShipOrder(ctx, {
      shipId: vessels[0]!.id, targetX: vessels[1]!.x, targetY: vessels[1]!.y,
    })
  )).toThrow("Destination unreachable");
  expect(test.db.shipRoute.shipId.find(vessels[0]!.id)).toBeFalsy();
});

it("scheduler holds a vessel if a new dynamic ship blocks its planned segment", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n);
  const bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const [own, other] = [...test.db.ship.iter()];
  test.withReducerTx(alice, ctx =>
    moduleExports.issueShipOrder(ctx, {
      shipId: own!.id, targetX: own!.x + 1, targetY: own!.y,
    })
  );
  const original = test.db.ship.id.find(own!.id)!;
  // A trusted test-only DB mutation simulates another ship arriving in the
  // route AFTER issuance but BEFORE the authoritative scheduled tick.
  test.withReducerTx(TestAuth.internal(), ctx => {
    const current = ctx.db.ship.id.find(other!.id)!;
    ctx.db.ship.id.update({ ...current, x: original.x + 0.3, y: original.y });
  });
  test.clock.advance(TimeDuration.fromMillis(100));
  const schedule = [...test.db.motionSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.advanceMatchSimulation(ctx, { arg: schedule })
  );
  const after = test.db.ship.id.find(own!.id)!;
  expect(after.x).toBe(original.x);
  expect(after.y).toBe(original.y);
  expect(after.velocityX).toBe(0);
  expect(test.db.shipRoute.shipId.find(own!.id)).toBeDefined();
});

it("atomically charges owned salvage for a platform and rejects invalid placement", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n);
  const bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const lobby = [...test.db.match.iter()][0]!;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: lobby.id }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: lobby.id }));
  const member = [...test.db.factionState.matchId.filter(lobby.id)].find(row => row.slot === 0)!;
  const core = [...test.db.structure.matchId.filter(lobby.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "command_core"
  )!;
  const request = { matchId: lobby.id, kind: "platform", gridX: core.gridX + 3, gridY: core.gridY + 1 };
  expect(() => test.withReducerTx(bob, ctx => moduleExports.placeStructure(ctx, request)))
    .toThrow("touch connected territory"); // Bob cannot extend Alice's deck.
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.placeStructure(ctx, { ...request, kind: "command_core" })
  )).toThrow("protected");
  expect(test.db.factionState.id.find(member.id)?.salvage).toBe(420);
  test.withReducerTx(alice, ctx => moduleExports.placeStructure(ctx, request));
  expect(test.db.factionState.id.find(member.id)?.salvage).toBe(395);
  const placed = [...test.db.structure.matchId.filter(lobby.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "platform" && row.gridX === request.gridX && row.gridY === request.gridY
  )!;
  expect(placed.complete).toBe(false);
  expect(test.db.constructionSchedule.count()).toBe(1n);
  expect(() => test.withReducerTx(alice, ctx => moduleExports.placeStructure(ctx, request)))
    .toThrow("Surface cell occupied");
  expect(test.db.factionState.id.find(member.id)?.salvage).toBe(395);
});

it("scheduled completion activates connected platform; only internal scheduler may complete it", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n);
  const bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const lobby = [...test.db.match.iter()][0]!;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: lobby.id }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: lobby.id }));
  const core = [...test.db.structure.matchId.filter(lobby.id)].find(row => row.ownerSlot === 0 && row.kind === "command_core")!;
  test.withReducerTx(alice, ctx => moduleExports.placeStructure(ctx, {
    matchId: lobby.id, kind: "platform", gridX: core.gridX + 3, gridY: core.gridY + 1,
  }));
  const placed = [...test.db.structure.matchId.filter(lobby.id)].find(row =>
    row.kind === "platform" && row.gridX === core.gridX + 3 && row.gridY === core.gridY + 1
  )!;
  const timer = [...test.db.constructionSchedule.iter()][0]!;
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.completeConstruction(ctx, { arg: timer })
  )).toThrow("internal-only");
  test.clock.advance(TimeDuration.fromMillis(1500));
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.completeConstruction(ctx, { arg: timer })
  );
  expect(test.db.structure.id.find(placed.id)?.complete).toBe(true);
  expect(test.db.structure.id.find(placed.id)?.connected).toBe(true);
});

it("demolition refunds exactly once, protects Command Core and preserves other players", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n);
  const bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const lobby = [...test.db.match.iter()][0]!;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: lobby.id }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: lobby.id }));
  const core = [...test.db.structure.matchId.filter(lobby.id)].find(row => row.ownerSlot === 0 && row.kind === "command_core")!;
  const pad = [...test.db.structure.matchId.filter(lobby.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "platform"
  )!;
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.demolishStructure(ctx, { structureId: core.id })
  )).toThrow("Command Core");
  expect(() => test.withReducerTx(bob, ctx =>
    moduleExports.demolishStructure(ctx, { structureId: pad.id })
  )).toThrow("another faction");
  const balance = [...test.db.factionState.matchId.filter(lobby.id)].find(row => row.slot === 0)!.salvage;
  test.withReducerTx(alice, ctx => moduleExports.demolishStructure(ctx, { structureId: pad.id }));
  expect(test.db.structure.id.find(pad.id)).toBeFalsy();
  expect([...test.db.factionState.matchId.filter(lobby.id)].find(row => row.slot === 0)!.salvage)
    .toBe(balance + 12);
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.demolishStructure(ctx, { structureId: pad.id })
  )).toThrow("unavailable");
});

it("demolishing support collapses a mounted workshop and cancels its construction timer", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n);
  const bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const lobby = [...test.db.match.iter()][0]!;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: lobby.id }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: lobby.id }));
  const core = [...test.db.structure.matchId.filter(lobby.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "command_core"
  )!;
  test.withReducerTx(alice, ctx => moduleExports.placeStructure(ctx, {
    matchId: lobby.id, kind: "workshop", gridX: core.gridX, gridY: core.gridY + 3,
  }));
  const workshop = [...test.db.structure.matchId.filter(lobby.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "workshop"
  )!;
  const support = [...test.db.structure.matchId.filter(lobby.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "platform" &&
    row.gridX === core.gridX && row.gridY === core.gridY + 3
  )!;
  expect(test.db.constructionSchedule.count()).toBe(1n);
  test.withReducerTx(alice, ctx =>
    moduleExports.demolishStructure(ctx, { structureId: support.id })
  );
  expect(test.db.structure.id.find(support.id)).toBeFalsy();
  expect(test.db.structure.id.find(workshop.id)).toBeFalsy();
  expect(test.db.constructionSchedule.count()).toBe(0n);
  const member = [...test.db.factionState.matchId.filter(lobby.id)].find(row => row.slot === 0)!;
  expect(member.salvage).toBe(420 - 120 + 12);
});


it("harvest orders require the owner and actual node range; economy credits only drawn salvage", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const lobby = [...test.db.match.iter()][0]!;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: lobby.id }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: lobby.id }));
  const vessel = [...test.db.ship.iter()].find(row => row.ownerSlot === 0)!;
  const node = [...test.db.salvageNode.matchId.filter(lobby.id)][0]!;
  expect(() => test.withReducerTx(bob, ctx =>
    moduleExports.orderHarvest(ctx, { shipId: vessel.id, nodeId: node.id })
  )).toThrow("Cannot command another");
  // Test-only authoritative repositioning, not a user-exposed teleport reducer.
  test.withReducerTx(TestAuth.internal(), ctx =>
    ctx.db.ship.id.update({ ...vessel, x: node.gridX + 0.5, y: node.gridY + 0.5 })
  );
  test.withReducerTx(alice, ctx => moduleExports.orderHarvest(ctx, {
    shipId: vessel.id, nodeId: node.id,
  }));
  expect(test.db.harvestOrder.count()).toBe(1n);
  const previous = [...test.db.factionState.matchId.filter(lobby.id)].find(m => m.slot === 0)!;
  test.clock.advance(TimeDuration.fromMillis(1000));
  const timer = [...test.db.economySchedule.iter()][0]!;
  expect(() => test.withReducerTx(bob, ctx =>
    moduleExports.advanceEconomy(ctx, { arg: timer })
  )).toThrow("internal-only");
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.advanceEconomy(ctx, { arg: timer })
  );
  const current = test.db.factionState.id.find(previous.id)!;
  expect(current.salvage).toBe(previous.salvage + 4 + 14);
  expect(test.db.salvageNode.id.find(node.id)!.remaining).toBe(node.capacity - 14);
  test.withReducerTx(alice, ctx => moduleExports.stopShip(ctx, { shipId: vessel.id }));
  expect(test.db.harvestOrder.count()).toBe(0n);
});

it("shipyard charges once, respects FIFO, then produces only after time and a safe berth", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const lobby = [...test.db.match.iter()][0]!;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: lobby.id }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: lobby.id }));
  const core = [...test.db.structure.matchId.filter(lobby.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "command_core"
  )!;
  test.withReducerTx(alice, ctx => moduleExports.placeStructure(ctx, {
    matchId: lobby.id, kind: "shipyard", gridX: core.gridX, gridY: core.gridY + 3,
  }));
  const yard = [...test.db.structure.matchId.filter(lobby.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "shipyard"
  )!;
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.enqueueShip(ctx, { shipyardId: yard.id, kind: "scout" })
  )).toThrow("offline");
  test.clock.advance(TimeDuration.fromMillis(6000));
  const completion = [...test.db.constructionSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.completeConstruction(ctx, { arg: completion })
  );
  test.withReducerTx(alice, ctx =>
    moduleExports.enqueueShip(ctx, { shipyardId: yard.id, kind: "scout" })
  );
  const member = [...test.db.factionState.matchId.filter(lobby.id)].find(m => m.slot === 0)!;
  expect(member.salvage).toBe(420 - 150 - 70);
  expect(test.db.productionOrder.count()).toBe(1n);
  expect([...test.db.productionOrder.iter()][0]!.remainingUs).toBe(4_000_000n);
  // Earlier unprocessed economy elapsed time must NOT make a new job instant.
  test.clock.advance(TimeDuration.fromMillis(1000));
  let timer = [...test.db.economySchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx => moduleExports.advanceEconomy(ctx, { arg: timer }));
  expect(test.db.productionOrder.count()).toBe(1n);
  expect([...test.db.productionOrder.iter()][0]!.remainingUs).toBe(4_000_000n);
  for (let i = 0; i < 4; i++) {
    test.clock.advance(TimeDuration.fromMillis(1000));
    timer = [...test.db.economySchedule.iter()][0]!;
    test.withReducerTx(TestAuth.internal(), ctx =>
      moduleExports.advanceEconomy(ctx, { arg: timer })
    );
  }
  expect(test.db.productionOrder.count()).toBe(0n);
  const ships = [...test.db.ship.matchId.filter(lobby.id)].filter(row => row.ownerSlot === 0);
  expect(ships).toHaveLength(2);
  expect(ships.some(row => row.kind === "scout" && row.hp === 210)).toBe(true);
});

it("demolition cancels paid ship queues and refunds exactly once", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const lobby = [...test.db.match.iter()][0]!;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: lobby.id }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: lobby.id }));
  const core = [...test.db.structure.matchId.filter(lobby.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "command_core"
  )!;
  test.withReducerTx(alice, ctx => moduleExports.placeStructure(ctx, {
    matchId: lobby.id, kind: "shipyard", gridX: core.gridX, gridY: core.gridY + 3,
  }));
  const yard = [...test.db.structure.matchId.filter(lobby.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "shipyard"
  )!;
  test.clock.advance(TimeDuration.fromMillis(6000));
  const completion = [...test.db.constructionSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.completeConstruction(ctx, { arg: completion })
  );
  test.withReducerTx(alice, ctx => moduleExports.enqueueShip(ctx, {
    shipyardId: yard.id, kind: "gunboat",
  }));
  const production = [...test.db.productionOrder.iter()][0]!;
  expect(() => test.withReducerTx(bob, ctx =>
    moduleExports.cancelShipProduction(ctx, { orderId: production.id })
  )).toThrow("Not your");
  test.withReducerTx(alice, ctx => moduleExports.demolishStructure(ctx, { structureId: yard.id }));
  expect(test.db.productionOrder.count()).toBe(0n);
  expect([...test.db.factionState.matchId.filter(lobby.id)].find(m => m.slot === 0)!.salvage)
    .toBe(420 - 150 - 130 + 75 + 130);
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.cancelShipProduction(ctx, { orderId: production.id })
  )).toThrow("unavailable");
});

it("rig income is server-owned and incomplete rigs never produce salvage", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const lobby = [...test.db.match.iter()][0]!;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: lobby.id }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: lobby.id }));
  const core = [...test.db.structure.matchId.filter(lobby.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "command_core"
  )!;
  test.withReducerTx(alice, ctx => moduleExports.placeStructure(ctx, {
    matchId: lobby.id, kind: "salvage_rig", gridX: core.gridX, gridY: core.gridY + 3,
  }));
  const initial = [...test.db.factionState.matchId.filter(lobby.id)].find(m => m.slot === 0)!;
  test.clock.advance(TimeDuration.fromMillis(1000));
  let timer = [...test.db.economySchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx => moduleExports.advanceEconomy(ctx, { arg: timer }));
  expect(test.db.factionState.id.find(initial.id)!.salvage).toBe(initial.salvage + 4);
  test.clock.advance(TimeDuration.fromMillis(4500));
  const construction = [...test.db.constructionSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.completeConstruction(ctx, { arg: construction })
  );
  const before = test.db.factionState.id.find(initial.id)!;
  timer = [...test.db.economySchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx => moduleExports.advanceEconomy(ctx, { arg: timer }));
  expect(test.db.factionState.id.find(initial.id)!.salvage).toBeGreaterThanOrEqual(before.salvage + 4 + 9);
});

it("workshop repairs owned hulls and structures only at range with exact salvage charges", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const match = [...test.db.match.iter()][0]!;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: match.id }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: match.id }));
  const core = [...test.db.structure.matchId.filter(match.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "command_core"
  )!;
  test.withReducerTx(alice, ctx => moduleExports.placeStructure(ctx, {
    matchId: match.id, kind: "workshop", gridX: core.gridX, gridY: core.gridY + 3,
  }));
  const workshop = [...test.db.structure.matchId.filter(match.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "workshop"
  )!;
  expect(() => test.withReducerTx(alice, ctx => moduleExports.repairStructure(ctx, {
    workshopId: workshop.id, structureId: core.id, requestedHp: 60,
  }))).toThrow("offline");
  test.clock.advance(TimeDuration.fromMillis(5000));
  const completion = [...test.db.constructionSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.completeConstruction(ctx, { arg: completion })
  );
  const vessel = [...test.db.ship.matchId.filter(match.id)].find(row =>
    row.ownerSlot === 0
  )!;
  test.withReducerTx(TestAuth.internal(), ctx => {
    ctx.db.structure.id.update({ ...core, hp: 2100 });
    ctx.db.ship.id.update({ ...vessel, hp: 160 });
  });
  expect(() => test.withReducerTx(bob, ctx => moduleExports.repairStructure(ctx, {
    workshopId: workshop.id, structureId: core.id, requestedHp: 60,
  }))).toThrow("Not your workshop");
  test.withReducerTx(alice, ctx => moduleExports.repairStructure(ctx, {
    workshopId: workshop.id, structureId: core.id, requestedHp: 60,
  }));
  expect(test.db.structure.id.find(core.id)?.hp).toBe(2160);
  test.withReducerTx(alice, ctx => moduleExports.repairShip(ctx, {
    workshopId: workshop.id, shipId: vessel.id, requestedHp: 50,
  }));
  expect(test.db.ship.id.find(vessel.id)?.hp).toBe(210);
  const member = [...test.db.factionState.matchId.filter(match.id)].find(row =>
    row.slot === 0
  )!;
  expect(member.salvage).toBe(420 - 120 - 30 - 25);
  expect(() => test.withReducerTx(alice, ctx => moduleExports.repairShip(ctx, {
    workshopId: workshop.id, shipId: vessel.id, requestedHp: 50,
  }))).toThrow("full health");
});

it("paid workshop upgrade pauses while offline and progresses only under internal economy ticks", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const match = [...test.db.match.iter()][0]!;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: match.id }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: match.id }));
  const core = [...test.db.structure.matchId.filter(match.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "command_core"
  )!;
  test.withReducerTx(alice, ctx => moduleExports.placeStructure(ctx, {
    matchId: match.id, kind: "workshop", gridX: core.gridX, gridY: core.gridY + 3,
  }));
  const workshop = [...test.db.structure.matchId.filter(match.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "workshop"
  )!;
  test.clock.advance(TimeDuration.fromMillis(5000));
  const buildArg = [...test.db.constructionSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.completeConstruction(ctx, { arg: buildArg })
  );
  expect(() => test.withReducerTx(bob, ctx =>
    moduleExports.upgradeWorkshop(ctx, { workshopId: workshop.id })
  )).toThrow("Not your");
  test.withReducerTx(alice, ctx =>
    moduleExports.upgradeWorkshop(ctx, { workshopId: workshop.id })
  );
  expect(test.db.structure.id.find(workshop.id)?.upgradeRemainingUs).toBe(6_000_000n);
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.upgradeWorkshop(ctx, { workshopId: workshop.id })
  )).toThrow("already upgrading");
  test.withReducerTx(TestAuth.internal(), ctx => {
    const row = ctx.db.structure.id.find(workshop.id)!;
    ctx.db.structure.id.update({ ...row, connected: false });
  });
  test.clock.advance(TimeDuration.fromMillis(1000));
  const ecoArg1 = [...test.db.economySchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.advanceEconomy(ctx, { arg: ecoArg1 })
  );
  expect(test.db.structure.id.find(workshop.id)?.upgradeRemainingUs).toBe(6_000_000n);
  test.withReducerTx(TestAuth.internal(), ctx => {
    const row = ctx.db.structure.id.find(workshop.id)!;
    ctx.db.structure.id.update({ ...row, connected: true });
  });
  for (let i = 0; i < 6; i++) {
    test.clock.advance(TimeDuration.fromMillis(1000));
    const ecoArgLoop = [...test.db.economySchedule.iter()][0]!;
    test.withReducerTx(TestAuth.internal(), ctx =>
      moduleExports.advanceEconomy(ctx, { arg: ecoArgLoop })
    );
  }
  expect(test.db.structure.id.find(workshop.id)?.level).toBe(2);
  expect(test.db.structure.id.find(workshop.id)?.upgradeRemainingUs).toBe(0n);
});

it("demolition refunds a paid but unfinished workshop upgrade only once", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const match = [...test.db.match.iter()][0]!;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: match.id }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: match.id }));
  const core = [...test.db.structure.matchId.filter(match.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "command_core"
  )!;
  test.withReducerTx(alice, ctx => moduleExports.placeStructure(ctx, {
    matchId: match.id, kind: "workshop", gridX: core.gridX, gridY: core.gridY + 3,
  }));
  const workshop = [...test.db.structure.matchId.filter(match.id)].find(row =>
    row.ownerSlot === 0 && row.kind === "workshop"
  )!;
  test.clock.advance(TimeDuration.fromMillis(5000));
  const buildTimer677 = [...test.db.constructionSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.completeConstruction(ctx, {
      arg: buildTimer677,
    })
  );
  test.withReducerTx(alice, ctx =>
    moduleExports.upgradeWorkshop(ctx, { workshopId: workshop.id })
  );
  test.withReducerTx(alice, ctx =>
    moduleExports.demolishStructure(ctx, { structureId: workshop.id })
  );
  const member = [...test.db.factionState.matchId.filter(match.id)]
    .find(row => row.slot === 0)!;
  expect(member.salvage).toBe(420 - 120 - 200 + 60 + 200);
  expect(test.db.structure.id.find(workshop.id)).toBeFalsy();
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.demolishStructure(ctx, { structureId: workshop.id })
  )).toThrow("unavailable");
});


it("fire authorization rejects foreign weapons, friendly targets, and cooldown bypass", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const host = [...test.db.factionState.matchId.filter(matchId)].find(row => row.slot === 0)!;
  const attacker = [...test.db.ship.matchId.filter(matchId)].find(row => row.ownerSlot === host.slot)!;
  const defender = [...test.db.ship.matchId.filter(matchId)].find(row => row.ownerSlot !== host.slot)!;
  // Internal test authority moves the defender into visible fire range only.
  test.withReducerTx(TestAuth.internal(), ctx => {
    ctx.db.ship.id.update({
      ...defender, x: attacker.x + 3, y: attacker.y, hp: 210,
    });
  });
  expect(() => test.withReducerTx(bob, ctx => moduleExports.fireWeapon(ctx, {
    sourceType: "ship", sourceId: attacker.id, targetType: "ship", targetId: defender.id,
  }))).toThrow("Weapon unavailable");
  expect(() => test.withReducerTx(alice, ctx => moduleExports.fireWeapon(ctx, {
    sourceType: "ship", sourceId: attacker.id, targetType: "ship", targetId: attacker.id,
  }))).toThrow("Target not visible");
  test.withReducerTx(alice, ctx => moduleExports.fireWeapon(ctx, {
    sourceType: "ship", sourceId: attacker.id, targetType: "ship", targetId: defender.id,
  }));
  expect(test.db.projectile.count()).toBe(1n);
  expect(test.db.combatSchedule.count()).toBe(1n);
  expect(() => test.withReducerTx(alice, ctx => moduleExports.fireWeapon(ctx, {
    sourceType: "ship", sourceId: attacker.id, targetType: "ship", targetId: defender.id,
  }))).toThrow("cooldown");
});

it("moving defender dodges the fired trajectory; only internal scheduler can advance it", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const first = [...test.db.ship.matchId.filter(matchId)][0]!;
  const second = [...test.db.ship.matchId.filter(matchId)][1]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    ctx.db.ship.id.update({ ...second, x: first.x + 3, y: first.y })
  );
  test.withReducerTx(alice, ctx => moduleExports.fireWeapon(ctx, {
    sourceType: "ship", sourceId: first.id, targetType: "ship", targetId: second.id,
  }));
  const initial = test.db.ship.id.find(second.id)!.hp;
  test.withReducerTx(TestAuth.internal(), ctx => {
    const row = ctx.db.ship.id.find(second.id)!;
    ctx.db.ship.id.update({ ...row, y: row.y + 4 });
  });
  const timer = [...test.db.combatSchedule.iter()][0]!;
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.advanceCombat(ctx, { arg: timer })
  )).toThrow("internal-only");
  for (let i = 0; i < 2; i++) {
    test.clock.advance(TimeDuration.fromMillis(100));
    const current = [...test.db.combatSchedule.iter()][0]!;
    test.withReducerTx(TestAuth.internal(), ctx =>
      moduleExports.advanceCombat(ctx, { arg: current })
    );
  }
  expect(test.db.ship.id.find(second.id)!.hp).toBe(initial);
  expect(test.db.projectile.count()).toBe(0n);
  // A true range-expiry splash is kept briefly for clients to receive.
  expect(test.db.combatImpact.count()).toBe(1n);
  expect(test.db.combatSchedule.count()).toBe(1n);
  test.clock.advance(TimeDuration.fromMillis(900));
  const expiry = [...test.db.combatSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.advanceCombat(ctx, { arg: expiry })
  );
  expect(test.db.combatImpact.count()).toBe(0n);
  expect(test.db.combatSchedule.count()).toBe(0n);
});

it("a resolved projectile inflicts armor-reduced damage and cannot hit twice", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const own = [...test.db.ship.matchId.filter(matchId)][0]!;
  const enemy = [...test.db.ship.matchId.filter(matchId)][1]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    ctx.db.ship.id.update({ ...enemy, x: own.x + 2, y: own.y })
  );
  test.withReducerTx(alice, ctx => moduleExports.fireWeapon(ctx, {
    sourceType: "ship", sourceId: own.id, targetType: "ship", targetId: enemy.id,
  }));
  test.clock.advance(TimeDuration.fromMillis(100));
  const combatTimer781 = [...test.db.combatSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx => moduleExports.advanceCombat(ctx, {
    arg: combatTimer781,
  }));
  expect(test.db.ship.id.find(enemy.id)!.hp).toBe(210 - 16); // Scout 18 minus Scout armor 2
  expect(test.db.projectile.count()).toBe(0n);
  const impact = [...test.db.combatImpact.matchId.filter(matchId)][0]!;
  expect(impact.kind).toBe("hit");
  expect(impact.x).toBeGreaterThan(own.x);
  // `enemy` is the pre-teleport snapshot; compare with the live target position.
  expect(impact.x).toBeLessThan(test.db.ship.id.find(enemy.id)!.x);
  expect(test.db.combatSchedule.count()).toBe(1n);
  test.clock.advance(TimeDuration.fromMillis(900));
  const expiry = [...test.db.combatSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.advanceCombat(ctx, { arg: expiry })
  );
  expect(test.db.combatImpact.count()).toBe(0n);
  expect(test.db.combatSchedule.count()).toBe(0n);
});

it("destroying the last hostile Command Core eliminates its faction and ends the match", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const own = [...test.db.ship.matchId.filter(matchId)][0]!;
  const enemyCore = [...test.db.structure.matchId.filter(matchId)]
    .find(row => row.ownerSlot === 1 && row.kind === "command_core")!;
  const ownCore=[...test.db.structure.matchId.filter(matchId)]
    .find(row=>row.ownerSlot===0&&row.kind==="command_core")!;
  test.withReducerTx(alice,ctx=>moduleExports.placeStructure(ctx,{
    matchId,kind:"platform",gridX:ownCore.gridX+3,gridY:ownCore.gridY+1,
  }));
  const pending=[...test.db.constructionSchedule.iter()][0]!;
  expect(pending).toBeDefined();
  const carol=auth("carol",3n),dave=auth("dave",4n);
  test.withReducerTx(carol,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}));
  const other=[...test.db.match.iter()].find(row=>row.id!==matchId)!.id;
  test.withReducerTx(dave,ctx=>moduleExports.joinMatch(ctx,{matchId:other}));
  test.withReducerTx(carol,ctx=>moduleExports.startMatch(ctx,{matchId:other}));
  const otherCore=[...test.db.structure.matchId.filter(other)]
    .find(row=>row.ownerSlot===0&&row.kind==="command_core")!;
  test.withReducerTx(carol,ctx=>moduleExports.placeStructure(ctx,{
    matchId:other,kind:"platform",gridX:otherCore.gridX+3,gridY:otherCore.gridY+1,
  }));
  const otherPending=[...test.db.constructionSchedule.iter()].find(row=>row.scheduledId!==pending.scheduledId)!;
  expect(otherPending).toBeDefined();
  test.withReducerTx(TestAuth.internal(), ctx => {
    ctx.db.structure.id.update({
      ...enemyCore, gridX: Math.floor(own.x + 2),
      gridY: Math.floor(own.y - 1), hp: 5,
    });
  });
  test.withReducerTx(alice, ctx => moduleExports.fireWeapon(ctx, {
    sourceType: "ship", sourceId: own.id, targetType: "structure", targetId: enemyCore.id,
  }));
  for (let i = 0; i < 3 && test.db.combatSchedule.count() > 0n; i++) {
    test.clock.advance(TimeDuration.fromMillis(100));
    const combatTimer810 = [...test.db.combatSchedule.iter()][0]!;
    test.withReducerTx(TestAuth.internal(), ctx => moduleExports.advanceCombat(ctx, {
      arg: combatTimer810,
    }));
  }
  expect(test.db.structure.id.find(enemyCore.id)).toBeFalsy();
  expect(test.db.match.id.find(matchId)?.phase).toBe("finished");
  expect(test.db.match.id.find(matchId)?.winnerSlot).toBe(0);
  expect([...test.db.factionState.matchId.filter(matchId)].find(row => row.slot === 1)?.eliminated).toBe(true);
  const resultRows = [...test.db.matchFinalStanding.matchId.filter(matchId)];
  expect(resultRows).toHaveLength(2);
  expect(resultRows.find(row => row.slot === 1)?.eliminated).toBe(true);
  expect(resultRows.find(row => row.slot === 0)?.coreHp).toBeGreaterThan(0);
  expect(test.db.constructionSchedule.scheduledId.find(pending.scheduledId)).toBeFalsy();
  expect(test.db.constructionSchedule.scheduledId.find(otherPending.scheduledId)).toEqual(otherPending);
  expect(test.db.structure.id.find(pending.structureId)?.complete).toBe(false);
  expect(test.db.match.id.find(other)?.phase).toBe("active");
  expect(moduleExports.myCompletedStandings(test.viewContext(alice))).toHaveLength(2);
  expect(moduleExports.myCompletedStandings(test.viewContext(bob))).toHaveLength(2);
});

it("turrets slew gradually under internal authority; premature fire and foreign aim fail", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const attacker = [...test.db.ship.matchId.filter(matchId)]
    .find(row => row.ownerSlot === 0)!;
  const defender = [...test.db.ship.matchId.filter(matchId)]
    .find(row => row.ownerSlot !== attacker.ownerSlot)!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    ctx.db.ship.id.update({ ...defender, x: attacker.x, y: attacker.y + 2 })
  );
  const fire = { sourceType: "ship", sourceId: attacker.id,
    targetType: "ship", targetId: defender.id };
  const aim = { sourceType: "ship", sourceId: attacker.id, desiredAngleDeg: 90 };

  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.fireWeapon(ctx, fire)
  )).toThrow("Weapon not aligned");
  expect(() => test.withReducerTx(bob, ctx =>
    moduleExports.aimWeapon(ctx, aim)
  )).toThrow("Weapon unavailable");
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.aimWeapon(ctx, { ...aim, desiredAngleDeg: 360 })
  )).toThrow("Invalid aim bearing");
  test.withReducerTx(alice, ctx => moduleExports.aimWeapon(ctx, aim));
  expect(test.db.turretAim.count()).toBe(1n);
  expect(test.db.combatSchedule.count()).toBe(1n);
  test.clock.advance(TimeDuration.fromMillis(100));
  const combatTimer851 = [...test.db.combatSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx => moduleExports.advanceCombat(ctx, {
    arg: combatTimer851,
  }));
  expect(test.db.ship.id.find(attacker.id)?.turretAngleDeg).toBe(18);
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.fireWeapon(ctx, fire)
  )).toThrow("Weapon not aligned");
  for (let step = 0; step < 4; step++) {
    test.clock.advance(TimeDuration.fromMillis(100));
    const combatTimerLoop = [...test.db.combatSchedule.iter()][0]!;
    test.withReducerTx(TestAuth.internal(), ctx => moduleExports.advanceCombat(ctx, {
      arg: combatTimerLoop,
    }));
  }
  expect(test.db.ship.id.find(attacker.id)?.turretAngleDeg).toBe(90);
  expect(test.db.turretAim.count()).toBe(0n);
  expect(test.db.combatSchedule.count()).toBe(0n);
  test.withReducerTx(alice, ctx => moduleExports.fireWeapon(ctx, fire));
  expect(test.db.projectile.count()).toBe(1n);
  expect(test.db.combatSchedule.count()).toBe(1n);
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.fireWeapon(ctx, fire)
  )).toThrow("cooldown");
});

it("a destroyed weapon loses its pending aim and releases its lazy timer", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const host = test.db.match.id.find(matchId)!.host;
  const attacker = [...test.db.ship.matchId.filter(matchId)].find(row => row.ownerSlot === 0)!;
  test.withReducerTx(alice, ctx => moduleExports.aimWeapon(ctx, {
    sourceType: "ship", sourceId: attacker.id, desiredAngleDeg: 180,
  }));
  expect(test.db.turretAim.count()).toBe(1n);
  test.withReducerTx(TestAuth.internal(), ctx => ctx.db.ship.id.delete(attacker.id));
  test.clock.advance(TimeDuration.fromMillis(100));
  const combatTimer890 = [...test.db.combatSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx => moduleExports.advanceCombat(ctx, {
    arg: combatTimer890,
  }));
  expect(test.db.turretAim.count()).toBe(0n);
  expect(test.db.combatSchedule.count()).toBe(0n);
});


it("match deadline rejects external/early calls and resolves the reference tiebreaker", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  expect(test.db.matchDeadline.count()).toBe(1n);
  const deadline = [...test.db.matchDeadline.iter()][0]!;
  expect(deadline.deadlineUs - test.db.match.id.find(matchId)!.startedAtUs)
    .toBe(720_000_000n);
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.finishMatchAtDeadline(ctx, { arg: deadline })
  )).toThrow("internal-only");
  expect(() => test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.finishMatchAtDeadline(ctx, { arg: deadline })
  )).toThrow("has not elapsed");

  // Test-only damage creates an unambiguous ranking, with no real combat API.
  const hostCore = [...test.db.structure.matchId.filter(matchId)]
    .find(row => row.ownerSlot === 0 && row.kind === "command_core")!;
  test.withReducerTx(TestAuth.internal(), ctx => ctx.db.structure.id.update({
    ...hostCore, hp: 2100,
  }));
  test.clock.advance(TimeDuration.fromMillis(720_000));
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.finishMatchAtDeadline(ctx, { arg: deadline })
  );
  const finished = test.db.match.id.find(matchId)!;
  expect(finished.phase).toBe("finished");
  expect(finished.winnerSlot).toBe(1);
  expect(finished.victoryReason).toBe("time_limit");
  expect(finished.winningScore5).toBeGreaterThan(0n);
  const finalRows = [...test.db.matchFinalStanding.matchId.filter(matchId)];
  expect(finalRows).toHaveLength(2);
  expect(finalRows.find(row => row.slot === 1)?.score5).toBe(finished.winningScore5);
  expect(moduleExports.myCompletedStandings(test.viewContext(alice))).toHaveLength(2);
  expect(moduleExports.myCompletedStandings(test.viewContext(bob))).toHaveLength(2);
  expect(moduleExports.myCompletedStandings(test.viewContext(
    auth("scoreboard-outsider", 909n)
  ))).toHaveLength(0);
  expect(test.db.economySchedule.count()).toBe(0n);
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.startMatch(ctx, { matchId })
  )).toThrow("Lobby unavailable");
});

it("lifetime salvage is credited by server production even when balance is spent", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const host = [...test.db.factionState.matchId.filter(matchId)].find(row => row.slot === 0)!;
  expect(host.totalSalvageGathered).toBe(0n);
  test.clock.advance(TimeDuration.fromMillis(1000));
  const ecoTimer947 = [...test.db.economySchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx => moduleExports.advanceEconomy(ctx, {
    arg: ecoTimer947,
  }));
  const earned = test.db.factionState.id.find(host.id)!;
  expect(earned.totalSalvageGathered).toBe(4n);
  expect(earned.salvage).toBe(424);
  const core = [...test.db.structure.matchId.filter(matchId)]
    .find(row => row.ownerSlot === 0 && row.kind === "command_core")!;
  test.withReducerTx(alice, ctx => moduleExports.placeStructure(ctx, {
    matchId, kind: "platform", gridX: core.gridX + 3, gridY: core.gridY + 1,
  }));
  const after = test.db.factionState.id.find(host.id)!;
  expect(after.salvage).toBe(399);
  expect(after.totalSalvageGathered).toBe(4n);
});


it("late commands cannot alter dominance scores before a delayed timeout reducer executes", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const core = [...test.db.structure.matchId.filter(matchId)]
    .find(row => row.ownerSlot === 0 && row.kind === "command_core")!;
  const member = [...test.db.factionState.matchId.filter(matchId)]
    .find(row => row.slot === 0)!;
  test.clock.advance(TimeDuration.fromMillis(720_000));
  expect(test.db.match.id.find(matchId)?.phase).toBe("active"); // Deadline reducer not manually triggered yet.
  expect(() => test.withReducerTx(alice, ctx => moduleExports.placeStructure(ctx, {
    matchId, kind: "platform", gridX: core.gridX + 3, gridY: core.gridY + 1,
  }))).toThrow("Match is not active");
  const after = test.db.factionState.id.find(member.id)!;
  expect(after.salvage).toBe(member.salvage);
  expect(after.totalSalvageGathered).toBe(member.totalSalvageGathered);
  const deadline = [...test.db.matchDeadline.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.finishMatchAtDeadline(ctx, { arg: deadline })
  );
  expect(test.db.match.id.find(matchId)?.phase).toBe("finished");
});


it("indexed faction ship views do not leak matching slots from other matches", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n), eve = auth("eve", 3n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const firstMatch = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const secondMatch = [...test.db.match.iter()].find(row => row.id !== firstMatch)!.id;
  const aliceSeat = [...test.db.matchMember.matchId.filter(firstMatch)][0]!;
  const bobSeat = [...test.db.matchMember.matchId.filter(secondMatch)][0]!;
  expect(aliceSeat.slot).toBe(0);
  expect(bobSeat.slot).toBe(0);
  expect(aliceSeat.factionKey).not.toBe(bobSeat.factionKey);

  const aliceVisible = moduleExports.myShips(test.viewContext(alice));
  const bobVisible = moduleExports.myShips(test.viewContext(bob));
  const eveVisible = moduleExports.myShips(test.viewContext(eve));
  expect(aliceVisible).toHaveLength(1);
  expect(bobVisible).toHaveLength(1);
  expect(eveVisible).toHaveLength(0);
  expect(aliceVisible[0]!.matchId).toBe(firstMatch);
  expect(bobVisible[0]!.matchId).toBe(secondMatch);

  // Bob is slot zero in his own lobby, but cannot command Alice's ship.
  test.withReducerTx(eve, ctx => moduleExports.joinMatch(ctx, { matchId: firstMatch }));
  expect(() => test.withReducerTx(bob, ctx =>
    moduleExports.startMatch(ctx, { matchId: secondMatch })
  )).toThrow("Need at least two");
});

it("human commands cannot control a same-numbered faction in a different active match", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  const c = auth("charlie", 3n), d = auth("diana", 4n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const firstMatch = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: firstMatch }));
  test.withReducerTx(c, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const secondMatch = [...test.db.match.iter()].find(row => row.id !== firstMatch)!.id;
  test.withReducerTx(d, ctx => moduleExports.joinMatch(ctx, { matchId: secondMatch }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: firstMatch }));
  test.withReducerTx(c, ctx => moduleExports.startMatch(ctx, { matchId: secondMatch }));
  const foreign = [...test.db.ship.matchId.filter(secondMatch)].find(row => row.ownerSlot === 0)!;
  expect(() => test.withReducerTx(alice, ctx => moduleExports.stopShip(ctx, { shipId: foreign.id })))
    .toThrow("Cannot command another");
  const myShip = [...test.db.ship.matchId.filter(firstMatch)].find(row => row.ownerSlot === 0)!;
  expect(myShip.factionKey).not.toBe(foreign.factionKey);
  test.withReducerTx(alice, ctx => moduleExports.stopShip(ctx, { shipId: myShip.id }));
});


it("server-owned bot seats have independent faction funds without human Identities", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n), eve = auth("eve", 3n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 4 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  expect(() => test.withReducerTx(bob, ctx =>
    moduleExports.addBot(ctx, { matchId, difficulty: "normal" })
  )).toThrow("Only the host");
  test.withReducerTx(alice, ctx =>
    moduleExports.addBot(ctx, { matchId, difficulty: "easy" })
  );
  test.withReducerTx(alice, ctx =>
    moduleExports.addBot(ctx, { matchId, difficulty: "hard" })
  );
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  expect([...test.db.matchMember.matchId.filter(matchId)]).toHaveLength(2);
  const factions = [...test.db.factionState.matchId.filter(matchId)];
  expect(factions).toHaveLength(4);
  expect(factions.map(row => row.slot).sort((a, b) => a - b)).toEqual([0, 1, 2, 3]);
  expect(factions.filter(row => row.controller === "bot")).toHaveLength(2);
  expect(factions.every(row => row.salvage === 420 && row.totalSalvageGathered === 0n)).toBe(true);
  expect([...test.db.botController.matchId.filter(matchId)].map(row => row.slot).sort((a, b) => a - b)).toEqual([1, 2]);
  expect([...test.db.ship.matchId.filter(matchId)]).toHaveLength(4);
  expect(moduleExports.myShips(test.viewContext(alice))).toHaveLength(1);
  expect(moduleExports.myShips(test.viewContext(bob))).toHaveLength(1);
  expect(moduleExports.myShips(test.viewContext(eve))).toHaveLength(0);
  expect(test.runQuery(moduleExports.myFactionStates(test.viewContext(alice)))).toHaveLength(1);
  expect(test.runQuery(moduleExports.myFactionStates(test.viewContext(bob)))).toHaveLength(1);
  expect(test.runQuery(moduleExports.myFactionStates(test.viewContext(eve)))).toHaveLength(0);
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.addBot(ctx, { matchId, difficulty: "normal" })
  )).toThrow("Lobby full");
});

it("bot ships remain inaccessible to host even when the host created them", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(alice, ctx =>
    moduleExports.addBot(ctx, { matchId, difficulty: "normal" })
  );
  const bot = [...test.db.ship.matchId.filter(matchId)].find(row => row.ownerSlot === 1)!;
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  expect(test.db.match.id.find(matchId)?.phase).toBe("active");
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.stopShip(ctx, { shipId: bot.id })
  )).toThrow("Cannot command another");
  expect(() => test.withReducerTx(bob, ctx =>
    moduleExports.stopShip(ctx, { shipId: bot.id })
  )).toThrow("Cannot command another");
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.removeBot(ctx, { matchId, slot: 1 })
  )).toThrow("Lobby unavailable");
  expect([...test.db.factionState.matchId.filter(matchId)].find(row => row.slot === 1)?.salvage)
    .toBe(420);
});

it("only host can remove a bot in lobby; its entire seat is recycled atomically", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 3 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(alice, ctx => moduleExports.addBot(ctx, { matchId, difficulty: "hard" }));
  expect(() => test.withReducerTx(bob, ctx =>
    moduleExports.removeBot(ctx, { matchId, slot: 1 })
  )).toThrow("Only the host");
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.addBot(ctx, { matchId, difficulty: "cheat" })
  )).toThrow("Invalid bot difficulty");
  test.withReducerTx(alice, ctx => moduleExports.removeBot(ctx, { matchId, slot: 1 }));
  expect(test.db.botController.count()).toBe(0n);
  expect([...test.db.factionState.matchId.filter(matchId)]).toHaveLength(1);
  expect([...test.db.ship.matchId.filter(matchId)]).toHaveLength(1);
  expect([...test.db.structure.matchId.filter(matchId)]).toHaveLength(7);
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  expect([...test.db.factionState.matchId.filter(matchId)].find(row => row.slot === 1)?.controller)
    .toBe("human");
});


it("one active match with bots gets one bounded internal strategic timer and no extra members", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), outsider = auth("outsider", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 4 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(alice, ctx => moduleExports.addBot(ctx, { matchId, difficulty: "easy" }));
  test.withReducerTx(alice, ctx => moduleExports.addBot(ctx, { matchId, difficulty: "hard" }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  expect(test.db.botSchedule.count()).toBe(1n);
  expect([...test.db.matchMember.matchId.filter(matchId)]).toHaveLength(1);
  expect([...test.db.botController.matchId.filter(matchId)]).toHaveLength(2);
  const schedule = [...test.db.botSchedule.iter()][0]!;
  expect(() => test.withReducerTx(outsider, ctx =>
    moduleExports.advanceBots(ctx, { arg: schedule })
  )).toThrow("internal-only");

  test.clock.advance(TimeDuration.fromMillis(1000));
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.advanceBots(ctx, { arg: schedule })
  );
  const bots = [...test.db.botController.matchId.filter(matchId)];
  expect(bots.every(row => row.nextDecisionUs > 0n)).toBe(true);
  expect(test.db.botSchedule.count()).toBe(1n);
  expect([...test.db.matchMember.matchId.filter(matchId)]).toHaveLength(1);
  expect([...test.db.factionState.matchId.filter(matchId)].filter(row => row.controller === "bot"))
    .toHaveLength(2);
  // No Bot is authorized as a client; even the host cannot control its fleet.
  const enemy = [...test.db.ship.matchId.filter(matchId)].find(row => row.ownerSlot === 1)!;
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.stopShip(ctx, { shipId: enemy.id })
  )).toThrow("Cannot command another");
});

it("Open Battlefield bots still cannot fire out-of-range weapons", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(alice, ctx => moduleExports.addBot(ctx, { matchId, difficulty: "normal" }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const own = [...test.db.ship.matchId.filter(matchId)].find(row => row.ownerSlot === 0)!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    ctx.db.ship.id.update({ ...own, x: 1.5, y: 1.5 })
  );
  test.clock.advance(TimeDuration.fromMillis(1000));
  const timer = [...test.db.botSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.advanceBots(ctx, { arg: timer })
  );
  // Both factions are visible, but the bot has no weapon range to fire this far.
  expect(test.db.projectile.count()).toBe(0n);
  expect([...test.db.turretAim.matchId.filter(matchId)]
    .filter(row => row.sourceType === "ship" &&
      [...test.db.ship.matchId.filter(matchId)].some(ship =>
        ship.ownerSlot === 1 && ship.id === row.sourceId))).toHaveLength(0);
});

it("a real server-owned Bot collects advanced Oil without free credits or a human socket", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const host = auth("bot-oil-host", 2201n);
  test.withReducerTx(host, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(host, ctx => moduleExports.addBot(ctx, {
    matchId, difficulty: "normal",
  }));
  test.withReducerTx(host, ctx => moduleExports.startMatch(ctx, { matchId }));
  const botShip = [...test.db.ship.matchId.filter(matchId)]
    .find(row => row.ownerSlot === 1)!;
  let nodeId = 0n;
  test.withReducerTx(TestAuth.internal(), ctx => {
    // A test-only finite node directly under the Bot's already-authorized
    // ship. All other advanced deposits start empty for a deterministic goal.
    for (const node of Array.from(ctx.db.materialNode.matchId.filter(matchId)))
      ctx.db.materialNode.id.update({ ...node, remaining: 0, regenPerSec: 0 });
    const node = ctx.db.materialNode.insert({
      id: 0n, matchId, kind: "oil", gridX: Math.floor(botShip.x),
      gridY: Math.floor(botShip.y), remaining: 50, capacity: 50,
      regenPerSec: 0, contested: false,
    });
    nodeId = node.id;
  });
  expect([...test.db.matchMember.matchId.filter(matchId)]).toHaveLength(1);
  const originalOil = [...test.db.materialBalance.matchId.filter(matchId)]
    .find(row => row.ownerSlot === 1 && row.kind === "oil")!;
  expect(originalOil.amount).toBe(0);
  test.clock.advance(TimeDuration.fromMillis(1000));
  const botTimer = [...test.db.botSchedule.matchId.filter(matchId)][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.advanceBots(ctx, { arg: botTimer })
  );
  const assignment = test.db.materialHarvestOrder.shipId.find(botShip.id);
  expect(assignment?.nodeId).toBe(nodeId);
  expect([...test.db.materialBalance.matchId.filter(matchId)]
    .find(row => row.ownerSlot === 1 && row.kind === "oil")?.amount).toBe(0);
  test.clock.advance(TimeDuration.fromMillis(1000));
  const economyTimer = [...test.db.economySchedule.matchId.filter(matchId)][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.advanceEconomy(ctx, { arg: economyTimer })
  );
  const creditedOil = [...test.db.materialBalance.matchId.filter(matchId)]
    .find(row => row.ownerSlot === 1 && row.kind === "oil")!;
  expect(creditedOil.amount).toBe(7);
  expect(creditedOil.totalGathered).toBe(7n);
  expect(test.db.materialNode.id.find(nodeId)?.remaining).toBe(43);
  expect([...test.db.matchMember.matchId.filter(matchId)]).toHaveLength(1);
});

it("a Bot buys authentic optional engine and reinforced hull refits without impersonating a player", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const host = auth("bot-refit-host", 2211n);
  test.withReducerTx(host, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(host, ctx => moduleExports.addBot(ctx, {
    matchId, difficulty: "easy",
  }));
  test.withReducerTx(host, ctx => moduleExports.startMatch(ctx, { matchId }));
  const faction = [...test.db.factionState.matchId.filter(matchId)]
    .find(row => row.controller === "bot")!;
  const core = [...test.db.structure.matchId.filter(matchId)]
    .find(row => row.ownerSlot === faction.slot && row.kind === "command_core")!;
  const vessel = [...test.db.ship.matchId.filter(matchId)]
    .find(row => row.ownerSlot === faction.slot)!;
  const firstIron = faction.salvage;
  // Fixture matches the real completed 2x2 starting platform support.
  test.withReducerTx(TestAuth.internal(), ctx => {
    ctx.db.structure.insert({
      id: 0n, matchId, ownerSlot: faction.slot, kind: "workshop",
      channel: "superstructure", gridX: core.gridX, gridY: core.gridY + 3,
      width: 2, height: 2, hp: 680, lastFiredAtUs: -1n,
      turretAngleDeg: 0, level: 1, upgradeRemainingUs: 0n,
      upgradeStartedAtUs: 0n, complete: true, connected: true, completeAtUs: 0n,
    });
    ctx.db.ship.id.update({
      ...vessel, x: core.gridX + 2.5, y: core.gridY + 5.5,
      velocityX: 0, velocityY: 0,
    });
    for (const row of Array.from(ctx.db.materialBalance.matchId.filter(matchId)))
      if (row.ownerSlot === faction.slot &&
          (row.kind === "oil" || row.kind === "alloy"))
        ctx.db.materialBalance.id.update({ ...row, amount: 100 });
  });
  const tick = () => {
    const timer = [...test.db.botSchedule.matchId.filter(matchId)][0]!;
    test.withReducerTx(TestAuth.internal(), ctx =>
      moduleExports.advanceBots(ctx, { arg: timer }));
  };
  test.clock.advance(TimeDuration.fromMillis(1000));
  tick();
  const engine = test.db.shipRefit.shipId.find(vessel.id);
  expect(engine?.highOutputEngine).toBe(true);
  expect(engine?.reinforcedHull).toBe(false);
  expect(test.db.factionState.id.find(faction.id)?.salvage).toBe(firstIron - 75);
  expect([...test.db.materialBalance.matchId.filter(matchId)]
    .find(row => row.ownerSlot === faction.slot && row.kind === "oil")?.amount).toBe(55);
  test.clock.advance(TimeDuration.fromMillis(4000));
  tick();
  const upgraded = test.db.shipRefit.shipId.find(vessel.id);
  expect(upgraded?.reinforcedHull).toBe(true);
  expect(test.db.ship.id.find(vessel.id)?.hp).toBe(330);
  expect(test.db.factionState.id.find(faction.id)?.salvage).toBe(firstIron - 135);
  expect([...test.db.materialBalance.matchId.filter(matchId)]
    .find(row => row.ownerSlot === faction.slot && row.kind === "alloy")?.amount).toBe(65);
  expect([...test.db.matchMember.matchId.filter(matchId)]).toHaveLength(1);
});

it("finalizing the match cancels all strategic bots and preserves the outcome", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(alice, ctx => moduleExports.addBot(ctx, { matchId, difficulty: "hard" }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  expect(test.db.botSchedule.count()).toBe(1n);
  test.clock.advance(TimeDuration.fromMillis(720_000));
  const deadlineTimer1188 = [...test.db.matchDeadline.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.finishMatchAtDeadline(ctx, { arg: deadlineTimer1188 })
  );
  expect(test.db.match.id.find(matchId)?.phase).toBe("finished");
  expect(test.db.botSchedule.count()).toBe(0n);
});


it("one human can own a real eight-faction lobby with seven identity-free strategic bots", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const host = auth("host", 1n);
  test.withReducerTx(host, ctx => createEngineMatch(ctx, MATCH_CAPACITY.engineMaxSlots));
  const matchId = [...test.db.match.iter()][0]!.id;
  for (let i = 0; i < 7; i++) {
    const difficulty = (["easy", "normal", "hard"] as const)[i % 3]!;
    test.withReducerTx(host, ctx => moduleExports.addBot(ctx, { matchId, difficulty }));
  }
  const factions = [...test.db.factionState.matchId.filter(matchId)]
    .sort((a,b)=>a.slot-b.slot);
  expect(factions).toHaveLength(8);
  expect(factions.map(row => row.slot)).toEqual([0,1,2,3,4,5,6,7]);
  expect(factions.filter(row=>row.controller === "bot")).toHaveLength(7);
  expect([...test.db.matchMember.matchId.filter(matchId)]).toHaveLength(1);
  expect([...test.db.botController.matchId.filter(matchId)]).toHaveLength(7);
  expect([...test.db.ship.matchId.filter(matchId)]).toHaveLength(8);
  test.withReducerTx(host, ctx => moduleExports.startMatch(ctx, { matchId }));
  expect(test.db.botSchedule.count()).toBe(1n);
  test.clock.advance(TimeDuration.fromMillis(1000));
  const schedule = [...test.db.botSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.advanceBots(ctx, { arg: schedule }));
  expect([...test.db.botController.matchId.filter(matchId)]
    .every(row=>row.nextDecisionUs>0n)).toBe(true);
  expect([...test.db.matchMember.matchId.filter(matchId)]).toHaveLength(1);
});


it("authenticated allied structures view never includes another seat, match, or spectator", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  const spectator = auth("spectator", 3n), charlie = auth("charlie", 4n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const first = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: first }));
  test.withReducerTx(charlie, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const second = [...test.db.match.iter()].find(row => row.id !== first)!.id;
  expect(moduleExports.myStructures(test.viewContext(spectator)))
    .toHaveLength(0);
  const aliceRows = moduleExports.myStructures(test.viewContext(alice));
  const bobRows = moduleExports.myStructures(test.viewContext(bob));
  const charlieRows = moduleExports.myStructures(test.viewContext(charlie));
  expect(aliceRows.length).toBeGreaterThan(0);
  expect(bobRows.length).toBeGreaterThan(0);
  expect(charlieRows.length).toBeGreaterThan(0);
  expect(aliceRows.every(row => row.matchId === first && row.ownerSlot === 0)).toBe(true);
  expect(bobRows.every(row => row.matchId === first && row.ownerSlot === 1)).toBe(true);
  expect(charlieRows.every(row => row.matchId === second && row.ownerSlot === 0)).toBe(true);
});

it("live enemy contact view discloses no secret commands or hidden enemy resources", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  const stranger = auth("stranger", 3n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  expect(moduleExports.myVisibleEnemies(test.viewContext(alice)))
    .toHaveLength(0); // enemy spawns must not leak before start
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  expect(moduleExports.myVisibleEnemies(test.viewContext(stranger)))
    .toHaveLength(0);
  const contacts = moduleExports.myVisibleEnemies(test.viewContext(alice));
  const ownShipIds = new Set([...test.db.ship.matchId.filter(matchId)]
    .filter(row => row.ownerSlot === 0).map(row => row.id));
  const ownStructureIds = new Set([...test.db.structure.matchId.filter(matchId)]
    .filter(row => row.ownerSlot === 0).map(row => row.id));
  for (const contact of contacts) {
    expect(contact.matchId).toBe(matchId);
    expect(contact.entityType === "ship" || contact.entityType === "structure").toBe(true);
    expect(ownShipIds.has(contact.entityId) && contact.entityType === "ship").toBe(false);
    expect(ownStructureIds.has(contact.entityId) && contact.entityType === "structure").toBe(false);
    for (const forbidden of ["hp", "lastFiredAtUs", "salvage", "cellPath",
      "targetX", "productionOrder", "seed", "difficulty", "ownerSlot"]) {
      expect(forbidden in contact).toBe(false);
    }
  }
});

it("bot factions never receive a user-visible enemy or allied structure subscription", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const host = auth("host", 1n), outsider = auth("outsider", 2n);
  test.withReducerTx(host, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(host, ctx => moduleExports.addBot(ctx, { matchId, difficulty: "hard" }));
  test.withReducerTx(host, ctx => moduleExports.startMatch(ctx, { matchId }));
  const myStructures = moduleExports.myStructures(test.viewContext(host));
  expect(myStructures.every(row => row.ownerSlot === 0)).toBe(true);
  expect(moduleExports.myStructures(test.viewContext(outsider)))
    .toHaveLength(0);
  expect(moduleExports.myVisibleEnemies(test.viewContext(outsider)))
    .toHaveLength(0);
  expect(test.runQuery<any>(moduleExports.myFactionStates(test.viewContext(host)))
    .every(row => row.controller === "human")).toBe(true);
});

it("Quick Play backend contract: one human and one independent server bot can start", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const host = auth("quick-play-host", 701n);
  const outsider = auth("quick-play-outsider", 702n);

  test.withReducerTx(host, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;

  // Only the host may create bot seats; all authority and storage stay server-side.
  expect(() => test.withReducerTx(outsider, ctx =>
    moduleExports.addBot(ctx, { matchId, difficulty: "normal" })
  )).toThrow("Only the host");
  expect(test.db.botController.count()).toBe(0n);
  expect(() => test.withReducerTx(host, ctx =>
    moduleExports.startMatch(ctx, { matchId })
  )).toThrow("Need at least two");

  test.withReducerTx(host, ctx =>
    moduleExports.addBot(ctx, { matchId, difficulty: "normal" })
  );
  const factions = [...test.db.factionState.matchId.filter(matchId)];
  expect(factions).toHaveLength(2);
  expect(factions.map(row => row.controller).sort()).toEqual(["bot", "human"]);
  expect([...test.db.matchMember.matchId.filter(matchId)]).toHaveLength(1);
  const bot = [...test.db.botController.matchId.filter(matchId)];
  expect(bot).toHaveLength(1);
  expect(bot[0]!.difficulty).toBe("normal");
  const botShip = [...test.db.ship.matchId.filter(matchId)]
    .find(row => row.ownerSlot === bot[0]!.slot);
  expect(botShip?.kind).toBe("scout");
  expect([...test.db.structure.matchId.filter(matchId)]
    .some(row => row.ownerSlot === bot[0]!.slot && row.kind === "command_core"))
    .toBe(true);

  test.withReducerTx(host, ctx =>
    moduleExports.startMatch(ctx, { matchId })
  );
  expect(test.db.match.id.find(matchId)?.phase).toBe("active");
  expect([...test.db.botSchedule.matchId.filter(matchId)]).toHaveLength(1);
  expect([...test.db.economySchedule.matchId.filter(matchId)]).toHaveLength(1);

  // The bot is a server faction, not a second human Identity with private access.
  const ownedShips = moduleExports.myShips(test.viewContext(host));
  expect(ownedShips.every((ship: { ownerSlot: number }) => ship.ownerSlot === 0)).toBe(true);
});

it("open battlefield shows all enemy bot ships and structures, but only to match participants", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const host = auth("open-battle-host", 801n);
  const outsider = auth("open-battle-outsider", 802n);

  test.withReducerTx(host, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(host, ctx =>
    moduleExports.addBot(ctx, { matchId, difficulty: "normal" })
  );
  // Keep enemy positions private while the lobby is waiting.
  expect(moduleExports.myVisibleEnemies(test.viewContext(host))).toHaveLength(0);

  test.withReducerTx(host, ctx => moduleExports.startMatch(ctx, { matchId }));
  const hostIntel = moduleExports.myVisibleEnemies(test.viewContext(host));
  const enemyShips = [...test.db.ship.matchId.filter(matchId)].filter(s => s.ownerSlot === 1);
  const enemyStructures = [...test.db.structure.matchId.filter(matchId)]
    .filter(s => s.ownerSlot === 1 && s.complete);
  expect(enemyShips).toHaveLength(1);
  expect(enemyStructures).toHaveLength(7);
  expect(hostIntel).toHaveLength(enemyShips.length + enemyStructures.length);
  for (const s of enemyShips) {
    expect(hostIntel).toContainEqual({
      contactKey: matchId.toString() + ":ship:" + s.id.toString(),
      matchId, entityId: s.id, entityType: "ship", x: s.x, y: s.y,
    });
  }
  for (const s of enemyStructures) {
    expect(hostIntel).toContainEqual({
      contactKey: matchId.toString() + ":structure:" + s.id.toString(),
      matchId, entityId: s.id, entityType: "structure",
      x: s.gridX + s.width / 2, y: s.gridY + s.height / 2,
    });
  }
  expect(moduleExports.myVisibleEnemies(test.viewContext(outsider))).toHaveLength(0);
  expect(hostIntel.every(contact =>
    Object.keys(contact).sort().join(",") ===
      ["contactKey", "entityId", "entityType", "matchId", "x", "y"].sort().join(",")
  )).toBe(true);
});

it("Gemini world projection matches authoritative map, salvage, ships and structures", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const host = auth("gemini-world-host", 901n);
  const outsider = auth("gemini-world-outsider", 902n);
  test.withReducerTx(host, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(host, ctx =>
    moduleExports.addBot(ctx, { matchId, difficulty: "normal" })
  );
  test.withReducerTx(host, ctx => moduleExports.startMatch(ctx, { matchId }));

  const chunks = moduleExports.myGeminiWorldChunks(test.viewContext(host));
  const deposits = moduleExports.myGeminiSalvage(test.viewContext(host));
  const ships = moduleExports.myGeminiShips(test.viewContext(host));
  const structures = moduleExports.myGeminiStructures(test.viewContext(host));
  const rawChunks = [...test.db.worldChunk.matchId.filter(matchId)];
  const rawDeposits = [...test.db.salvageNode.matchId.filter(matchId)];
  expect(chunks).toHaveLength(rawChunks.length);
  expect(chunks.length).toBeGreaterThan(0);
  expect(deposits).toHaveLength(rawDeposits.length);
  expect(ships).toHaveLength(2);
  expect(structures).toHaveLength(14);
  expect(ships.map(ship => ship.ownerSlot).sort()).toEqual([0, 1]);

  for (const row of chunks) {
    const original = rawChunks.find(raw => raw.chunkX === row.chunkX &&
      raw.chunkY === row.chunkY)!;
    expect(row.mapCells).toBe(56);
    expect([...row.terrain]).toEqual([...original.terrain]);
  }
  const restricted = test.viewContext(outsider);
  expect(moduleExports.myGeminiWorldChunks(restricted)).toHaveLength(0);
  expect(moduleExports.myGeminiSalvage(restricted)).toHaveLength(0);
  expect(moduleExports.myGeminiShips(restricted)).toHaveLength(0);
  expect(moduleExports.myGeminiStructures(restricted)).toHaveLength(0);
  for (const row of ships) {
    expect("targetX" in row).toBe(false);
    expect("factionKey" in row).toBe(false);
    expect("lastFiredAtUs" in row).toBe(false);
  }
});

it("atomic box building creates an entire connected deck and schedules its completion", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("box-builder", 1001n);
  const outsider = auth("box-outsider", 1002n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(alice, ctx => moduleExports.addBot(ctx, { matchId, difficulty: "normal" }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const core = [...test.db.structure.matchId.filter(matchId)]
    .find(st => st.ownerSlot === 0 && st.kind === "command_core")!;
  const faction = [...test.db.factionState.matchId.filter(matchId)]
    .find(row => row.slot === 0)!;
  const batch = {
    matchId, kind: "platform",
    startX: core.gridX + 3, startY: core.gridY + 1,
    endX: core.gridX + 5, endY: core.gridY + 1,
  };
  const beforeCount = test.db.structure.count();
  expect(() => test.withReducerTx(outsider, ctx =>
    moduleExports.placeStructuresBox(ctx, batch)
  )).toThrow("another player's match");
  expect(test.db.structure.count()).toBe(beforeCount);

  test.withReducerTx(alice, ctx => moduleExports.placeStructuresBox(ctx, batch));
  const newDeck = [...test.db.structure.matchId.filter(matchId)]
    .filter(row => row.ownerSlot === 0 && row.kind === "platform" &&
      row.gridY === batch.startY && row.gridX >= batch.startX &&
      row.gridX <= batch.endX);
  expect(newDeck).toHaveLength(3);
  expect(newDeck.every(row => !row.complete)).toBe(true);
  expect(test.db.constructionSchedule.count()).toBe(3n);
  expect(test.db.factionState.id.find(faction.id)?.salvage).toBe(faction.salvage - 75);

  // A second attempt collides with the very first cell. It must leave
  // resources, schedules and structures completely untouched.
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.placeStructuresBox(ctx, batch)
  )).toThrow("Surface cell occupied");
  expect(test.db.structure.count()).toBe(beforeCount + 3n);
  expect(test.db.constructionSchedule.count()).toBe(3n);
  expect(test.db.factionState.id.find(faction.id)?.salvage).toBe(faction.salvage - 75);

  test.clock.advance(TimeDuration.fromMillis(1500));
  const schedules = [...test.db.constructionSchedule.iter()];
  for (const schedule of schedules) {
    test.withReducerTx(TestAuth.internal(), ctx =>
      moduleExports.completeConstruction(ctx, { arg: schedule }));
  }
  const completed = [...test.db.structure.matchId.filter(matchId)]
    .filter(row => newDeck.some(st => st.id === row.id));
  expect(completed.every(row => row.complete && row.connected)).toBe(true);
});

it("new matches seed fair advanced resources and keep wallets private to each identity", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("material-alice", 1101n);
  const bob = auth("material-bob", 1102n);
  const stranger = auth("material-stranger", 1103n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const match = [...test.db.match.iter()][0]!;
  const rawNodes = [...test.db.materialNode.matchId.filter(match.id)];
  expect(rawNodes.filter(n => n.kind === "oil")).toHaveLength(2);
  expect(rawNodes.filter(n => n.kind === "alloy")).toHaveLength(2);
  expect(rawNodes.filter(n => n.kind === "isotope")).toHaveLength(1);
  expect([...test.db.materialBalance.matchId.filter(match.id)]).toHaveLength(3);
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: match.id }));
  expect([...test.db.materialBalance.matchId.filter(match.id)]).toHaveLength(6);
  expect(moduleExports.myMaterialDeposits(test.viewContext(stranger))).toHaveLength(0);
  expect(moduleExports.myMaterialBalances(test.viewContext(stranger))).toHaveLength(0);

  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: match.id }));
  expect(moduleExports.myMaterialDeposits(test.viewContext(alice))).toHaveLength(rawNodes.length);
  expect(moduleExports.myMaterialDeposits(test.viewContext(bob))).toHaveLength(rawNodes.length);
  const aliceWallet = moduleExports.myMaterialBalances(test.viewContext(alice));
  const bobWallet = moduleExports.myMaterialBalances(test.viewContext(bob));
  expect(aliceWallet).toHaveLength(3);
  expect(bobWallet).toHaveLength(3);
  expect(aliceWallet.every(row => row.amount === 0)).toBe(true);
  expect(aliceWallet.every(row => !bobWallet.some(other => other.id === row.id))).toBe(true);
});

it("a real Scout gathers Oil but a foreign identity cannot issue the order", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("oil-scout-owner", 1111n);
  const bob = auth("oil-scout-outsider", 1112n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const match = [...test.db.match.iter()][0]!;
  test.withReducerTx(alice, ctx => moduleExports.addBot(ctx, {
    matchId: match.id, difficulty: "normal",
  }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: match.id }));
  const ship = [...test.db.ship.matchId.filter(match.id)].find(row => row.ownerSlot === 0)!;
  const oil = [...test.db.materialNode.matchId.filter(match.id)].find(row => row.kind === "oil")!;

  test.withReducerTx(TestAuth.internal(), ctx =>
    ctx.db.ship.id.update({
      ...ship, x: oil.gridX + 0.5, y: oil.gridY + 0.5,
    })
  );
  expect(() => test.withReducerTx(bob, ctx =>
    moduleExports.orderMaterialHarvest(ctx, { shipId: ship.id, nodeId: oil.id })
  )).toThrow("Cannot command another");
  expect(test.db.materialHarvestOrder.count()).toBe(0n);

  test.withReducerTx(alice, ctx =>
    moduleExports.orderMaterialHarvest(ctx, { shipId: ship.id, nodeId: oil.id })
  );
  expect(test.db.materialHarvestOrder.count()).toBe(1n);
  test.clock.advance(TimeDuration.fromMillis(1000));
  const timer = [...test.db.economySchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.advanceEconomy(ctx, { arg: timer })
  );
  const oilBalance = [...test.db.materialBalance.matchId.filter(match.id)]
    .find(row => row.ownerSlot === 0 && row.kind === "oil")!;
  expect(oilBalance.amount).toBe(7); // Scout's advanced-material rate, 14 / 2
  expect(oilBalance.totalGathered).toBe(7n);
  expect(test.db.materialNode.id.find(oil.id)!.remaining)
    .toBe(oil.capacity - 7); // regeneration is capped at full capacity before extraction

  // Stopping a hybrid collection order cannot leave a background extractor.
  test.withReducerTx(alice, ctx => moduleExports.stopShip(ctx, { shipId: ship.id }));
  expect(test.db.materialHarvestOrder.count()).toBe(0n);
});

it("connected extractor splits finite throughput across two nearby advanced nodes", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("mixed-rig-owner", 1121n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const match = [...test.db.match.iter()][0]!;
  test.withReducerTx(alice, ctx => moduleExports.addBot(ctx, {
    matchId: match.id, difficulty: "normal",
  }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: match.id }));
  const core = [...test.db.structure.matchId.filter(match.id)]
    .find(row => row.ownerSlot === 0 && row.kind === "command_core")!;
  const oil = [...test.db.materialNode.matchId.filter(match.id)]
    .find(row => row.kind === "oil")!;
  const alloy = [...test.db.materialNode.matchId.filter(match.id)]
    .find(row => row.kind === "alloy")!;
  // Internal harness setup is not an RPC a player can call.
  test.withReducerTx(TestAuth.internal(), ctx => {
    ctx.db.materialNode.id.update({ ...oil, gridX: core.gridX + 1, gridY: core.gridY + 4 });
    ctx.db.materialNode.id.update({ ...alloy, gridX: core.gridX + 2, gridY: core.gridY + 4 });
    ctx.db.structure.insert({
      id: 0n, matchId: match.id, ownerSlot: 0, kind: "salvage_rig",
      channel: "superstructure", gridX: core.gridX, gridY: core.gridY + 3,
      width: 2, height: 2, hp: 560, lastFiredAtUs: -1n,
      turretAngleDeg: 0, level: 1, upgradeRemainingUs: 0n,
      upgradeStartedAtUs: 0n, complete: true, connected: true, completeAtUs: 0n,
    });
  });
  test.clock.advance(TimeDuration.fromMillis(1000));
  const timer = [...test.db.economySchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.advanceEconomy(ctx, { arg: timer })
  );
  const balances = [...test.db.materialBalance.matchId.filter(match.id)]
    .filter(row => row.ownerSlot === 0);
  expect(balances.find(row => row.kind === "oil")?.amount).toBe(4);
  expect(balances.find(row => row.kind === "alloy")?.amount).toBe(4);
  const credited = balances.reduce((sum, row) => sum + row.amount, 0);
  expect(credited).toBe(8); // hard total budget despite two deposits
});

it("a workshop refit uses actual Oil/Alloys, rejects outsiders and supports upgraded repairs", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("refit-alice", 1201n);
  const outsider = auth("refit-outsider", 1202n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const match = [...test.db.match.iter()][0]!;
  test.withReducerTx(alice, ctx => moduleExports.addBot(ctx, {
    matchId: match.id, difficulty: "normal",
  }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: match.id }));
  const core = [...test.db.structure.matchId.filter(match.id)]
    .find(row => row.ownerSlot === 0 && row.kind === "command_core")!;
  test.withReducerTx(alice, ctx => moduleExports.placeStructure(ctx, {
    matchId: match.id, kind: "workshop",
    gridX: core.gridX, gridY: core.gridY + 3,
  }));
  const workshop = [...test.db.structure.matchId.filter(match.id)]
    .find(row => row.ownerSlot === 0 && row.kind === "workshop")!;
  const ship = [...test.db.ship.matchId.filter(match.id)]
    .find(row => row.ownerSlot === 0 && row.kind === "scout")!;
  test.clock.advance(TimeDuration.fromMillis(5000));
  const schedule = [...test.db.constructionSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.completeConstruction(ctx, { arg: schedule })
  );
  test.withReducerTx(TestAuth.internal(), ctx => {
    const live = ctx.db.ship.id.find(ship.id)!;
    ctx.db.ship.id.update({
      ...live, x: workshop.gridX + 2.5, y: workshop.gridY + 2.5,
    });
  });
  const command = { workshopId: workshop.id, shipId: ship.id };
  const before = [...test.db.factionState.matchId.filter(match.id)]
    .find(row => row.slot === 0)!;
  expect(() => test.withReducerTx(outsider, ctx =>
    moduleExports.refitShip(ctx, { ...command, kind: "high_output_engine" })
  )).toThrow("your own");
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.refitShip(ctx, { ...command, kind: "high_output_engine" })
  )).toThrow("Insufficient refit resources");
  expect(test.db.shipRefit.shipId.find(ship.id)).toBeNull();
  expect(test.db.factionState.id.find(before.id)?.salvage).toBe(before.salvage);

  test.withReducerTx(TestAuth.internal(), ctx => {
    for (const row of Array.from(ctx.db.materialBalance.matchId.filter(match.id))) {
      if (row.ownerSlot !== 0) continue;
      if (row.kind === "oil" || row.kind === "alloy")
        ctx.db.materialBalance.id.update({ ...row, amount: 80 });
    }
  });
  test.withReducerTx(alice, ctx =>
    moduleExports.refitShip(ctx, { ...command, kind: "high_output_engine" })
  );
  expect(test.db.factionState.id.find(before.id)?.salvage).toBe(before.salvage - 75);
  expect([...test.db.materialBalance.matchId.filter(match.id)]
    .find(row => row.ownerSlot === 0 && row.kind === "oil")!.amount).toBe(35);
  expect(test.db.shipRefit.shipId.find(ship.id)?.highOutputEngine).toBe(true);
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.refitShip(ctx, { ...command, kind: "high_output_engine" })
  )).toThrow("already has");
  expect(test.db.factionState.id.find(before.id)?.salvage).toBe(before.salvage - 75);

  test.withReducerTx(alice, ctx =>
    moduleExports.refitShip(ctx, { ...command, kind: "reinforced_hull" })
  );
  expect(test.db.ship.id.find(ship.id)?.hp).toBe(330);
  expect(test.db.shipRefit.shipId.find(ship.id)?.reinforcedHull).toBe(true);
  expect(test.db.factionState.id.find(before.id)?.salvage).toBe(before.salvage - 135);
  expect([...test.db.materialBalance.matchId.filter(match.id)]
    .find(row => row.ownerSlot === 0 && row.kind === "alloy")!.amount).toBe(45);
  expect(moduleExports.myShipRefits(test.viewContext(alice))).toHaveLength(1);
  expect(moduleExports.myShipRefits(test.viewContext(outsider))).toHaveLength(0);

  test.withReducerTx(TestAuth.internal(), ctx => {
    const live = ctx.db.ship.id.find(ship.id)!;
    ctx.db.ship.id.update({ ...live, hp: 300 });
  });
  test.withReducerTx(alice, ctx => moduleExports.repairShip(ctx, {
    workshopId: workshop.id, shipId: ship.id, requestedHp: 60,
  }));
  expect(test.db.ship.id.find(ship.id)?.hp).toBe(330);
  expect(test.db.factionState.id.find(before.id)?.salvage).toBe(before.salvage - 150);
});

it("real Shipyard makes a ship, exposes queue only to owner and supports authorized cancellation", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("yard-alice", 1301n);
  const bob = auth("yard-bob", 1302n);
  const outsider = auth("yard-outsider", 1303n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const core = [...test.db.structure.matchId.filter(matchId)]
    .find(st => st.ownerSlot === 0 && st.kind === "command_core")!;

  // Initial Gemini 3×2 completed deck supports a Shipyard at this location.
  test.withReducerTx(alice, ctx => moduleExports.placeStructure(ctx, {
    matchId, kind: "shipyard", gridX: core.gridX, gridY: core.gridY + 3,
  }));
  const yard = [...test.db.structure.matchId.filter(matchId)]
    .find(st => st.ownerSlot === 0 && st.kind === "shipyard")!;
  test.clock.advance(TimeDuration.fromMillis(6000));
  const completion = [...test.db.constructionSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.completeConstruction(ctx, { arg: completion })
  );
  const operational = test.db.structure.id.find(yard.id)!;
  expect(operational.complete).toBe(true);
  expect(operational.connected).toBe(true);

  const faction = [...test.db.factionState.matchId.filter(matchId)]
    .find(row => row.slot === 0)!;
  const ironBefore = faction.salvage;
  test.withReducerTx(alice, ctx => moduleExports.enqueueShip(ctx, {
    shipyardId: yard.id, kind: "scout",
  }));
  expect(moduleExports.myProductionJobs(test.viewContext(alice))).toHaveLength(1);
  expect(moduleExports.myProductionJobs(test.viewContext(bob))).toHaveLength(0);
  expect(moduleExports.myProductionJobs(test.viewContext(outsider))).toHaveLength(0);
  expect(test.db.factionState.id.find(faction.id)!.salvage).toBe(ironBefore - 70);
  const paidJob = moduleExports.myProductionJobs(test.viewContext(alice))[0]!;
  expect(() => test.withReducerTx(bob, ctx =>
    moduleExports.cancelShipProduction(ctx, { orderId: paidJob.id })
  )).toThrow("Not your production order");
  test.withReducerTx(alice, ctx =>
    moduleExports.cancelShipProduction(ctx, { orderId: paidJob.id })
  );
  expect(moduleExports.myProductionJobs(test.viewContext(alice))).toHaveLength(0);
  expect(test.db.factionState.id.find(faction.id)!.salvage).toBe(ironBefore);

  // A new paid job progresses on the real 1Hz authoritative schedule and
  // launches into navigable sea; no browser-side fake ship spawning.
  const fleetBefore = [...test.db.ship.matchId.filter(matchId)]
    .filter(ship => ship.ownerSlot === 0).length;
  test.withReducerTx(alice, ctx => moduleExports.enqueueShip(ctx, {
    shipyardId: yard.id, kind: "scout",
  }));
  for (let i = 0; i < 7; i++) {
    test.clock.advance(TimeDuration.fromMillis(1000));
    const timer = [...test.db.economySchedule.iter()][0]!;
    test.withReducerTx(TestAuth.internal(), ctx =>
      moduleExports.advanceEconomy(ctx, { arg: timer })
    );
  }
  expect(moduleExports.myProductionJobs(test.viewContext(alice))).toHaveLength(0);
  expect([...test.db.ship.matchId.filter(matchId)]
    .filter(ship => ship.ownerSlot === 0)).toHaveLength(fleetBefore + 1);
});


/** Shared setup for the playable-combat regression slice. */
function newActiveSkirmish() {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 1n), bob = auth("bob", 2n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const ships = [...test.db.ship.matchId.filter(matchId)];
  const attacker = ships.find(row => row.ownerSlot === 0)!;
  const defender = ships.find(row => row.ownerSlot === 1)!;
  return { test, alice, bob, matchId, attacker, defender };
}

function advanceCombatTick(test: any): boolean {
  test.clock.advance(TimeDuration.fromMillis(100));
  const timer = [...test.db.combatSchedule.iter()][0];
  if (!timer) return false;
  test.withReducerTx(TestAuth.internal(), (ctx: any) =>
    moduleExports.advanceCombat(ctx, { arg: timer })
  );
  return true;
}

/** Deterministic clear-water lane that is also free of building footprints. */
function findOpenWaterLane(test: any, matchId: bigint, length: number) {
  const config = test.db.worldConfig.matchId.find(matchId)!;
  const world = generateDeterministicWorld(config.seed, 2);
  const size = world.mapCells;
  const structures = [...test.db.structure.matchId.filter(matchId)];
  const clearOfBuildings = (x: number, y: number) => !structures.some(st =>
    x >= st.gridX - 1 && x < st.gridX + st.width + 1 &&
    y >= st.gridY - 1 && y < st.gridY + st.height + 1);
  for (let y = 3; y < size - 3; y++) {
    for (let x = 3; x < size - 3 - length; x++) {
      let clear = true;
      for (let i = 0; i <= length && clear; i++) {
        if (world.cells[y * size + x + i] !== 0 ||
            !clearOfBuildings(x + i, y)) clear = false;
      }
      if (clear) return { x, y };
    }
  }
  throw new Error("No clear water lane available for this test");
}

it("attack orders are owner-scoped, replace other tasks, and preserve cancel paths", () => {
  const { test, alice, bob, matchId, attacker, defender } = newActiveSkirmish();
  expect(() => test.withReducerTx(bob, ctx => moduleExports.issueAttackOrder(ctx, {
    shipId: attacker.id, targetType: "ship", targetId: defender.id,
  }))).toThrow("Cannot command another");
  expect(() => test.withReducerTx(alice, ctx => moduleExports.issueAttackOrder(ctx, {
    shipId: attacker.id, targetType: "ship", targetId: attacker.id,
  }))).toThrow("Target not visible");
  expect(() => test.withReducerTx(alice, ctx => moduleExports.issueAttackOrder(ctx, {
    shipId: attacker.id, targetType: "planet", targetId: defender.id,
  }))).toThrow("Target not visible");
  test.withReducerTx(alice, ctx => moduleExports.issueAttackOrder(ctx, {
    shipId: attacker.id, targetType: "ship", targetId: defender.id,
  }));
  expect(test.db.attackOrder.count()).toBe(1n);
  expect(test.db.attackOrder.shipId.find(attacker.id)?.targetId).toBe(defender.id);
  expect(test.db.combatSchedule.count()).toBe(1n);
  test.withReducerTx(alice, ctx => moduleExports.stopShip(ctx, { shipId: attacker.id }));
  expect(test.db.attackOrder.count()).toBe(0n);
  test.withReducerTx(alice, ctx => moduleExports.issueAttackOrder(ctx, {
    shipId: attacker.id, targetType: "ship", targetId: defender.id,
  }));
  test.withReducerTx(alice, ctx => moduleExports.issueShipOrder(ctx, {
    shipId: attacker.id, targetX: attacker.x + 1, targetY: attacker.y,
  }));
  expect(test.db.attackOrder.count()).toBe(0n);
  expect(test.db.shipRoute.shipId.find(attacker.id)).toBeTruthy();
  test.withReducerTx(alice, ctx => moduleExports.issueAttackOrder(ctx, {
    shipId: attacker.id, targetType: "ship", targetId: defender.id,
  }));
  const enemyStructure = [...test.db.structure.matchId.filter(matchId)]
    .find(row => row.ownerSlot === 1)!;
  test.withReducerTx(alice, ctx => moduleExports.issueAttackOrder(ctx, {
    shipId: attacker.id, targetType: "structure", targetId: enemyStructure.id,
  }));
  expect(test.db.attackOrder.count()).toBe(1n);
});

it("an in-range attack order aims, fires on cooldown, and applies server damage", () => {
  const { test, alice, matchId, attacker, defender } = newActiveSkirmish();
  test.withReducerTx(TestAuth.internal(), ctx => {
    ctx.db.ship.id.update({ ...defender, x: attacker.x + 3, y: attacker.y, hp: 500 });
  });
  test.withReducerTx(alice, ctx => moduleExports.issueAttackOrder(ctx, {
    shipId: attacker.id, targetType: "ship", targetId: defender.id,
  }));

  advanceCombatTick(test);
  expect(test.db.ship.id.find(attacker.id)?.lastFiredAtUs).not.toBe(-1n);
  expect(test.db.projectile.count()).toBe(1n);
  const firedAt = test.db.ship.id.find(attacker.id)!.lastFiredAtUs;

  advanceCombatTick(test);
  // Scout 18 damage minus 2 armour, exactly once.
  expect(test.db.ship.id.find(defender.id)?.hp).toBe(484);
  const hit = [...test.db.combatImpact.matchId.filter(matchId)]
    .find(row => row.kind === "hit");
  expect(hit).toBeDefined();
  // Swept collision is on the target's hull boundary: never the launch point
  // or the stale interpolated position where the old splash was drawn.
  expect(hit!.x).toBeGreaterThan(attacker.x);
  expect(hit!.x).toBeLessThan(attacker.x + 3);
  expect(moduleExports.myBattleImpacts(test.viewContext(alice))
    .some(row => row.id === hit!.id)).toBe(true);

  // Repeated ticks inside the 950ms cooldown must not create a second shot.
  for (let i = 0; i < 4; i++) advanceCombatTick(test);
  expect(test.db.ship.id.find(attacker.id)?.lastFiredAtUs).toBe(firedAt);

  // After the cooldown the same order fires again without client input.
  for (let i = 0; i < 5; i++) advanceCombatTick(test);
  expect(test.db.ship.id.find(attacker.id)!.lastFiredAtUs - firedAt)
    .toBeGreaterThanOrEqual(950_000n);
  // Let that second authoritative projectile reach the target.
  for (let i = 0; i < 3; i++) advanceCombatTick(test);
  expect(test.db.ship.id.find(defender.id)!.hp).toBeLessThan(484);
});

it("an out-of-range order chases the live target and re-paths when it moves", () => {
  const { test, alice, matchId, attacker, defender } = newActiveSkirmish();
  const lane = findOpenWaterLane(test, matchId, 20);
  const ax = lane.x + 0.5, ay = lane.y + 0.5;
  test.withReducerTx(TestAuth.internal(), ctx => {
    const own = ctx.db.ship.id.find(attacker.id)!;
    const enemy = ctx.db.ship.id.find(defender.id)!;
    ctx.db.ship.id.update({ ...own, x: ax, y: ay });
    ctx.db.ship.id.update({ ...enemy, x: ax + 12, y: ay, hp: 500 });
  });
  const defenderNow = test.db.ship.id.find(defender.id)!;

  test.withReducerTx(alice, ctx => moduleExports.issueAttackOrder(ctx, {
    shipId: attacker.id, targetType: "ship", targetId: defender.id,
  }));
  advanceCombatTick(test);
  const route = test.db.shipRoute.shipId.find(attacker.id);
  expect(route).toBeTruthy();
  const routeEnd = route!.cellPath[route!.cellPath.length - 1]!;
  const cells = test.db.worldConfig.matchId.find(matchId)!.mapCells;
  const goal = { x: (routeEnd % cells) + 0.5, y: Math.floor(routeEnd / cells) + 0.5 };
  expect(Math.hypot(goal.x - defenderNow.x, goal.y - defenderNow.y)).toBeLessThanOrEqual(5.5);
  expect(test.db.attackOrder.count()).toBe(1n);

  // Target movement is re-evaluated: clear the stale route, move the target,
  // wait past the chase throttle, and verify a fresh approach route.
  test.withReducerTx(TestAuth.internal(), ctx => {
    ctx.db.shipRoute.shipId.delete(attacker.id);
    const enemy = ctx.db.ship.id.find(defender.id)!;
    ctx.db.ship.id.update({ ...enemy, x: ax + 18, y: ay });
  });
  test.clock.advance(TimeDuration.fromMillis(700));
  const timer = [...test.db.combatSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.advanceCombat(ctx, { arg: timer })
  );
  const repathed = test.db.shipRoute.shipId.find(attacker.id);
  expect(repathed).toBeTruthy();
  const end = repathed!.cellPath[repathed!.cellPath.length - 1]!;
  const newGoal = { x: (end % cells) + 0.5, y: Math.floor(end / cells) + 0.5 };
  expect(Math.hypot(newGoal.x - (ax + 18), newGoal.y - ay)).toBeLessThanOrEqual(5.5);
});

it("Siege closes inside its shorter fire-visibility range instead of stalling", () => {
  const { test, alice, matchId, attacker, defender } = newActiveSkirmish();
  const lane = findOpenWaterLane(test, matchId, 20);
  const x = lane.x + 0.5, y = lane.y + 0.5;
  test.withReducerTx(TestAuth.internal(), ctx => {
    const own = ctx.db.ship.id.find(attacker.id)!;
    const enemy = ctx.db.ship.id.find(defender.id)!;
    ctx.db.ship.id.update({ ...own, kind: "siege", x, y });
    ctx.db.ship.id.update({ ...enemy, x: x + 10, y, hp: 500 });
  });
  test.withReducerTx(alice, ctx => moduleExports.issueAttackOrder(ctx, {
    shipId: attacker.id, targetType: "ship", targetId: defender.id,
  }));
  advanceCombatTick(test);
  // Siege weapon range is 11 but its actual dispatchFire vision cap is 9.5.
  // At 10 cells it MUST approach instead of idling and failing every shot.
  expect(test.db.shipRoute.shipId.find(attacker.id)).toBeTruthy();
  expect(test.db.ship.id.find(attacker.id)!.lastFiredAtUs).toBe(-1n);
  expect(test.db.attackOrder.shipId.find(attacker.id)).not.toBeNull();
});

it("multiple owned ships keep independent attack orders and never duplicate shots", () => {
  const { test, alice, matchId, attacker, defender } = newActiveSkirmish();
  test.withReducerTx(TestAuth.internal(), ctx => {
    ctx.db.ship.insert({
      ...attacker, id: 0n, x: attacker.x - 1, y: attacker.y,
      targetX: attacker.x - 1, targetY: attacker.y,
    });
    ctx.db.ship.id.update({ ...defender, x: attacker.x + 3, y: attacker.y, hp: 900 });
  });
  const ownShips = [...test.db.ship.matchId.filter(matchId)]
    .filter(row => row.ownerSlot === 0)
    .sort((a, b) => a.id < b.id ? -1 : 1);
  expect(ownShips).toHaveLength(2);
  for (const ship of ownShips) {
    test.withReducerTx(alice, ctx => moduleExports.issueAttackOrder(ctx, {
      shipId: ship.id, targetType: "ship", targetId: defender.id,
    }));
  }
  expect(test.db.attackOrder.count()).toBe(2n);
  advanceCombatTick(test);
  expect(test.db.projectile.count()).toBe(2n);
  for (const ship of ownShips)
    expect(test.db.ship.id.find(ship.id)?.lastFiredAtUs).not.toBe(-1n);
  const hpAfterOne = test.db.ship.id.find(defender.id)!.hp;
  advanceCombatTick(test);
  // Two projectiles, each 16 damage; no extra hidden shots.
  expect(test.db.ship.id.find(defender.id)!.hp).toBe(hpAfterOne - 32);
});

it("destroying the target clears the attack order and stops further fire", () => {
  const { test, alice, matchId, attacker, defender } = newActiveSkirmish();
  test.withReducerTx(TestAuth.internal(), ctx => {
    ctx.db.ship.id.update({ ...defender, x: attacker.x + 3, y: attacker.y, hp: 1 });
  });
  test.withReducerTx(alice, ctx => moduleExports.issueAttackOrder(ctx, {
    shipId: attacker.id, targetType: "ship", targetId: defender.id,
  }));
  advanceCombatTick(test);
  expect(test.db.ship.id.find(attacker.id)?.lastFiredAtUs).not.toBe(-1n);
  advanceCombatTick(test);
  expect(test.db.ship.id.find(defender.id)).toBeFalsy();
  expect(test.db.attackOrder.count()).toBe(0n);
  expect(test.db.projectile.count()).toBe(0n);
  expect(test.db.match.id.find(matchId)?.phase).toBe("active");
});

it("harvesting still works, replaces attack orders, and combat views stay member-scoped", () => {
  const { test, alice, bob, matchId, attacker, defender } = newActiveSkirmish();
  const node = [...test.db.salvageNode.matchId.filter(matchId)]
    .sort((a, b) => a.id < b.id ? -1 : 1)[0]!;
  test.withReducerTx(TestAuth.internal(), ctx => {
    ctx.db.salvageNode.id.update({
      ...node, gridX: Math.floor(attacker.x) + 1, gridY: Math.floor(attacker.y),
      remaining: node.capacity,
    });
    ctx.db.ship.id.update({ ...defender, x: attacker.x + 3, y: attacker.y });
  });
  test.withReducerTx(alice, ctx => moduleExports.orderHarvest(ctx, {
    shipId: attacker.id, nodeId: node.id,
  }));
  expect(test.db.harvestOrder.count()).toBe(1n);
  expect(test.db.attackOrder.count()).toBe(0n);

  test.withReducerTx(alice, ctx => moduleExports.issueAttackOrder(ctx, {
    shipId: attacker.id, targetType: "ship", targetId: defender.id,
  }));
  expect(test.db.harvestOrder.count()).toBe(0n);
  expect(test.db.attackOrder.count()).toBe(1n);

  test.withReducerTx(alice, ctx => moduleExports.orderHarvest(ctx, {
    shipId: attacker.id, nodeId: node.id,
  }));
  expect(test.db.attackOrder.count()).toBe(0n);
  expect(test.db.harvestOrder.count()).toBe(1n);

  test.withReducerTx(alice, ctx => moduleExports.issueAttackOrder(ctx, {
    shipId: attacker.id, targetType: "ship", targetId: defender.id,
  }));
  advanceCombatTick(test);
  const aliceOrders = moduleExports.myAttackOrders(test.viewContext(alice));
  const bobOrders = moduleExports.myAttackOrders(test.viewContext(bob));
  expect(aliceOrders).toHaveLength(1);
  expect(bobOrders).toHaveLength(0);
  const aliceShots = moduleExports.myBattleProjectiles(test.viewContext(alice));
  const bobShots = moduleExports.myBattleProjectiles(test.viewContext(bob));
  expect(aliceShots.length).toBeGreaterThan(0);
  expect(bobShots.length).toBe(aliceShots.length);
});

it("completing a real platform-mounted Cannon arms one automatic defense timer", () => {
  const { test, alice, matchId } = newActiveSkirmish();
  const core = [...test.db.structure.matchId.filter(matchId)]
    .find(row => row.ownerSlot === 0 && row.kind === "command_core")!;
  test.withReducerTx(alice, ctx => moduleExports.placeStructure(ctx, {
    matchId, kind: "cannon", gridX: core.gridX, gridY: core.gridY + 3,
  }));
  const cannon = [...test.db.structure.matchId.filter(matchId)]
    .find(row => row.ownerSlot === 0 && row.kind === "cannon")!;
  expect(cannon.complete).toBe(false);
  expect(test.db.combatSchedule.count()).toBe(0n);
  test.clock.advance(TimeDuration.fromMillis(4000));
  const construction = [...test.db.constructionSchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.completeConstruction(ctx, { arg: construction })
  );
  expect(test.db.structure.id.find(cannon.id)!.complete).toBe(true);
  expect(test.db.combatSchedule.count()).toBe(1n);
});

it("a completed Cannon autonomously defends using real aim/fire and exact impact events", () => {
  const { test, alice, bob, matchId, attacker, defender } = newActiveSkirmish();
  const lane = findOpenWaterLane(test, matchId, 20);
  const core = [...test.db.structure.matchId.filter(matchId)]
    .find(row => row.ownerSlot === 0 && row.kind === "command_core")!;
  const x = lane.x + 4, y = lane.y;
  test.withReducerTx(TestAuth.internal(), ctx => {
    ctx.db.structure.insert({
      ...core, id: 0n, kind: "cannon", channel: "superstructure",
      gridX: x, gridY: y, width: 1, height: 1,
      hp: 300, turretAngleDeg: 0, lastFiredAtUs: -1n,
      complete: true, connected: true,
    });
    const enemy = ctx.db.ship.id.find(defender.id)!;
    ctx.db.ship.id.update({ ...enemy, x: x + 4.5, y: y + 0.5, hp: 500 });
    const ally = ctx.db.ship.id.find(attacker.id)!;
    ctx.db.ship.id.update({ ...ally, x: x - 2.5, y: y + 0.5 });
  });
  const cannon = [...test.db.structure.matchId.filter(matchId)]
    .find(row => row.ownerSlot === 0 && row.kind === "cannon")!;
  // No player Attack/Aim/Fire action: the existing economy tick wakes the
  // single shared combat scheduler for persisted operational Cannons.
  expect(test.db.combatSchedule.count()).toBe(0n);
  test.clock.advance(TimeDuration.fromMillis(1000));
  const economy = [...test.db.economySchedule.iter()][0]!;
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.advanceEconomy(ctx, { arg: economy })
  );
  expect(test.db.combatSchedule.count()).toBe(1n);
  advanceCombatTick(test);
  expect(test.db.structure.id.find(cannon.id)?.lastFiredAtUs).not.toBe(-1n);
  expect([...test.db.projectile.matchId.filter(matchId)]
    .some(row => row.sourceType === "structure" && row.sourceId === cannon.id)).toBe(true);
  for (let i = 0; i < 4; i++) advanceCombatTick(test);
  expect(test.db.ship.id.find(defender.id)!.hp).toBeLessThan(500);
  const impact = [...test.db.combatImpact.matchId.filter(matchId)][0]!;
  expect(impact).toBeDefined();
  expect(impact.x).toBeGreaterThan(cannon.gridX + 0.5);
  expect(moduleExports.myBattleImpacts(test.viewContext(alice))
    .some(row => row.id === impact.id)).toBe(true);
  expect(moduleExports.myBattleImpacts(test.viewContext(bob))
    .some(row => row.id === impact.id)).toBe(true);
  expect(test.db.combatSchedule.count()).toBe(1n);
});

it("finished bot match has a durable member-only scoreboard and cannot be finalized twice", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("final-bot-host", 1441n);
  const stranger = auth("final-outside", 1442n);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const matchId = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(alice, ctx => moduleExports.addBot(ctx, {
    matchId, difficulty: "normal",
  }));
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  const bot = [...test.db.factionState.matchId.filter(matchId)]
    .find(row => row.controller === "bot")!;
  test.withReducerTx(TestAuth.internal(), ctx => {
    const balance = [...ctx.db.materialBalance.matchId.filter(matchId)]
      .find(row => row.ownerSlot === bot.slot && row.kind === "oil")!;
    ctx.db.materialBalance.id.update({ ...balance, totalGathered: 13n });
  });
  expect(moduleExports.myCompletedStandings(test.viewContext(alice))).toHaveLength(0);
  const deadline = [...test.db.matchDeadline.matchId.filter(matchId)][0]!;
  test.clock.advance(TimeDuration.fromMillis(720_000));
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.finishMatchAtDeadline(ctx, { arg: deadline })
  );
  const completed = moduleExports.myCompletedStandings(test.viewContext(alice));
  expect(completed).toHaveLength(2);
  expect(completed.find(row => row.controller === "bot")?.advancedGathered).toBe(13n);
  expect(moduleExports.myCompletedStandings(test.viewContext(stranger))).toHaveLength(0);
  test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.finishMatchAtDeadline(ctx, { arg: deadline })
  );
  expect([...test.db.matchFinalStanding.matchId.filter(matchId)]).toHaveLength(2);
});

it("a damaged hard Bot repairs at its own Workshop using the shared paid repair contract",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const host=auth("bot-paid-repair",2212n);
  test.withReducerTx(host,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}));
  const matchId=[...test.db.match.iter()][0]!.id;
  test.withReducerTx(host,ctx=>moduleExports.addBot(ctx,{matchId,difficulty:"hard"}));
  test.withReducerTx(host,ctx=>moduleExports.startMatch(ctx,{matchId}));
  const faction=[...test.db.factionState.matchId.filter(matchId)].find(row=>row.controller==="bot")!;
  const core=[...test.db.structure.matchId.filter(matchId)].find(row=>row.ownerSlot===faction.slot&&row.kind==="command_core")!;
  const vessel=[...test.db.ship.matchId.filter(matchId)].find(row=>row.ownerSlot===faction.slot)!;
  test.withReducerTx(TestAuth.internal(),ctx=>{
    ctx.db.structure.insert({id:0n,matchId,ownerSlot:faction.slot,kind:"workshop",
      channel:"superstructure",gridX:core.gridX,gridY:core.gridY+3,width:2,height:2,
      hp:680,lastFiredAtUs:-1n,turretAngleDeg:0,level:1,upgradeRemainingUs:0n,
      upgradeStartedAtUs:0n,complete:true,connected:true,completeAtUs:0n});
    ctx.db.ship.id.update({...vessel,hp:40,x:core.gridX+2.5,y:core.gridY+5.5,
      velocityX:0,velocityY:0});
    // Isolate the repair charge from unrelated construction/production.
    ctx.db.factionState.id.update({...faction,salvage:30});
  });
  test.clock.advance(TimeDuration.fromMillis(1000));
  const timer=[...test.db.botSchedule.matchId.filter(matchId)][0]!;
  test.withReducerTx(TestAuth.internal(),ctx=>moduleExports.advanceBots(ctx,{arg:timer}));
  expect(test.db.ship.id.find(vessel.id)?.hp).toBe(100);
  expect(test.db.factionState.id.find(faction.id)?.salvage).toBe(0);
  expect([...test.db.matchMember.matchId.filter(matchId)]).toHaveLength(1);
});

it("a Hard Bot recalls its combat hull from a remote raid to protect a threatened core",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const host=auth("bot-base-defense",2292n);
  test.withReducerTx(host,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}));
  const matchId=[...test.db.match.iter()][0]!.id;
  test.withReducerTx(host,ctx=>moduleExports.addBot(ctx,{matchId,difficulty:"hard"}));
  test.withReducerTx(host,ctx=>moduleExports.startMatch(ctx,{matchId}));
  const factions=[...test.db.factionState.matchId.filter(matchId)];
  const bot=factions.find(row=>row.controller==="bot")!;
  const cores=[...test.db.structure.matchId.filter(matchId)].filter(row=>row.kind==="command_core");
  const core=cores.find(row=>row.ownerSlot===bot.slot)!;
  const enemyCore=cores.find(row=>row.ownerSlot!==bot.slot)!;
  const vessels=[...test.db.ship.matchId.filter(matchId)];
  const ship=vessels.find(v=>v.ownerSlot===bot.slot)!;
  const intruder=vessels.find(v=>v.ownerSlot!==bot.slot)!;
  test.withReducerTx(TestAuth.internal(),ctx=>{
    // Isolated fixture: open water gives the known intruder a clear firing lane.
    for(const chunk of ctx.db.worldChunk.matchId.filter(matchId))
      ctx.db.worldChunk.id.update({...chunk,terrain:chunk.terrain.map(()=>0)});
    ctx.db.structure.id.update({...core,hp:500});
    ctx.db.ship.id.update({...ship,kind:"gunboat",hp:460,radiusCells:.56,
      x:enemyCore.gridX+4.5,y:enemyCore.gridY+1.5,velocityX:0,velocityY:0});
    ctx.db.ship.id.update({...intruder,kind:"siege",hp:780,radiusCells:.72,
      x:core.gridX+5.5,y:core.gridY+1.5,velocityX:0,velocityY:0});
    ctx.db.attackOrder.insert({shipId:ship.id,matchId,targetType:"structure",
      targetId:enemyCore.id,issuedAtUs:ctx.timestamp.microsSinceUnixEpoch,nextChaseAtUs:0n});
  });
  test.clock.advance(TimeDuration.fromMillis(1000));
  const timer=[...test.db.botSchedule.matchId.filter(matchId)][0]!;
  test.withReducerTx(TestAuth.internal(),ctx=>moduleExports.advanceBots(ctx,{arg:timer}));
  const order=test.db.attackOrder.shipId.find(ship.id);
  expect(order?.targetType).toBe("ship");
  expect(order?.targetId).toBe(intruder.id);
  expect([...test.db.matchMember.matchId.filter(matchId)]).toHaveLength(1);
});

it("Normal bot one-shot wakes at 1s then 3s, rejecting early or consumed schedule",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const host=auth("adaptive-bot-wake",2320n);
  test.withReducerTx(host,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}));
  const matchId=[...test.db.match.iter()][0]!.id;
  test.withReducerTx(host,ctx=>moduleExports.addBot(ctx,{matchId,difficulty:"normal"}));
  test.withReducerTx(host,ctx=>moduleExports.startMatch(ctx,{matchId}));
  const start=test.db.match.id.find(matchId)!.startedAtUs;
  const first=[...test.db.botSchedule.matchId.filter(matchId)][0]!;
  expect(first.scheduledAt.tag).toBe("Time");
  if(first.scheduledAt.tag!=="Time")throw Error("Expected one-shot");
  expect(first.scheduledAt.value.microsSinceUnixEpoch).toBe(start+1_000_000n);
  const tick=(arg:typeof first)=>test.withReducerTx(TestAuth.internal(),ctx=>moduleExports.advanceBots(ctx,{arg}));
  tick(first); // early must not consume or mutate
  expect(test.db.botSchedule.scheduledId.find(first.scheduledId)).toBeDefined();
  test.clock.advance(TimeDuration.fromMillis(1000));
  tick(first);
  const second=[...test.db.botSchedule.matchId.filter(matchId)][0]!;
  expect(second.scheduledId).not.toBe(first.scheduledId);
  expect(second.scheduledAt.tag).toBe("Time");
  if(second.scheduledAt.tag!=="Time")throw Error("Expected one-shot");
  expect(second.scheduledAt.value.microsSinceUnixEpoch).toBe(start+3_000_000n);
  test.clock.advance(TimeDuration.fromMillis(1000));
  tick(first);tick(second);
  expect([...test.db.botSchedule.matchId.filter(matchId)]).toEqual([second]);
  test.clock.advance(TimeDuration.fromMillis(1000));
  tick(second);
  const third=[...test.db.botSchedule.matchId.filter(matchId)][0]!;
  expect(third.scheduledAt.tag).toBe("Time");
  if(third.scheduledAt.tag!=="Time")throw Error("Expected one-shot");
  expect(third.scheduledAt.value.microsSinceUnixEpoch).toBe(start+5_000_000n);
});

it("finished own-world views close without deleting history and a fresh lobby remains usable",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const alice=auth("retention-host",991n),bob=auth("retention-guest",992n),eve=auth("retention-outsider",993n);
  test.withReducerTx(alice,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}));
  const oldId=[...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob,ctx=>moduleExports.joinMatch(ctx,{matchId:oldId}));
  const oldShip=[...test.db.ship.matchId.filter(oldId)].find(s=>s.ownerSlot===0)!;
  const ownViews=(who:typeof alice)=>[
    moduleExports.myShips(test.viewContext(who)),
    moduleExports.myStructures(test.viewContext(who)),
    moduleExports.myMaterialBalances(test.viewContext(who)),
  ];
  expect(ownViews(alice).map(rows=>rows.length)).toEqual([1,7,3]);
  test.withReducerTx(alice,ctx=>moduleExports.startMatch(ctx,{matchId:oldId}));
  expect(ownViews(alice).map(rows=>rows.length)).toEqual([1,7,3]);
  test.clock.advance(TimeDuration.fromMillis(720_000));
  const deadline=[...test.db.matchDeadline.matchId.filter(oldId)][0]!;
  test.withReducerTx(TestAuth.internal(),ctx=>moduleExports.finishMatchAtDeadline(ctx,{arg:deadline}));
  expect(ownViews(alice).map(rows=>rows.length)).toEqual([0,0,0]);
  expect(ownViews(bob).map(rows=>rows.length)).toEqual([0,0,0]);
  expect(test.db.ship.id.find(oldShip.id)).toBeDefined();
  expect([...test.db.structure.matchId.filter(oldId)]).toHaveLength(14);
  expect([...test.db.materialBalance.matchId.filter(oldId)]).toHaveLength(6);
  const standings=moduleExports.myCompletedStandings(test.viewContext(alice));
  expect(standings).toHaveLength(2);
  expect(moduleExports.myCompletedStandings(test.viewContext(eve))).toHaveLength(0);
  expect(test.runQuery(moduleExports.myMemberships(test.viewContext(alice)))).toHaveLength(1);
  expect(test.runQuery(moduleExports.myFactionStates(test.viewContext(alice)))).toHaveLength(1);
  test.withReducerTx(alice,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}));
  const nextId=[...test.db.match.iter()].find(row=>row.id!==oldId)!.id;
  const next=ownViews(alice);
  expect(next.map(rows=>rows.length)).toEqual([1,7,3]);
  expect(next.every(rows=>rows.every(row=>row.matchId===nextId))).toBe(true);
  expect(ownViews(eve).map(rows=>rows.length)).toEqual([0,0,0]);
  expect(moduleExports.myCompletedStandings(test.viewContext(alice))).toEqual(standings);
  expect(test.runQuery(moduleExports.myMemberships(test.viewContext(alice)))).toHaveLength(2);
});


it("separates open lobby discovery from member-only match metadata and durable history", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("discovery-host", 741n), bob = auth("discovery-guest", 742n), eve = auth("discovery-outsider", 743n);
  const discovery = () => moduleExports.publicLobbies(test.viewContext(eve));
  const mine = (who: typeof alice) => test.runQuery(moduleExports.myMatches(test.viewContext(who))) as Array<{ id: bigint; phase: string }>;
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const id = [...test.db.match.iter()][0]!.id;
  expect(discovery()).toEqual([{ id, maxSlots: 2, occupiedSlots: 1 }]);
  expect(mine(eve)).toEqual([]);
  expect(mine(alice).map(row => row.id)).toEqual([id]);
  test.withReducerTx(bob, ctx => moduleExports.joinMatch(ctx, { matchId: id }));
  expect(discovery()).toEqual([]);
  expect(mine(bob).map(row => row.id)).toEqual([id]);
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId: id }));
  expect(mine(alice)[0]?.phase).toBe("active");
  expect(mine(eve)).toEqual([]);
  test.clock.advance(TimeDuration.fromMillis(720_000));
  const deadline = [...test.db.matchDeadline.matchId.filter(id)][0]!;
  test.withReducerTx(TestAuth.internal(), ctx => moduleExports.finishMatchAtDeadline(ctx, { arg: deadline }));
  expect(mine(alice)[0]?.phase).toBe("finished");
  expect(mine(bob)[0]?.phase).toBe("finished");
  expect(mine(eve)).toEqual([]);
  expect(discovery()).toEqual([]);
  expect(moduleExports.myCompletedStandings(test.viewContext(alice))).toHaveLength(2);
  test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 4 }));
  const next = [...test.db.match.iter()].find(row => row.id !== id)!;
  expect(discovery()).toEqual([{ id: next.id, maxSlots: 4, occupiedSlots: 1 }]);
  expect(mine(alice).map(row => row.id).sort()).toEqual([id, next.id].sort());
  expect(mine(bob).map(row => row.id)).toEqual([id]);
  expect(mine(eve)).toEqual([]);
});


it("renews one lobby timer on meaningful mutations and rejects stale or early expiry", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const host = auth("expiry-host", 801n), guest = auth("expiry-guest", 802n), stranger = auth("expiry-stranger", 803n);
  const internal = TestAuth.internal();
  test.withReducerTx(host, ctx => moduleExports.createMatch(ctx, { maxSlots: 4 }));
  const id = [...test.db.match.iter()][0]!.id;
  const timer = () => test.db.lobbyExpiry.matchId.find(id)!;
  const first = timer();
  expect(first.deadlineUs - test.db.match.id.find(id)!.createdAt.microsSinceUnixEpoch)
    .toBe(BigInt(LOBBY_RULES.idleTimeoutMs) * 1000n);
  expect(() => test.withReducerTx(stranger, ctx => moduleExports.expireLobby(ctx, { arg: first }))).toThrow("internal-only");
  expect(() => test.withReducerTx(internal, ctx => moduleExports.expireLobby(ctx, { arg: first }))).toThrow("not elapsed");
  test.clock.advance(TimeDuration.fromMillis(1000));
  expect(() => test.withReducerTx(guest, ctx => moduleExports.addBot(ctx, { matchId: id, difficulty: "normal" }))).toThrow("Only the host");
  expect(timer()).toEqual(first);
  test.withReducerTx(guest, ctx => moduleExports.joinMatch(ctx, { matchId: id }));
  const joined = timer();
  expect(joined.scheduledId).not.toBe(first.scheduledId);
  expect(joined.deadlineUs).toBe(first.deadlineUs + 1_000_000n);
  test.clock.advance(TimeDuration.fromMillis(1000));
  test.withReducerTx(guest, ctx => moduleExports.joinMatch(ctx, { matchId: id }));
  expect(timer()).toEqual(joined);
  test.withReducerTx(host, ctx => moduleExports.addBot(ctx, { matchId: id, difficulty: "normal" }));
  const added = timer();
  expect(added.scheduledId).not.toBe(joined.scheduledId);
  test.withReducerTx(host, ctx => moduleExports.removeBot(ctx, { matchId: id, slot: 2 }));
  const renewed = timer();
  expect(renewed.scheduledId).not.toBe(added.scheduledId);
  expect(test.db.lobbyExpiry.count()).toBe(1n);
  test.clock.advance(TimeDuration.fromMillis(LOBBY_RULES.idleTimeoutMs - 2000));
  test.withReducerTx(internal, ctx => moduleExports.expireLobby(ctx, { arg: first }));
  expect(timer()).toEqual(renewed);
  expect(test.db.match.id.find(id)?.phase).toBe("lobby");
  test.clock.advance(TimeDuration.fromMillis(2000));
  expect(() => test.withReducerTx(stranger, ctx => moduleExports.joinMatch(ctx, { matchId: id }))).toThrow("Lobby expired");
  expect(() => test.withReducerTx(host, ctx => moduleExports.startMatch(ctx, { matchId: id }))).toThrow("Lobby expired");
  test.withReducerTx(internal, ctx => moduleExports.expireLobby(ctx, { arg: renewed }));
  test.withReducerTx(internal, ctx => moduleExports.expireLobby(ctx, { arg: renewed }));
  expect(test.db.match.id.find(id)?.phase).toBe("expired");
  expect(test.db.lobbyExpiry.count()).toBe(0n);
  expect(moduleExports.publicLobbies(test.viewContext(stranger))).toEqual([]);
  expect(moduleExports.myCompletedStandings(test.viewContext(host))).toEqual([]);
  expect(moduleExports.myShips(test.viewContext(host))).toEqual([]);
  expect(moduleExports.myStructures(test.viewContext(guest))).toEqual([]);
  expect(moduleExports.myMaterialBalances(test.viewContext(host))).toEqual([]);
  expect([...test.db.ship.matchId.filter(id)]).toHaveLength(2);
  expect([...test.db.matchMember.matchId.filter(id)]).toHaveLength(2);
});

it("host cancellation and starting a lobby disarm only their own timers", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const host = auth("cancel-host", 811n), guest = auth("cancel-guest", 812n), internal = TestAuth.internal();
  const create = () => {
    test.withReducerTx(host, ctx => moduleExports.createMatch(ctx, { maxSlots: 4 }));
    return [...test.db.match.iter()].at(-1)!.id;
  };
  const cancelled = create(), active = create(), idle = create();
  test.withReducerTx(guest, ctx => moduleExports.joinMatch(ctx, { matchId: cancelled }));
  const cancelTimer = test.db.lobbyExpiry.matchId.find(cancelled)!;
  expect(() => test.withReducerTx(guest, ctx => moduleExports.cancelLobby(ctx, { matchId: cancelled }))).toThrow("Lobby unavailable");
  test.withReducerTx(host, ctx => moduleExports.cancelLobby(ctx, { matchId: cancelled }));
  test.withReducerTx(host, ctx => moduleExports.cancelLobby(ctx, { matchId: cancelled }));
  expect(test.db.match.id.find(cancelled)?.phase).toBe("cancelled");
  expect(test.db.lobbyExpiry.matchId.find(cancelled)).toBeNull();
  test.withReducerTx(guest, ctx => moduleExports.joinMatch(ctx, { matchId: active }));
  const startTimer = test.db.lobbyExpiry.matchId.find(active)!;
  test.withReducerTx(host, ctx => moduleExports.startMatch(ctx, { matchId: active }));
  expect(test.db.lobbyExpiry.matchId.find(active)).toBeNull();
  expect(() => test.withReducerTx(host, ctx => moduleExports.cancelLobby(ctx, { matchId: active }))).toThrow("Lobby unavailable");
  expect(test.db.lobbyExpiry.matchId.find(idle)).not.toBeNull();
  test.clock.advance(TimeDuration.fromMillis(LOBBY_RULES.idleTimeoutMs));
  for (const arg of [cancelTimer, startTimer]) test.withReducerTx(internal, ctx => moduleExports.expireLobby(ctx, { arg }));
  expect(test.db.match.id.find(active)?.phase).toBe("active");
  expect(test.db.match.id.find(cancelled)?.phase).toBe("cancelled");
  expect(test.db.match.id.find(idle)?.phase).toBe("lobby");
  expect(test.db.matchDeadline.count()).toBe(1n);
  expect(test.db.lobbyExpiry.count()).toBe(1n);
  expect(moduleExports.myCompletedStandings(test.viewContext(host))).toEqual([]);
  expect(() => test.withReducerTx(guest, ctx => moduleExports.joinMatch(ctx, { matchId: cancelled }))).toThrow("Lobby unavailable");
});


it("supports four total human/bot factions and preserves existing engine-size lobbies",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const host=auth("cap-host",1801n),guest=auth("cap-guest",1802n),outsider=auth("cap-outsider",1803n);
  test.withReducerTx(host,ctx=>moduleExports.createMatch(ctx,{maxSlots:MATCH_CAPACITY.publicMaxSlots}));
  const id=[...test.db.match.iter()][0]!.id;
  test.withReducerTx(guest,ctx=>moduleExports.joinMatch(ctx,{matchId:id}));
  for(let i=0;i<2;i++)test.withReducerTx(host,ctx=>moduleExports.addBot(ctx,{matchId:id,difficulty:"normal"}));
  expect([...test.db.factionState.matchId.filter(id)]).toHaveLength(4);
  expect(()=>test.withReducerTx(outsider,ctx=>moduleExports.joinMatch(ctx,{matchId:id}))).toThrow();
  expect(()=>test.withReducerTx(host,ctx=>moduleExports.addBot(ctx,{matchId:id,difficulty:"normal"}))).toThrow();
  test.withReducerTx(host,ctx=>moduleExports.startMatch(ctx,{matchId:id}));
  expect(test.db.match.id.find(id)?.phase).toBe("active");
  test.withReducerTx(host,ctx=>createEngineMatch(ctx,MATCH_CAPACITY.engineMaxSlots));
  const legacy=[...test.db.match.iter()].find(row=>row.id!==id)!;
  test.withReducerTx(guest,ctx=>moduleExports.joinMatch(ctx,{matchId:legacy.id}));
  test.withReducerTx(host,ctx=>moduleExports.startMatch(ctx,{matchId:legacy.id}));
  expect(test.db.match.id.find(legacy.id)?.maxSlots).toBe(8);
});
