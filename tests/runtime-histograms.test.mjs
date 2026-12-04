import {test} from "node:test";
import assert from "node:assert/strict";
import {summarizeRuntimeHistograms} from "../scripts/runtime-histograms.mjs";
const n="spacetime_scheduled_function_delay_seconds";
const h=(a,b,c,s)=>`${n}_bucket{db="a",function="advanceBots",le="0.01"} ${a}
${n}_bucket{db="a",function="advanceBots",le="0.1"} ${b}
${n}_bucket{db="a",function="advanceBots",le="+Inf"} ${c}
${n}_count{db="a",function="advanceBots"} ${c}
${n}_sum{db="a",function="advanceBots"} ${s}`;
test("histogram delta reports bucket upper bound, not fabricated percentile",()=>{
 const result=summarizeRuntimeHistograms(h(10,10,10,.05),h(28,29,30,.45));
 assert.deepEqual(result,[{family:n,name:"advanceBots",count:20,meanMs:20,p95UpperMs:100,p99UpperMs:null,over100ms:1}]);
});
test("new series accepted; missing and reset series rejected",()=>{
 assert.equal(summarizeRuntimeHistograms("",h(1,1,1,.005))[0].count,1);
 assert.throws(()=>summarizeRuntimeHistograms(h(10,10,10,.05),""),/disappeared/);
 assert.throws(()=>summarizeRuntimeHistograms(h(10,10,10,.05),h(1,1,1,.005)),/reset/);
 assert.throws(()=>summarizeRuntimeHistograms("",h(2,1,3,.5)),/Inconsistent/);
});
