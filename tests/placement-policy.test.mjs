import test from "node:test";
import assert from "node:assert/strict";
import {resolvePlacements} from "../spacetimedb/src/sim/placement-policy.ts";
const alive=(slot,score5=100n)=>({slot,eliminated:false,coreHp:10,score5});
const dead=(slot,score5=999999n)=>({slot,eliminated:true,coreHp:0,score5});
const event=(slot,batch,observedAtUs=BigInt(batch)*10n)=>({slot,batch,observedAtUs});
const place=(rows,events,reason,winner)=>resolvePlacements(rows,events,reason,winner,0n,100n);
const entries=(...pairs)=>pairs.map(([slot,rank])=>({slot,rank}));

test("survivors outrank eliminated factions; later batch wins regardless of resource score",()=>{
  const result=place([dead(0),dead(1),alive(2),dead(3)],[event(0,1),event(1,2),event(3,3)],"domination",2);
  assert.deepEqual(result,{complete:true,reason:"",entries:entries([2,1],[3,2],[1,3],[0,4])});
});
test("simultaneous elimination shares competition rank, separate same-time batches do not",()=>{
  const result=place([alive(0),dead(1),dead(2),dead(3)],[event(1,1,10n),event(2,1,10n),event(3,2,10n)],"domination",0);
  assert.deepEqual(result.entries,entries([0,1],[3,2],[1,3],[2,3]));
});
test("mutual destruction final batch ties first, earlier eliminated below",()=>{
  assert.deepEqual(place([dead(0),dead(1),dead(2),dead(3)],[event(0,1),event(1,2),event(2,2),event(3,1)],"mutual_destruction",-1).entries,entries([1,1],[2,1],[0,3],[3,3]));
});
test("time-limit ties share rank even when existing casual winner has lower slot",()=>{
  const rows=[alive(3,50n),dead(1),alive(2,100n),alive(0,100n)];
  const result=place(rows,[event(1,1)],"time_limit",0);
  assert.deepEqual(result.entries,entries([0,1],[2,1],[3,3],[1,4]));
  assert.deepEqual(result,place([...rows].reverse(),[event(1,1)],"time_limit",2));
});
test("legacy missing, invalid or inconsistent evidence never produces fabricated ranks",()=>{
  const rows=[alive(0),dead(1),dead(2)];
  assert.equal(place(rows,[event(1,1)],"domination",0).reason,"missing-elimination-evidence");
  for(const ev of [[event(1,1),event(1,2),event(2,2)],[event(0,1),event(1,1),event(2,2)],[event(1,2),event(2,3)],[event(1,1,20n),event(2,1,21n)],[event(1,1,20n),event(2,2,10n)],[event(1,1,-1n),event(2,2)]]){
    const r=place(rows,ev,"domination",0);assert.equal(r.complete,false);assert.deepEqual(r.entries,[]);
  }
  assert.equal(place(rows,[event(1,1),event(2,2)],"domination",1).complete,false);
  assert.equal(place([alive(0,100n),alive(1,50n)],[],"time_limit",1).complete,false);
});
test("internal eight-faction capacity and all-survivor equal score tie",()=>{
  const rows=Array.from({length:8},(_,slot)=>alive(slot));
  const r=place(rows,[],"time_limit",0);
  assert.equal(r.complete,true);assert.equal(r.entries.length,8);assert.ok(r.entries.every(x=>x.rank===1));
  assert.equal(place([...rows,alive(8)],[],"time_limit",0).complete,false);
});
