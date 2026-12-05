import test from "node:test";
import assert from "node:assert/strict";
import {selectSkillMatchCandidate,skillRadius,SKILL_MATCHMAKING_CANDIDATE as rules} from "../spacetimedb/src/sim/skill-matchmaking-candidate.ts";
import {ratingScopeKey} from "../spacetimedb/src/sim/rating-ledger-policy.ts";
import {ticketExpiryDeadlineUs,validateMatchmakingRequest} from "../spacetimedb/src/sim/matchmaking-policy.ts";
const sec=n=>BigInt(n)*1_000_000n;
const season="pilot",scopeKey=ratingScopeKey(season),now=sec(120);
const ticket=(n,points=1500,age=0,minSlots=2,maxSlots=4,extra={})=>{
  const createdAtUs=now-sec(age);
  return {id:BigInt(n),accountId:BigInt(n),identityKey:"identity-"+n,scopeKey,rating:points*100,
    minSlots,maxSlots,createdAtUs,expiresAtUs:ticketExpiryDeadlineUs(createdAtUs),busy:false,...extra};
};
const pick=(rows,blocked=[],budget=rules.maxSearchSteps)=>selectSkillMatchCandidate(rows,season,now,blocked,budget);
const ids=result=>result.kind==="matched"?result.group.map(t=>Number(t.id)):null;

test("candidate radii expand at exact thresholds and never exceed hard cap",()=>{
  for(const [seconds,expected] of [[0,100],[14,100],[15,150],[29,150],[30,250],[59,250],[60,400],[120,400]])
    assert.equal(skillRadius(sec(seconds),0n),expected*100);
  assert.equal(skillRadius(sec(15)-1n,0n),10000);
  assert.throws(()=>skillRadius(0n,1n),RangeError);
});
test("mutual tolerance protects new arrivals and rejects extreme FFA opponents",()=>{
  assert.equal(pick([ticket(1,1500,60),ticket(2,1750,0)]).kind,"waiting");
  assert.deepEqual(ids(pick([ticket(1,1500,60),ticket(2,1750,30)])),[1,2]);
  const extreme=[ticket(1,1500,60,3,3),ticket(2,1150,60,3,3),ticket(3,1850,60,3,3)];
  assert.equal(pick(extreme).kind,"waiting");
  assert.equal(pick([ticket(1,1500,120),ticket(2,1901,120)]).kind,"waiting");
});
test("oldest feasible anchor, largest compatible size, FIFO tie order; inputs immutable",()=>{
  const rows=[ticket(4,1500,10),ticket(3,1500,10),ticket(1,1500,30),ticket(2,1500,20)];
  const before=structuredClone(rows);
  assert.deepEqual(ids(pick(rows)),[1,2,3,4]);
  assert.deepEqual(ids(pick([...rows].reverse())),[1,2,3,4]);
  assert.deepEqual(rows,before);
  assert.deepEqual(ids(pick([ticket(1,2300,60),...rows.filter(t=>t.id!==1n)])),[2,3,4]);
});
test("all size preferences and pair exclusions apply; backtracks past incompatible greedy choice",()=>{
  const rows=[ticket(1,1500,40,3,3),ticket(2,1500,30,3,3),ticket(3,1500,20,3,3),ticket(4,1500,10,3,3)];
  assert.deepEqual(ids(pick(rows,[{a:2n,b:3n},{a:2n,b:4n}])),[1,3,4]);
  assert.equal(pick(rows.slice(0,2)).kind,"waiting");
  assert.deepEqual(ids(pick([ticket(1,1500,30,4,4),ticket(2,1500,20,2,2),ticket(3,1500,10,2,2)])),[2,3]);
});
test("busy/unsettled and expired tickets excluded; no future wake for empty or final-band queue",()=>{
  const expired={...ticket(1),createdAtUs:0n,expiresAtUs:ticketExpiryDeadlineUs(0n)};
  const result=selectSkillMatchCandidate([expired],season,sec(300));
  assert.equal(result.kind,"waiting");assert.equal(result.nextExpansionAtUs,null);
  assert.deepEqual(ids(pick([ticket(1,1500,60,2,4,{busy:true}),ticket(2),ticket(3)])),[2,3]);
  for(const rows of [[],[ticket(1)],[ticket(1,1500,60),ticket(2,2000,60)]])
    assert.equal(pick(rows).nextExpansionAtUs,null);
  const waiting=pick([ticket(1,1500,60),ticket(2,1750,10)]);
  assert.equal(waiting.kind,"waiting");assert.equal(waiting.nextExpansionAtUs,now+sec(5));
  assert.equal(pick([ticket(1),ticket(2)],[{a:2n,b:1n}]).nextExpansionAtUs,null);
});
test("scope, malformed clocks/ratings/slots and duplicate live identity/account fail closed",()=>{
  const a=ticket(1),b=ticket(2);
  for(const changed of [{...b,scopeKey:ratingScopeKey("other")},{...b,accountId:1n},{...b,identityKey:a.identityKey},
    {...b,id:1n},{...b,rating:NaN},{...b,minSlots:1},{...b,maxSlots:5},{...b,createdAtUs:now+1n},{...b,expiresAtUs:now},
    {...b,busy:undefined},{...b,accountId:0n}])assert.throws(()=>pick([a,changed]),RangeError);
  assert.throws(()=>pick([a,b],[{a:1n,b:1n}]),RangeError);
  assert.throws(()=>pick(Array.from({length:65},(_,i)=>ticket(i+1))),RangeError);
});
test("exhaustion explicitly distinct from no match, with hard bounded work",()=>{
  const rows=Array.from({length:64},(_,i)=>ticket(i+1,1500,0,4,4));
  const r=pick(rows,[],2);
  assert.equal(r.kind,"budget_exhausted");assert.equal(r.searchSteps,2);assert.equal(r.pairChecks,2016);
  assert.deepEqual(ids(pick(rows)),[1,2,3,4]);
  assert.equal(validateMatchmakingRequest("ranked",2,4).ok,false);
});
test("seeded oracle agrees on complete small queues, including exclusions and mixed age/size",()=>{
  let seed=4271;const next=()=>seed=(Math.imul(seed,1664525)+1013904223)>>>0;
  for(let trial=0;trial<300;trial++){
    const rows=Array.from({length:2+next()%7},(_,i)=>{const min=2+next()%3;return ticket(i+1,1100+next()%801,next()%121,min,min+next()%(5-min),{busy:next()%7===0})});
    const blocked=[];for(let i=0;i<rows.length;i++)for(let j=i+1;j<rows.length;j++)if(next()%9===0)blocked.push({a:rows[i].accountId,b:rows[j].accountId});
    const live=rows.filter(t=>!t.busy).sort((a,b)=>a.createdAtUs<b.createdAtUs?-1:a.createdAtUs>b.createdAtUs?1:a.id<b.id?-1:1);
    const valid=[];
    for(let mask=1;mask<2**live.length;mask++){
      const indexes=live.map((_,i)=>i).filter(i=>mask&(1<<i)),n=indexes.length;
      if(n<2||n>4||indexes.some(i=>live[i].minSlots>n||live[i].maxSlots<n))continue;
      if(indexes.some((i,k)=>indexes.slice(k+1).some(j=>{
        const a=live[i],b=live[j];
        return Math.abs(a.rating-b.rating)>Math.min(skillRadius(now,a.createdAtUs),skillRadius(now,b.createdAtUs))||
          blocked.some(p=>p.a===a.accountId&&p.b===b.accountId||p.a===b.accountId&&p.b===a.accountId);
      })))continue;
      valid.push(indexes);
    }
    valid.sort((a,b)=>a[0]-b[0]||b.length-a.length||a.reduce((cmp,x,i)=>cmp||x-b[i],0));
    const result=pick(rows,blocked);
    assert.notEqual(result.kind,"budget_exhausted");
    assert.deepEqual(ids(result),valid.length?valid[0].map(i=>Number(live[i].id)):null);
  }
});
