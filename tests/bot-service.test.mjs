import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseServiceBerth } from '../spacetimedb/src/sim/bot-service.ts';
import { withinWorkshopRange } from '../spacetimedb/src/sim/workshop.ts';
import { isNavigationCellBlocked } from '../spacetimedb/src/sim/collision.ts';
test('service berth is navigable water within real workshop radius, not solid footprint',()=>{
 const env={mapCells:32,terrain:new Uint8Array(32*32),footprints:[{x:10,y:10,width:2,height:2}]};
 const ship={id:1n,x:19.5,y:11.5,radiusCells:.56};
 const center={x:11,y:11};
 const a=chooseServiceBerth(center,1,ship,env,0n);
 const b=chooseServiceBerth(center,1,ship,env,1n);
 assert.ok(a&&b);
 assert.notDeepEqual(a,b);
 for(const p of [a,b]){
  assert.ok(withinWorkshopRange(center,p,1));
  assert.equal(isNavigationCellBlocked(Math.floor(p.x),Math.floor(p.y),ship.radiusCells,env,ship.id),false);
 }
 assert.equal(chooseServiceBerth(center,1,ship,{...env,terrain:new Uint8Array(32*32).fill(255)},0n),undefined);
});
