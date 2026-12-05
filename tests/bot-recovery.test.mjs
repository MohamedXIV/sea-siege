import test from 'node:test';
import assert from 'node:assert/strict';
import { recoveryQuote } from '../spacetimedb/src/sim/bot-service.ts';
import { decideBot } from '../spacetimedb/src/sim/bot-policy.ts';
test('retreat and repair use difficulty thresholds and actual tier costs',()=>{
 const input={difficulty:'hard',hp:100,maxHp:460,level:1,salvage:30,inRange:false};
 assert.deepEqual(recoveryQuote(input),{requestedHp:60,cost:30});
 assert.equal(recoveryQuote({...input,difficulty:'easy'}),undefined);
 assert.equal(recoveryQuote({...input,hp:250}),undefined);
 assert.equal(recoveryQuote({...input,salvage:0}),undefined);
 assert.deepEqual(recoveryQuote({...input,hp:300,inRange:true,salvage:100}),{requestedHp:60,cost:30});
 assert.equal(recoveryQuote({...input,hp:430,inRange:true,salvage:100}),undefined);
});
const ship={id:2n,kind:'gunboat',position:{x:20,y:20},hp:100,busy:true,turretAngleDeg:0,
 attackTarget:{targetType:'ship',targetId:9n}};
const obs={slot:0,seed:42,nowUs:10_000_000n,salvage:100,ships:[ship],structures:[],
 visibleEnemies:[{id:9n,entityType:'ship',position:{x:23,y:20},observedAtUs:10_000_000n}],
 knownDeposits:[],legalBuildCandidates:[],explorationFrontiers:[]};
test('critical retreat supersedes active attack and inbound ship is not retasked',()=>{
 const destination={x:10.5,y:10.5};
 const recovery={shipId:2n,workshopId:1n,requestedHp:60,cost:30,destination};
 const decision=decideBot({...obs,recovery},'hard');
 assert.deepEqual(decision.intents,[{type:'move',shipId:2n,destination,purpose:'retreat'}]);
 assert.deepEqual(decideBot({...obs,ships:[{...ship,attackTarget:undefined}],recoveringShipIds:[2n]},'hard').intents,[]);
 assert.deepEqual(decideBot({...obs,recovery:{...recovery,destination:undefined}},'hard').intents,
 [{type:'repair',shipId:2n,workshopId:1n,requestedHp:60}]);
});
