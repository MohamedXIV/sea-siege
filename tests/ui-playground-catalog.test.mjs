import { test } from "node:test";
import assert from "node:assert/strict";
import { makeCatalog, categories, filterCatalog, capabilities } from "../src/ui-playground/catalog.ts";

test("catalog stress fixtures remain isolated and uniquely identified", () => {
  const live = makeCatalog(false), stress = makeCatalog(true);
  assert.equal(live.length, 8);
  assert.equal(stress.length, 78);
  assert.equal(new Set(stress.map(item => item.id)).size, 78);
  assert.equal(stress.filter(item => item.demo && item.kind === "building").length, 40);
  assert.equal(stress.filter(item => item.demo && item.kind === "ship").length, 30);
  assert.equal(makeCatalog(false).some(item => item.demo), false);
});
test("category and text filters compose without crossing entity kinds", () => {
  const entries = makeCatalog(true);
  assert.ok(categories(entries, "building").includes("Defense"));
  assert.ok(!categories(entries, "ship").includes("Defense"));
  const matches = filterCatalog(entries, "building", "Defense", " cannon ");
  assert.ok(matches.length > 1);
  assert.ok(matches.every(item => item.kind === "building" && item.category === "Defense"));
  assert.equal(filterCatalog(entries, "ship", "All", "impossible-name").length, 0);
});
test("selection-specific command metadata stays contextual", () => {
  assert.deepEqual(capabilities.none.map(c => c.id), ["build"]);
  assert.ok(capabilities.scout.some(c => c.id === "harvest"));
  assert.ok(!capabilities.fleet.some(c => c.id === "harvest"));
  assert.ok(capabilities.shipyard.some(c => c.id === "production"));
});
