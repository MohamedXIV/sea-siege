import test from 'node:test';
import assert from 'node:assert/strict';
import { planCombinedArms,FLEET_RULES } from '../spacetimedb/src/sim/bot-fleet.ts';
import { decideBot } from '../spacetimedb/src/sim/bot-policy.ts';
const p=(x,y)=>({x,y});
const ship=(id,kind,x,y,extra={})=>({id:BigInt(id),kind,position:p(x,y),hp:kind==='siege'?780:460,
 busy:false,turretAngleDeg:0,...extra});
const enemy=(id,kind,x,y,entityType='structure')=>({id:BigInt(id),kind,position:p(x,y),entityType,observedAtUs:10_000_000n});
const env={mapCells:64,terrain:new Uint8Array(64*64),footprints:[],vessels:[]};
const siege=ship(1,'siege',20.5,20.5);
const gun=ship(2,'gunboat',23.5,20.5);
const core=enemy(5,'command_core',45.5,20.5);
const threat=enemy(6,'gunboat',28.5,20.5,'ship');
test('nearby combined arms pair selects structure and screens nearby hostile ship',()=>{
 const plan=planCombinedArms([siege,gun],[core,threat],new Set(),env,0n);
 assert.deepEqual(plan,{kind:'assault',siegeId:1n,escortId:2n,objectiveId:5n,
  screenTargetId:6n,siegeAlreadyAttacking:false});
 assert.equal(planCombinedArms([siege,gun],[core],new Set([2n]),env,0n),undefined);
 assert.equal(planCombinedArms([siege,{...gun,hp:100}],[core],new Set(),env,0n),undefined);
});
test('distant escort rallies to real water, inbound holds, release window prevents endless waiting',()=>{
 const distant=ship(2,'gunboat',30.5,20.5);
 const plan=planCombinedArms([siege,distant],[core],new Set(),env,0n);
 assert.equal(plan.kind,'rally');assert.ok(plan.destination);
 assert.ok(Math.hypot(plan.destination.x-siege.position.x,plan.destination.y-siege.position.y)<=FLEET_RULES.escortRadius);
 assert.deepEqual(planCombinedArms([siege,{...distant,busy:true,routeTarget:plan.destination}],[core],new Set(),env,1_000_000n),
 {kind:'rally',siegeId:1n,escortId:2n});
 assert.equal(planCombinedArms([siege,distant],[core],new Set(),env,FLEET_RULES.rallyWindowUs),undefined);
 assert.equal(planCombinedArms([siege,distant],[core],new Set(),{...env,terrain:new Uint8Array(64*64).fill(255)},0n),undefined);
});
test('reinforce existing siege attack without replacing it or taking a second local escort',()=>{
 const active={...siege,busy:true,attackTarget:{targetType:'structure',targetId:5n}};
 assert.equal(planCombinedArms([active,gun],[core],new Set(),env,0n).siegeAlreadyAttacking,true);
 const activeGun=ship(3,'gunboat',21.5,23.5,{busy:true,attackTarget:{targetType:'structure',targetId:5n}});
 assert.equal(planCombinedArms([active,gun,activeGun],[core],new Set(),env,0n),undefined);
});
const structure=(kind,id)=>({id:BigInt(id),kind,position:p(10,10),complete:true,connected:true,queueLength:0});
const obs={slot:0,seed:42,nowUs:10_000_000n,salvage:1000,ships:[siege,gun],
 structures:[structure('command_core',1),structure('shipyard',2),structure('salvage_rig',3)],
 visibleEnemies:[core],knownDeposits:[],legalBuildCandidates:[],explorationFrontiers:[]};
test('hard emits two ordinary attack orders within budget, rally holds siege, normal ignores plan',()=>{
 const fleet=planCombinedArms([siege,gun],[core],new Set(),env,0n);
 const hard=decideBot({...obs,fleet},'hard');
 assert.deepEqual(hard.intents.slice(0,2),[
 {type:'attack',shipId:1n,targetType:'structure',targetId:5n},
 {type:'attack',shipId:2n,targetType:'structure',targetId:5n}]);
 const distant=ship(2,'gunboat',30.5,20.5);
 const rally=planCombinedArms([siege,distant],[core],new Set(),env,0n);
 const waiting=decideBot({...obs,ships:[siege,distant],fleet:rally},'hard');
 assert.equal(waiting.intents[0].purpose,'rally');
 assert.equal(waiting.intents.some(i=>i.shipId===1n),false);
 // Normal retains its own independent local pursuit, but the supplied
 // combined-arms plan must have no effect on its decision.
 assert.deepEqual(decideBot({...obs,fleet},'normal'),decideBot(obs,'normal'));
});
