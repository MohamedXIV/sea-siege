import test from 'node:test';
import assert from 'node:assert/strict';
import { planMountedFootprint } from '../spacetimedb/src/sim/bot-construction-plan.ts';
import { initialStructures, validateStructurePlacement, CONSTRUCTION_RULES } from '../spacetimedb/src/sim/construction.ts';
import { decideBot } from '../spacetimedb/src/sim/bot-policy.ts';
import { STRATEGY_RULES } from '../spacetimedb/src/sim/bot-strategy.ts';
const base=()=>({ownerSlot:0,salvage:1000,mapCells:32,terrain:new Uint8Array(32*32),
  structures:initialStructures(0,12,12).map((s,i)=>({...s,id:BigInt(i+1)})),deposits:[],hulls:[]});
const add=(req,kind,x,y)=>{
 const def=CONSTRUCTION_RULES.definitions[kind];
 assert.equal(validateStructurePlacement({...req,kind,gridX:x,gridY:y}),null);
 req.structures.push({id:BigInt(req.structures.length+1),ownerSlot:0,kind,gridX:x,gridY:y,
   width:def.width,height:def.height,complete:true});
};
test('footprint planner completes a yard, rig and workshop instead of endless decks',()=>{
 const req=base();
 for(const goal of ['shipyard','salvage_rig','workshop']){
   let built=false;
   for(let step=0;step<8;step++){
     const plan=planMountedFootprint(req,goal,null);
     assert.ok(plan);
     if(!plan.missing.length){add(req,goal,plan.origin.x,plan.origin.y);built=true;break;}
     assert.ok(plan.next.length);
     add(req,'platform',plan.next[0].x,plan.next[0].y);
   }
   assert.equal(built,true,goal);
 }
 assert.ok(req.structures.filter(s=>s.kind==='platform').length<=12);
});
test('platform count is a hard planning ceiling, even for missing economy buildings',()=>{
 const req=base();
 for(let i=0;i<STRATEGY_RULES.maxDefensePlatforms-6;i++)
   req.structures.push({id:100n+BigInt(i),ownerSlot:0,kind:'platform',gridX:1+i,gridY:1,width:1,height:1,complete:true});
 add(req,'shipyard',12,15);
 const plan=planMountedFootprint(req,'salvage_rig',null);
 assert.equal(plan,null);
});
const structure=(kind,id)=>({id:BigInt(id),kind,position:{x:10,y:10},complete:true,connected:true,queueLength:0});
const obs={slot:0,seed:42,nowUs:10_000_000n,salvage:1000,ships:[],
 structures:[structure('command_core',1),structure('shipyard',2),structure('salvage_rig',3)],
 visibleEnemies:[],knownDeposits:[],legalBuildCandidates:[],explorationFrontiers:[]};
test('no purposeless platform, and replacement economy scout before combat hulls',()=>{
 const r=decideBot({...obs,legalBuildCandidates:[{kind:'platform',gridX:12,gridY:12}]},'hard');
 assert.equal(r.intents.some(i=>i.type==='build'),false);
 assert.ok(r.intents.some(i=>i.type==='enqueue'&&i.shipKind==='scout'));
});
test('fleet cap includes queued hulls',()=>{
 const ships=Array.from({length:STRATEGY_RULES.fleetCaps.hard-1},(_,i)=>({
   id:BigInt(i+1),kind:i===0?'scout':'gunboat',position:{x:10,y:10},hp:200,busy:true,turretAngleDeg:0}));
 const structures=obs.structures.map(s=>s.kind==='shipyard'?{...s,queueLength:1}:s);
 assert.equal(decideBot({...obs,ships,structures},'hard').intents.some(i=>i.type==='enqueue'),false);
});
