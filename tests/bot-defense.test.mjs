import test from 'node:test';
import assert from 'node:assert/strict';
import { planBaseDefense } from '../spacetimedb/src/sim/bot-defense.ts';
import { decideBot } from '../spacetimedb/src/sim/bot-policy.ts';
const p=(x,y)=>({x,y});
const st=(kind,id,x,y,hp=2200)=>({id:BigInt(id),kind,position:p(x,y),complete:true,connected:true,queueLength:0,hp});
const hull=(id,kind,x,y,extra={})=>({id:BigInt(id),kind,position:p(x,y),hp:kind==='siege'?780:kind==='scout'?210:460,busy:false,turretAngleDeg:0,...extra});
const enemy=(id,kind,x,y,entityType='ship')=>({id:BigInt(id),kind,position:p(x,y),entityType,observedAtUs:10_000_000n});
const size=56,terrain=new Uint8Array(size*size);
const core=st('command_core',1,12.5,20.5,500);
const yard=st('shipyard',2,12.5,24.5);
const attack={targetType:'structure',targetId:9n};
const gun=hull(1,'gunboat',35.5,20.5,{busy:true,attackTarget:attack});
const siege=hull(2,'siege',36.5,22.5,{busy:true,attackTarget:attack});
const scout=hull(3,'scout',13.5,26.5);
const hostile=enemy(5,'siege',20.5,20.5);
const target=enemy(9,'command_core',42.5,20.5,'structure');
const plan=(structures,ships,enemies,difficulty='hard',excluded=new Set(),cells=terrain)=>
 planBaseDefense(structures,ships,enemies,difficulty,excluded,cells,size);
test('critical core recalls a bounded number of combat hulls, never economy scout',()=>{
 const defense=plan([core,yard],[gun,siege,scout],[hostile,target]);
 assert.equal(defense.critical,true);
 assert.deepEqual(defense.assignments,[{shipId:1n,targetId:5n},{shipId:2n,targetId:5n}]);
 assert.equal(plan([core,yard],[gun,siege,scout],[hostile,target],'normal').assignments.length,1);
 assert.equal(plan([core,yard],[gun,siege,scout],[hostile,target],'easy'),undefined);
 const reversed=plan([yard,core],[scout,siege,gun],[target,hostile]);
 assert.deepEqual(defense,reversed);
});
test('no recall for distant or terrain-shielded enemy; existing cannons can cover a scout',()=>{
 const healthy={...core,hp:2200};
 assert.equal(plan([healthy,yard],[gun],[enemy(5,'siege',45.5,20.5)]),undefined);
 const wall=terrain.slice();for(let y=0;y<size;y++)wall[y*size+16]=2;
 assert.equal(plan([healthy,yard],[gun],[hostile],'hard',new Set(),wall),undefined);
 const defense=plan([healthy,yard,st('cannon',3,14.5,20.5),st('cannon',4,15.5,20.5)],
  [gun],[enemy(5,'scout',17.5,20.5)]);
 assert.equal(defense.desired,0);assert.deepEqual(defense.assignments,[]);
});
test('committed defenders count and recovery exclusions and stalled same-target prevent churn',()=>{
 const defender={...gun,attackTarget:{targetType:'ship',targetId:5n}};
 const response=plan([core,yard],[defender,siege,scout],[hostile,target]);
 assert.equal(response.committed,1);
 assert.ok(response.assignments.every(a=>a.shipId!==gun.id));
 assert.deepEqual(plan([core,yard],[defender,siege,scout],[hostile,target],'hard',new Set([2n])).assignments,[]);
 const stalled={...gun,attackTarget:{targetType:'ship',targetId:5n,stalled:true}};
 assert.deepEqual(plan([core,yard],[stalled],[hostile,target]).assignments,[]);
});
test('defense retasks ordinary persistent attack before offensive plans and respects recovery',()=>{
 const ships=[gun,siege,scout],structures=[core,yard],visibleEnemies=[hostile,target];
 const defense=plan(structures,ships,visibleEnemies);
 const obs={slot:0,seed:42,nowUs:10_000_000n,salvage:1000,ships,structures,visibleEnemies,
  knownDeposits:[],legalBuildCandidates:[],explorationFrontiers:[],defense};
 const decision=decideBot(obs,'hard');
 assert.deepEqual(decision.intents.slice(0,2),[
  {type:'attack',shipId:1n,targetType:'ship',targetId:5n},
  {type:'attack',shipId:2n,targetType:'ship',targetId:5n}]);
 const protectedDecision=decideBot({...obs,recoveringShipIds:[1n]},'hard');
 assert.ok(protectedDecision.intents.every(i=>i.shipId!==1n));
 assert.ok(decision.intents.length<=3);
});
test('multiple shipyards count newly emitted production toward fleet cap',()=>{
 const ships=Array.from({length:13},(_,i)=>hull(i+1,i===0?'scout':'gunboat',12,20,{busy:true}));
 const structures=[core,yard,st('shipyard',3,16,24)];
 const decision=decideBot({slot:0,seed:42,nowUs:10_000_000n,salvage:1000,ships,structures,
  visibleEnemies:[],knownDeposits:[],legalBuildCandidates:[],explorationFrontiers:[]},'hard');
 assert.equal(decision.intents.filter(i=>i.type==='enqueue').length,1);
});
