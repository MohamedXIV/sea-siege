import test from "node:test";
import assert from "node:assert/strict";
import { buildObjectCatalog, shipCatalogEntry, structureCatalogEntry } from "../src/game/content/object-catalog.ts";
import { ECONOMY_RULES } from "../spacetimedb/src/sim/economy.ts";
import { CONSTRUCTION_RULES } from "../spacetimedb/src/sim/construction.ts";
import { COMBAT_RULES } from "../spacetimedb/src/sim/combat.ts";
import { RESOURCE_RECIPES } from "../spacetimedb/src/sim/materials.ts";

test("catalog covers exactly every existing authoritative ship and structure", () => {
  const entries = buildObjectCatalog();
  const expected = [...Object.keys(ECONOMY_RULES.ships).map(id => "ship:" + id),
    ...Object.keys(CONSTRUCTION_RULES.definitions).map(id => "structure:" + id)];
  assert.deepEqual(entries.map(e => e.id).sort(), expected.sort());
  assert.equal(new Set(entries.map(e => e.art.id)).size, entries.length);
  assert.ok(entries.every(e => e.art.status === "legacy" && e.art.assetRevision === null && e.art.nativeSourcePath === null));
});

test("ship stats derive from current rules and absent harvest is explicit", () => {
  for (const [id, def] of Object.entries(ECONOMY_RULES.ships)) {
    const e = shipCatalogEntry(id);
    assert.equal(e.stats.hp, def.hp);
    assert.equal(e.stats.cost, def.cost);
    assert.equal(e.stats.recipe.iron, def.cost);
    assert.equal(e.geometry.collisionRadiusCells, def.radius);
    assert.equal(e.stats.weapon.damage, COMBAT_RULES.weapons[id].damage);
    assert.equal(e.capabilities.harvest, def.harvestPerSecond > 0);
    assert.equal(e.geometry.footprintCells, null);
  }
  assert.equal(shipCatalogEntry("siege").capabilities.harvest, false);
});

test("structure geometry, costs and weapons follow authority; HQ is not a purchase", () => {
  for (const [id, def] of Object.entries(CONSTRUCTION_RULES.definitions)) {
    const e = structureCatalogEntry(id);
    assert.deepEqual(e.geometry.footprintCells, {w: def.width, h: def.height});
    assert.equal(e.stats.hp, def.hp);
    assert.equal(e.stats.armor, COMBAT_RULES.structureArmor[id]);
    assert.equal(e.capabilities.requiresConnectedPlatform, def.channel === "superstructure");
    assert.deepEqual(e.stats.recipe, RESOURCE_RECIPES[id] ?? null);
    assert.equal(e.stats.weapon !== null, id === "cannon");
  }
  assert.equal(structureCatalogEntry("command_core").capabilities.playerBuildable, false);
  assert.equal(structureCatalogEntry("command_core").stats.recipe, null);
  assert.deepEqual(structureCatalogEntry("shipyard").capabilities.produces, Object.keys(ECONOMY_RULES.ships).map(id => "ship:" + id));
});
