import {describe,it,expect} from "vitest";
import {AI_DIFFICULTIES,DEFAULT_AI_DIFFICULTY,isBotDifficulty} from "../src/network/skirmish-options";
import {BOT_RULES} from "../spacetimedb/src/sim/bot-policy";
describe("skirmish difficulty choices",()=>{
  it("offers exactly the authoritative difficulty keys and preserves Normal as default",()=>{
    expect(AI_DIFFICULTIES.map(d=>d.id).sort()).toEqual(Object.keys(BOT_RULES.difficulties).sort());
    expect(DEFAULT_AI_DIFFICULTY).toBe("normal");
    for(const option of AI_DIFFICULTIES)expect(isBotDifficulty(option.id)).toBe(true);
    for(const invalid of ["","NORMAL","cheat","__proto__","constructor"])expect(isBotDifficulty(invalid)).toBe(false);
  });
});
