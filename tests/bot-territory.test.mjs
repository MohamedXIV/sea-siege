import test from 'node:test';
import assert from 'node:assert/strict';
import { planTerritorialPressure, raidResourceValues, TERRITORY_RULES } from '../spacetimedb/src/sim/bot-territory.ts';
import { chooseRaidTarget } from '../spacetimedb/src/sim/bot-strategy.ts';
import { decideBot } from '../spacetimedb/src/sim/bot-policy.ts';
const p=(x,y)=>({x,y});
const st=(kind,id,x,y)=>({kind,id:BigInt(id),position:p(x,y),complete:true,connected:true,queueLength:0});
const enemy=(kind,id,x,y,entityType='structure')=>({kind,id:BigInt(id),position:p(x,y),entityType,observedAtUs:10_000_000n});
const vessel=(id,kind,x,y,extra={})=>({id:BigInt(id),kind,x,y,hp:kind==='gunboat'?460:780,
 radiusCells:kind==='gunboat'?.56:.72,busy:false,hasAttack:false,harvesting:false,...extra});
const structures=[st('command_core',1,10.5,20.5),st('shipyard',2,10.5,24.5)];
const enemies=[enemy('command_core',9,40.5,20.5)];
const nodes=[{id:1n,position:p(24.5,20.5),remaining:100,kind:'alloy'},
 {id:2n,position:p(12.5,20.5),remaining:100,kind:'oil'},
 {id:3n,position:p(24.5,18.5),remaining:2,kind:'oil'}];
const ships=[vessel(1,'gunboat',13.5,20.5),vessel(2,'gunboat',14.5,20.5),
 vessel(3,'siege',13.5,25.5)];
const env={mapCells:56,terrain:new Uint8Array(56*56),footprints:[],vessels:[]};
test('pressure picks valuable contested deposit, not home or exhausted nodes, and keeps a healthy fleet reserve',()=>{
 const plan=planTerritorialPressure(structures,ships,enemies,nodes,env,0n);
 assert.ok(plan?.destination);
 assert.equal(plan.nodeId,1n);
 assert.equal(plan.kind,'alloy');
 const distance=Math.hypot(plan.destination.x-nodes[0].position.x,plan.destination.y-nodes[0].position.y);
 assert.ok(distance>=TERRITORY_RULES.minGuardOffset&&distance<=TERRITORY_RULES.guardRadius);
 assert.equal(planTerritorialPressure(structures,ships.slice(0,2),enemies,nodes,env,0n),undefined);
 assert.equal(planTerritorialPressure(structures,ships,enemies,nodes,{...env,terrain:new Uint8Array(56*56).fill(255)},0n),undefined);
});
test('hold an existing berth or inbound route without issuing new orders; avoid cannon exposure',()=>{
 const plan=planTerritorialPressure(structures,ships,enemies,nodes,env,0n);
 const inbound=ships.map(v=>v.id===plan.shipId?{...v,busy:true,routeTarget:plan.destination}:v);
 assert.deepEqual(planTerritorialPressure(structures,inbound,enemies,nodes,env,1n),
  {shipId:plan.shipId,nodeId:1n,kind:'alloy'});
 const arrived=ships.map(v=>v.id===plan.shipId?{...v,...plan.destination}:v);
 assert.equal(planTerritorialPressure(structures,arrived,enemies,nodes,env,2n).destination,undefined);
 assert.equal(planTerritorialPressure(structures,ships,[...enemies,enemy('cannon',10,24.5,20.5)],nodes,env,0n),undefined);
});
test('resource raids prefer actual harvest-capable hostile near valuable material, not siege near the node',()=>{
 const contacts=[enemy('scout',11,24.5,20.5,'ship'),enemy('siege',12,23.5,20.5,'ship'),
 enemy('gunboat',13,12.5,20.5,'ship')];
 const values=raidResourceValues(contacts,nodes);
 assert.ok(values.get('ship:11')>values.get('ship:13'));
 assert.equal(values.has('ship:12'),false);
 const gun={id:1n,kind:'gunboat',position:p(20,20),hp:460,busy:false,turretAngleDeg:0};
 assert.equal(chooseRaidTarget(gun,contacts,nodes,new Map(),values).id,11n);
});
test('hard keeps one picket while another gunboat raids; normal does not reserve a picket',()=>{
 const observed=ships.map(v=>({id:v.id,kind:v.kind,position:p(v.x,v.y),hp:v.hp,busy:false,turretAngleDeg:0}));
 const obs={slot:0,seed:42,nowUs:10_000_000n,salvage:1000,ships:observed,structures,
 visibleEnemies:enemies,knownDeposits:[],knownMaterials:nodes.filter(n=>n.kind),
 legalBuildCandidates:[],explorationFrontiers:[],territory:{shipId:1n,nodeId:1n,kind:'alloy',destination:p(22.5,20.5)}};
 const hard=decideBot(obs,'hard');
 assert.deepEqual(hard.intents[0],{type:'move',shipId:1n,destination:p(22.5,20.5),purpose:'territory'});
 assert.ok(hard.intents.some(i=>i.type==='attack'&&i.shipId!==1n));
 const held=decideBot({...obs,territory:{shipId:1n,nodeId:1n,kind:'alloy'}},'hard');
 assert.equal(held.intents.some(i=>i.shipId===1n),false);
 assert.equal(decideBot(obs,'normal').intents.some(i=>i.purpose==='territory'),false);
});
