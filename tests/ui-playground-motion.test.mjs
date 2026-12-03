import { test } from "node:test";
import assert from "node:assert/strict";
import { MOTION_TOKENS, motionVariables } from "../src/ui-playground/motion-tokens.ts";

test("motion tokens stay bounded for rapid input and serialize consistently", () => {
  const variables = motionVariables();
  for (const [key, value] of Object.entries(MOTION_TOKENS)) {
    if (key === "ease") assert.equal(variables["--ss-motion-ease"], value);
    else {
      assert.equal(typeof value, "number");
      assert.ok(value > 0 && value <= 250);
      assert.equal(variables["--ss-motion-"+key], value+"ms");
    }
  }
  assert.ok(MOTION_TOKENS.close <= MOTION_TOKENS.open);
});
