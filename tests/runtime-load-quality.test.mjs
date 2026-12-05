import {test} from "node:test";
import assert from "node:assert/strict";
import {assessBusyLoad} from "../scripts/runtime-load-quality.mjs";
const row=(name,count,p95UpperMs,over100ms)=>({family:"spacetime_scheduled_function_delay_seconds",name,count,meanMs:2,p95UpperMs,over100ms});
test("five-match measured busy workload stays within provisional quality budget",()=>{
 const r=assessBusyLoad([row("advance_match_simulation",2906,5,0),row("advance_combat",2923,5,0),row("advance_economy",300,5,0)],5,60010);
 assert.equal(r.status,"within-budget");
 assert.ok(r.clocks.advance_match_simulation.hz>9.6);
});
test("twenty-match workload is degraded despite continued gameplay",()=>{
 const r=assessBusyLoad([row("advance_match_simulation",4026,500,3944),row("advance_combat",4050,500,3974),row("advance_economy",999,500,980)],20,60016);
 assert.equal(r.status,"degraded");
 assert.equal(r.issues.length,9);
});
test("missing histograms are never silently healthy",()=>{
 assert.equal(assessBusyLoad([],1,60000).status,"degraded");
 assert.throws(()=>assessBusyLoad([],0,60000),/Invalid/);
});
