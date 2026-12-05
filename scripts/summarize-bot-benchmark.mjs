/** Parse exact-head benchmark output into durable machine-readable evidence.
 * A missing match is a failed benchmark, never a zero or fabricated win.
 */
import {readFileSync,writeFileSync} from 'node:fs';
const [input,output,seedText]=process.argv.slice(2);
const seed=Number(seedText);
const expected=new Map([
 ['easy-normal',['easy','normal']],['normal-easy',['normal','easy']],
 ['normal-hard',['normal','hard']],['hard-normal',['hard','normal']],
 ['hard-hard',['hard','hard']],['mixed-eight',null],
]);
const rows=[];
for(const line of readFileSync(input,'utf8').split(/\r?\n/)){
 const marker=line.indexOf('BOT_SOAK {');
 if(marker<0)continue;
 const record=JSON.parse(line.slice(marker+'BOT_SOAK '.length).trim());
 if(record.benchmark!==undefined)rows.push(record);
}
if(rows.length!==expected.size)throw Error('Expected 6 completed benchmark records; got '+rows.length);
for(const row of rows){
 if(!expected.has(row.benchmark)||row.seed!==seed||row.phase!=='finished'||!row.botOnly||
    row.roster.length!==row.slots||row.standings.length!==row.slots||
    row.fleet.length!==row.slots)throw Error('Invalid benchmark record '+row.benchmark);
 const roster=expected.get(row.benchmark);
 if(roster&&JSON.stringify(row.roster.map(r=>r.difficulty))!==JSON.stringify(roster))
   throw Error('Incorrect paired roster');
 if(!roster&&(row.slots!==8||row.roster.some(r=>r.difficulty==='human')))
   throw Error('Incorrect eight-bot roster');
 expected.delete(row.benchmark);
}
writeFileSync(output,JSON.stringify({seed,matches:rows},null,2)+'\n');
console.log('## Bot benchmark — seed '+seed);
console.log('| Match | Winner (slot) | End | Sim s | Calls | Bot p95 ms | Motion p95 ms | Combat p95 ms |');
console.log('|---|---|---|---:|---:|---:|---:|---:|');
for(const row of rows){
 const winner=row.roster.find(r=>r.slot===row.winner);
 const calls=Object.values(row.calls).reduce((s,n)=>s+n,0);
 console.log('| '+[row.benchmark,winner?winner.difficulty+' ('+winner.slot+')':'draw',
  row.reason,(row.simulatedMs/1000).toFixed(1),calls,row.reducerTiming.bots.p95Ms.toFixed(2),
  row.reducerTiming.motion.p95Ms.toFixed(2),row.reducerTiming.combat.p95Ms.toFixed(2)].join(' | ')+' |');
}
console.log('\nOfficial in-memory module harness only; not Maincloud billing or live scheduling evidence.');
