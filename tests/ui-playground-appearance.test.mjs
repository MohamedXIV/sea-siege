import {test} from "node:test";
import assert from "node:assert/strict";
import {MATERIAL_PRESETS,TYPE_PRESETS,ICON_TREATMENTS,DEFAULT_APPEARANCE,normalizeWear,appearanceVariables} from "../src/ui-playground/appearance.ts";
test("appearance options are unique and defaults exist",()=>{
  assert.equal(new Set(MATERIAL_PRESETS.map(x=>x.id)).size,4);
  assert.equal(new Set(TYPE_PRESETS.map(x=>x.id)).size,3);
  assert.ok(MATERIAL_PRESETS.some(x=>x.id===DEFAULT_APPEARANCE.material));
  assert.ok(TYPE_PRESETS.some(x=>x.id===DEFAULT_APPEARANCE.typeface));
});
test("wear is bounded and represented as a CSS fraction",()=>{
  assert.equal(normalizeWear(-10),0);
  assert.equal(normalizeWear(120),100);
  assert.equal(normalizeWear(NaN),DEFAULT_APPEARANCE.wear);
  assert.deepEqual(appearanceVariables(80),{"--ss-wear":.8});
});
test("icon treatments are unique and painted is the experimental default",()=>{
  assert.deepEqual(ICON_TREATMENTS.map(x=>x.id),["hybrid","engraved","painted"]);
  assert.equal(DEFAULT_APPEARANCE.iconTreatment,"painted");
});
