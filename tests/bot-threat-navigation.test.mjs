import test from 'node:test';
import assert from 'node:assert/strict';
import { findTerrainPath } from '../spacetimedb/src/sim/navigation.ts';
import { createCannonThreatField,createThreatRouting,THREAT_NAVIGATION_RULES } from '../spacetimedb/src/sim/bot-threat-navigation.ts';
import { dispatchMovement } from '../spacetimedb/src/sim/world-command-dispatch.ts';
const size=40,terrain=new Uint8Array(size*size),p=(x,y)=>({x,y});
const cannon={ownerSlot:1,kind:'cannon',complete:true,connected:true,hp:100,gridX:19,gridY:19,width:1,height:1};
const cost=(path,penalty)=>path.waypoints.slice(1).reduce((sum,point)=>sum+penalty(Math.floor(point.x),Math.floor(point.y)),0);
test('weighted route avoids exposed cells when feasible and preserves geometric length',()=>{
 const field=createCannonThreatField(0,terrain,size,[cannon]);
 const from=p(4.5,19.5),to=p(34.5,19.5);
 const shortest=findTerrainPath(terrain,size,from,to);
 const safer=findTerrainPath(terrain,size,from,to,{cellPenalty:field});
 assert.ok(shortest&&safer);
 assert.ok(cost(safer,field)<cost(shortest,field));
 assert.ok(safer.lengthCells>shortest.lengthCells);
 assert.equal(safer.lengthCells,safer.waypoints.slice(1).reduce((sum,point,i)=>sum+Math.hypot(point.x-safer.waypoints[i].x,point.y-safer.waypoints[i].y),0));
 assert.deepEqual(safer,findTerrainPath(terrain,size,from,to,{cellPenalty:field}));
});
test('friendly and nonoperational cannons do not add danger; terrain shields and overlaps cap',()=>{
 assert.equal(createCannonThreatField(1,terrain,size,[cannon]),undefined);
 assert.equal(createCannonThreatField(0,terrain,size,[{...cannon,connected:false}]),undefined);
 const blocked=terrain.slice();blocked[19*size+22]=2;
 const field=createCannonThreatField(0,blocked,size,[cannon]);
 assert.equal(field(25,19),0);
 const crowded=createCannonThreatField(0,terrain,size,Array.from({length:10},()=>cannon));
 assert.equal(crowded(19,19),THREAT_NAVIGATION_RULES.maxPenalty);
 const lookup=createThreatRouting(terrain,size,[cannon],new Set([0]));
 assert.equal(lookup(1),undefined);assert.equal(lookup(0),lookup(0));
});
test('penalties never bypass blockers, force unreachable result or change human routing',()=>{
 const strip=new Uint8Array(9*9).fill(2);for(let x=0;x<9;x++)strip[4*9+x]=0;
 const route=findTerrainPath(strip,9,p(.5,4.5),p(8.5,4.5),{cellPenalty:()=>6});
 assert.ok(route);assert.equal(route.lengthCells,8);
 assert.equal(findTerrainPath(strip,9,p(.5,4.5),p(8.5,4.5),{cellPenalty:()=>6,blocked:(x)=>x===4}),null);
 assert.throws(()=>findTerrainPath(terrain,size,p(2.5,2.5),p(3.5,3.5),{cellPenalty:()=>-1}),RangeError);
 const field=createCannonThreatField(0,terrain,size,[cannon]);
 const run=controller=>{
  let path;
  const result=dispatchMovement({faction:{matchId:1n,slot:0,controller,eliminated:false},
    ship:{id:1n,matchId:1n,ownerSlot:0,radiusCells:.42,x:4.5,y:19.5,revision:0n,velocityX:0,velocityY:0},
    destination:p(34.5,19.5),environment:{mapCells:size,terrain},destinationVisible:true,cellPenalty:field},{
      cancelHarvest:()=>{},setRoute:r=>path=r.cellPath,updateShip:()=>{},ensureMotionTick:()=>{}});
  assert.ok(result.ok);return path;
 };
 // Diagonal detours may have the same waypoint count. Compare actual
 // exposure rather than confusing the number of steps with distance.
 const human=run('human'),bot=run('bot');
 const exposure=path=>path.reduce((sum,index)=>sum+field(index%size,Math.floor(index/size)),0);
 assert.equal(human.length,30);
 assert.ok(human.every(index=>Math.floor(index/size)===19));
 assert.ok(exposure(bot)<exposure(human));
});
test('cell occupancy preview is evaluated once per visited grid cell',()=>{
 const visited=new Set();
 const route=findTerrainPath(terrain,size,p(2.5,2.5),p(30.5,30.5),{blocked:(x,y)=>{
  const key=x+':'+y;assert.equal(visited.has(key),false);visited.add(key);return false;
 }});
 assert.ok(route);
});
