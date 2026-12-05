import test from "node:test";
import assert from "node:assert/strict";
import { weaponPresentation, muzzlePoint, recoilDistance } from "../src/game/vfx/weapon-presentation.ts";

test("muzzle follows the visible barrel length and cardinal headings", () => {
  const p = weaponPresentation("gunboat");
  assert.deepEqual(muzzlePoint(100, 200, 0, p), { x: 114, y: 200 });
  const south = muzzlePoint(100, 200, Math.PI / 2, p);
  assert.ok(Math.abs(south.x - 100) < 1e-9);
  assert.ok(Math.abs(south.y - 214) < 1e-9);
  const west = muzzlePoint(100, 200, Math.PI, p);
  assert.ok(Math.abs(west.x - 86) < 1e-9);
  assert.ok(Math.abs(west.y - 200) < 1e-9);
});

test("recoil is bounded, independent of frame rate, and recovers exactly", () => {
  for (const kind of ["scout", "gunboat", "siege", "cannon"]) {
    const p = weaponPresentation(kind);
    assert.equal(recoilDistance(p, 0), p.recoilPx);
    assert.ok(recoilDistance(p, p.recoveryMs / 2) < p.recoilPx);
    assert.ok(recoilDistance(p, p.recoveryMs / 2) > 0);
    assert.equal(recoilDistance(p, p.recoveryMs), 0);
    assert.equal(recoilDistance(p, -1), 0);
    assert.equal(recoilDistance(p, Infinity), 0);
    assert.equal(recoilDistance(p, NaN), 0);
  }
  assert.ok(weaponPresentation("siege").recoilPx > weaponPresentation("gunboat").recoilPx);
  assert.ok(weaponPresentation("gunboat").recoilPx > weaponPresentation("scout").recoilPx);
});
