import { test } from "node:test";
import assert from "node:assert/strict";
import { UI_SOUNDS, SOUND_LIMITS, canPlaySound, clampVolume, isUiSound } from "../src/ui-playground/sound-recipes.ts";

test("original cue recipes are short, bounded and known",()=>{
  assert.equal(Object.keys(UI_SOUNDS).length,12);
  for(const [cue,parts] of Object.entries(UI_SOUNDS)){
    assert.equal(isUiSound(cue),true);
    assert.ok(parts.length>0 && parts.length<=3);
    for(const p of parts){
      assert.ok(p.duration>0 && p.duration<=.20);
      assert.ok(p.offset>=0 && p.offset+p.duration<=.40);
      assert.ok(p.gain>0 && p.gain<=.30);
      assert.ok(p.from>=20 && p.to>=20);
    }
  }
  assert.equal(isUiSound("constructor"),false);
  assert.equal(isUiSound(undefined),false);
});
test("volume and cooldown gates bound rapid feedback",()=>{
  assert.equal(clampVolume(-1),0);
  assert.equal(clampVolume(2),1);
  assert.equal(clampVolume(NaN),0);
  assert.equal(canPlaySound(200,100,0,0),true);
  assert.equal(canPlaySound(120,100,0,0),false);
  assert.equal(canPlaySound(200,100,150,0),false);
  assert.equal(canPlaySound(200,0,0,SOUND_LIMITS.maxVoices),false);
});
