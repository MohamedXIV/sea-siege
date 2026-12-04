import test from 'node:test';
import assert from 'node:assert/strict';
import { hasPotentialCannonContact,COMBAT_WAKE_RULES } from '../spacetimedb/src/sim/combat-activity.ts';
const gun={ownerSlot:0,hp:460,kind:'cannon',complete:true,connected:true,gridX:10,gridY:10,width:1,height:1};
const vessel=(distance,ownerSlot=1,hp=210)=>({ownerSlot,hp,x:10.5+distance,y:10.5});
test('cannon wake is conservative before weapon range, ignores friends and dead/offline sources',()=>{
 const edge=COMBAT_WAKE_RULES.range+COMBAT_WAKE_RULES.motionMargin;
 assert.equal(hasPotentialCannonContact([gun],[vessel(edge)]),true);
 assert.equal(hasPotentialCannonContact([gun],[vessel(edge+.01)]),false);
 assert.equal(hasPotentialCannonContact([gun],[vessel(1,0),vessel(1,1,0)]),false);
 assert.equal(hasPotentialCannonContact([{...gun,connected:false}],[vessel(1)]),false);
 assert.equal(hasPotentialCannonContact([{...gun,complete:false}],[vessel(1)]),false);
});
test('hostile unfinished structures and launch vicinity conservatively retain clock',()=>{
 const platform={...gun,ownerSlot:1,kind:'platform',complete:false,gridX:21,gridY:10};
 assert.equal(hasPotentialCannonContact([gun,platform],[]),true);
 assert.equal(hasPotentialCannonContact([gun,{...platform,gridX:40}],[]),false);
 const yard={...platform,kind:'shipyard',complete:true,width:2,height:2,gridX:25,gridY:10};
 assert.equal(hasPotentialCannonContact([gun,yard],[]),true);
 assert.equal(hasPotentialCannonContact([gun,{...yard,ownerSlot:0}],[]),false);
});
