import {describe,it,expect} from "vitest";
import {rememberSkirmish,rematchDifficulty,skirmishPreferenceKey} from "../src/network/skirmish-preferences";
const storage=()=>{const data=new Map<string,string>();return {getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>{data.set(key,value)}}};
describe("local exact-match rematch preference",()=>{
  it("remembers difficulty across reads without mixing matches, identities or servers",()=>{
    const s=storage(),key=skirmishPreferenceKey("a","db","p");
    rememberSkirmish(s,key,10n,"hard");rememberSkirmish(s,key,11n,"easy");
    expect(rematchDifficulty(s,key,10n)).toBe("hard");
    expect(rematchDifficulty(s,key,11n)).toBe("easy");
    expect(rematchDifficulty(s,key,12n)).toBe("normal");
    expect(rematchDifficulty(s,skirmishPreferenceKey("a","db","other"),10n)).toBe("normal");
    expect(rematchDifficulty(s,skirmishPreferenceKey("b","db","p"),10n)).toBe("normal");
  });
  it("bounds history, tolerates corrupted/unavailable storage, replaces same match",()=>{
    const s=storage(),key="k";
    s.setItem(key,"broken");expect(rematchDifficulty(s,key,1n)).toBe("normal");
    for(let i=0;i<40;i++)rememberSkirmish(s,key,BigInt(i),"hard");
    expect(JSON.parse(s.getItem(key)!).length).toBe(32);
    expect(rematchDifficulty(s,key,0n)).toBe("normal");
    rememberSkirmish(s,key,39n,"easy");expect(rematchDifficulty(s,key,39n)).toBe("easy");
    expect(JSON.parse(s.getItem(key)!).length).toBe(32);
    const unavailable={getItem:()=>{throw Error("denied")},setItem:()=>{throw Error("denied")}};
    rememberSkirmish(unavailable,key,1n,"hard");expect(rematchDifficulty(unavailable,key,1n)).toBe("normal");
  });
});
