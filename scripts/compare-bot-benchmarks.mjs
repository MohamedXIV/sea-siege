/** Paired exact-commit A/B check. Any non-timing output difference fails
 * the optimization gate. This is aggregate equivalence, not trajectory proof. */
import {readFileSync,writeFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
const [beforePath,afterPath,outPath]=process.argv.slice(2);
const before=JSON.parse(readFileSync(beforePath,'utf8'));
const after=JSON.parse(readFileSync(afterPath,'utf8'));
if(before.seed!==after.seed||before.matches.length!==6||after.matches.length!==6)
 throw Error('Incomplete or mismatched paired benchmark');
const nonTiming=record=>Object.fromEntries(Object.entries(record)
 .filter(([key])=>!['wallMs','botP95Ms','botMaxMs','reducerTiming'].includes(key))
 .map(([key,value])=>[key,key==='calls'?Object.fromEntries(Object.entries(value)
  .filter(([name])=>name!=='bots'&&name!=='combat')):value]));
const pairs=after.matches.map(candidate=>{
 const baseline=before.matches.find(row=>row.benchmark===candidate.benchmark);
 if(!baseline)throw Error('Missing baseline: '+candidate.benchmark);
 const a=nonTiming(baseline),b=nonTiming(candidate);
 const differences=[...new Set([...Object.keys(a),...Object.keys(b)])]
  .filter(key=>!isDeepStrictEqual(a[key],b[key]));
 // Only explicitly optimized clocks may reduce call counts.
 for(const name of ['bots','combat']){
   if(!Number.isSafeInteger(candidate.calls[name])||candidate.calls[name]<0||
       candidate.calls[name]>baseline.calls[name])
     differences.push('calls.'+name+' increased or invalid');
 }
 return {match:candidate.benchmark,differences,baselineBotCalls:baseline.calls.bots,
  candidateBotCalls:candidate.calls.bots,baselineCombatCalls:baseline.calls.combat,
  candidateCombatCalls:candidate.calls.combat};
});
const totals=matches=>{
 const sums={};
 for(const row of matches)for(const [name,timing] of Object.entries(row.reducerTiming))
   sums[name]=(sums[name]??0)+timing.totalMs;
 return sums;
};
const baseline=totals(before.matches),candidate=totals(after.matches);
const result={seed:before.seed,pairs,baseline,candidate,
 baselineTotalMs:Object.values(baseline).reduce((s,v)=>s+v,0),
 candidateTotalMs:Object.values(candidate).reduce((s,v)=>s+v,0)};
writeFileSync(outPath,JSON.stringify(result,null,2)+'\n');
console.log('BOT_AB '+JSON.stringify(result));
console.log('\n## Same-runner comparison — seed '+before.seed);
console.log('| Reducer | Baseline ms | Candidate ms | Change |');
console.log('|---|---:|---:|---:|');
for(const name of Object.keys(baseline)){
 const a=baseline[name],b=candidate[name];
 console.log('| '+[name,a.toFixed(2),b.toFixed(2),a?((b/a-1)*100).toFixed(1)+'%':'n/a'].join(' | ')+' |');
}
const failures=pairs.filter(row=>row.differences.length);
console.log('\nMatching gameplay/non-optimized-call records: '+(pairs.length-failures.length)+'/6.');
console.log('Bot calls: '+pairs.reduce((n,p)=>n+p.baselineBotCalls,0)+' → '+pairs.reduce((n,p)=>n+p.candidateBotCalls,0));
console.log('Combat calls: '+pairs.reduce((n,p)=>n+p.baselineCombatCalls,0)+' → '+pairs.reduce((n,p)=>n+p.candidateCombatCalls,0));
console.log('Same runner, sequential suites; order/thermal/JIT noise remain. Not Maincloud billing.');
if(failures.length)throw Error('Gameplay aggregate differences: '+JSON.stringify(failures));
