import test from 'node:test';
import assert from 'node:assert/strict';
import { decideBot } from '../spacetimedb/src/sim/bot-policy.ts';
import { isBotAttackStalled, ATTACK_RULES } from '../spacetimedb/src/sim/attack-order.ts';
import { createPlacementStrategy, chooseRaidTarget } from '../spacetimedb/src/sim/bot-strategy.ts';
import { prepareStructurePlacement, validateStructurePlacement, initialStructures } from '../spacetimedb/src/sim/construction.ts';
const p=(x,y)=>({x,y});
const structure=(kind,id,x,y)=>({kind,id:BigInt(id),position:p(x,y),complete:true,connected:true,queueLength:0});
const enemy=(kind,id,x,y,entityType='structure')=>({kind,id:BigInt(id),position:p(x,y),entityType,observedAtUs:10_000_000n});
const ship=(kind,id,x,y)=>({kind,id:BigInt(id),position:p(x,y),hp:200,turretAngleDeg:0,busy:false});
const core=structure('command_core',1,20.5,20.5);
const yard=structure('shipyard',2,20.5,24.5);
const rig=structure('salvage_rig',3,23.5,23.5);
const obs=(changes={})=>({slot:0,seed:42,nowUs:10_000_000n,salvage:1000,
  ships:[],structures:[core,yard,rig],visibleEnemies:[enemy('command_core',9,40,20.5)],
  knownDeposits:[],legalBuildCandidates:[],explorationFrontiers:[],...changes});
test('cannon prefers opponent-facing position over empty rear ocean',()=>{
 const candidates=[{kind:'cannon',gridX:17,gridY:20},{kind:'cannon',gridX:23,gridY:20}];
 const result=decideBot(obs({legalBuildCandidates:candidates}),'easy');
 assert.deepEqual(result.intents[0],{type:'build',...candidates[1]});
 const reversed=decideBot(obs({legalBuildCandidates:[...candidates].reverse()}),'easy');
 assert.deepEqual(result,reversed);
});
test('rear defense can be justified by an uncovered local resource',()=>{
 const strategy=createPlacementStrategy([core],[enemy('command_core',9,40,20.5)],
  [{id:1n,position:p(12.5,20.5),remaining:100}]);
 assert.ok(strategy.usefulCannon(p(16,20)));
 assert.equal(strategy.usefulCannon(p(4,20)),false);
});
test('rig placement prefers closest local deposit and defense stops at cap',()=>{
 const deposit={id:1n,position:p(27.5,20.5),remaining:100};
 const strategy=createPlacementStrategy([core],[enemy('command_core',9,40,20.5)],[deposit]);
 assert.ok(strategy.score('salvage_rig',p(24,20))>strategy.score('salvage_rig',p(15,20)));
 const result=decideBot(obs({structures:[core,yard,rig,structure('cannon',4,23,20),structure('cannon',5,20,23)],
   legalBuildCandidates:[{kind:'platform',gridX:25,gridY:20},{kind:'cannon',gridX:23,gridY:20}]}),'easy');
 assert.equal(result.intents.some(i=>i.type==='build'),false);
});
test('Hard sends spare combat hull on long-range economic raid without conscripting first scout',()=>{
 const gun=ship('gunboat',2,20,20), scout=ship('scout',1,19,20);
 const contacts=[enemy('platform',8,48,20),enemy('salvage_rig',9,50,20),enemy('command_core',10,52,20)];
 const input=obs({ships:[scout,gun],visibleEnemies:contacts});
 const hard=decideBot(input,'hard');
 assert.deepEqual(hard.intents[0],{type:'attack',shipId:2n,targetType:'structure',targetId:9n});
 assert.equal(hard.intents.some(i=>i.type==='attack'&&i.shipId===1n),false);
 assert.equal(decideBot(input,'easy').intents.some(i=>i.type==='attack'),false);
 assert.equal(chooseRaidTarget(ship('siege',3,20,20),contacts,[]).id,10n);
});
test('prepared placement returns exactly the ordinary validator result across candidates',()=>{
 const shapes=initialStructures(0,8,8).map((s,i)=>({...s,id:BigInt(i+1)}));
 const base={ownerSlot:0,salvage:420,mapCells:32,terrain:new Uint8Array(32*32),
  structures:shapes,deposits:[p(12,8)],hulls:[{x:7.5,y:9.5,radius:.42}]};
 const prepared=prepareStructurePlacement(base);
 for(const kind of ['platform','shipyard','salvage_rig','workshop','cannon'])
  for(let y=6;y<15;y++)for(let x=6;x<15;x++)
    assert.equal(prepared(kind,x,y),validateStructurePlacement({...base,kind,gridX:x,gridY:y}));
});

test('stalled persistent hard raid selects an alternative without reissuing the same target',()=>{
 const gun={...ship('gunboat',2,20,20),busy:true,
   attackTarget:{targetType:'structure',targetId:9n,stalled:true}};
 const contacts=[enemy('salvage_rig',9,50,20),enemy('shipyard',10,51,20)];
 const input=obs({ships:[ship('scout',1,19,20),gun],visibleEnemies:contacts});
 const result=decideBot(input,'hard');
 assert.deepEqual(result.intents[0],{type:'attack',shipId:2n,targetType:'structure',targetId:10n});
 assert.equal(decideBot({...input,visibleEnemies:[contacts[0]]},'hard').intents.some(i=>i.type==='attack'),false);
 const active={...gun,attackTarget:{...gun.attackTarget,stalled:false}};
 assert.equal(decideBot({...input,ships:[input.ships[0],active]},'hard').intents.some(i=>i.type==='attack'),false);
});

test('stall requires idle, non-engageable and no recent shot/order',()=>{
 const nowUs=100_000_000n;
 const base={nowUs,issuedAtUs:nowUs-ATTACK_RULES.botStallUs,lastFiredAtUs:-1n,
   hasRoute:false,canEngage:false};
 assert.equal(isBotAttackStalled(base),true);
 for(const change of [{hasRoute:true},{canEngage:true},{issuedAtUs:nowUs-1n},{lastFiredAtUs:nowUs-1n}])
   assert.equal(isBotAttackStalled({...base,...change}),false);
});

test('raid focus spreads additional ships after a target has sufficient attackers',()=>{
 const gun=ship('gunboat',2,20,20);
 const a=enemy('salvage_rig',9,50,20), b=enemy('shipyard',10,51,20);
 assert.equal(chooseRaidTarget(gun,[a,b],[]).id,9n);
 assert.equal(chooseRaidTarget(gun,[a,b],[],new Map([['structure:9',3]])).id,10n);
 assert.equal(chooseRaidTarget(gun,[a],[],new Map([['structure:9',3]])).id,9n);
});
test('affordable workshop approach is prioritized over optional hard raiding',()=>{
 const gun=ship('gunboat',2,20,20), scout=ship('scout',1,19,20);
 const approach={shipId:2n,workshopId:4n,kind:'reinforced_hull',destination:p(22.5,26.5)};
 const result=decideBot(obs({ships:[gun,scout],wallet:{iron:1000,alloy:35,oil:0,isotope:0},
   refitApproach:approach,structures:[core,yard,rig,structure('workshop',4,24,24)],
   visibleEnemies:[enemy('salvage_rig',9,50,20)]}),'hard');
 assert.deepEqual(result.intents[0],{type:'move',shipId:2n,destination:approach.destination,purpose:'refit'});
 assert.equal(result.intents.some(i=>i.type==='attack'&&i.shipId===2n),false);
});
