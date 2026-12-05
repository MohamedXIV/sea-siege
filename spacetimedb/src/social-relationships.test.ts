import {expect,it} from "vitest";
import {ConnectionId,TimeDuration} from "spacetimedb";
import {createModuleTestHarness,TestAuth} from "spacetimedb/server/test-utils";
import spacetimedb,* as mod from "./index";
import { SOCIAL_RULES as rules,socialPairKey,socialDirectionKey } from "./sim/social-policy.ts";
import { socialContactAllowed } from "./social-access.ts";
import { ADMISSION_WINDOWS,utcWindowStart } from "./sim/admission-policy.ts";
function setup(n=4){
  const test=createModuleTestHarness(spacetimedb,mod),internal=TestAuth.internal();
  const players=Array.from({length:n+1},(_,i)=>TestAuth.fromJwtPayload(JSON.stringify({iss:"https://social-fixture.test.invalid",sub:"p"+i}),new ConnectionId(2000n+BigInt(i))));
  for(let i=0;i<n;i++)test.withReducerTx(players[i]!,ctx=>mod.registerPlayerProfile(ctx,{handle:"social_p"+i}));
  const ids=players.slice(0,n).map(p=>mod.myPlayerAccount(test.viewContext(p))[0]!.accountId);
  test.clock.advance(TimeDuration.fromMillis(1000));
  const request=(i:number,j:number)=>test.withReducerTx(players[i]!,ctx=>mod.requestFriend(ctx,{targetId:ids[j]!}));
  const accept=(i:number,relationshipId:bigint)=>test.withReducerTx(players[i]!,ctx=>mod.acceptFriend(ctx,{relationshipId}));
  const remove=(i:number,relationshipId:bigint)=>test.withReducerTx(players[i]!,ctx=>mod.removeFriend(ctx,{relationshipId}));
  const block=(i:number,j:number)=>test.withReducerTx(players[i]!,ctx=>mod.blockPlayer(ctx,{targetId:ids[j]!}));
  const unblock=(i:number,blockId:bigint)=>test.withReducerTx(players[i]!,ctx=>mod.unblockPlayer(ctx,{blockId}));
  const relationships=(i:number)=>mod.mySocialRelationships(test.viewContext(players[i]!));
  const blocks=(i:number)=>mod.mySocialBlocks(test.viewContext(players[i]!));
  return {test,internal,players,ids,request,accept,remove,block,unblock,relationships,blocks};
}
it("explicit reciprocal consent, idempotent request and accept, caller-only projection",()=>{
  const {test,ids,request,accept,relationships}=setup();
  request(0,1);request(0,1);
  const id=relationships(0)[0]!.relationshipId;
  expect(relationships(0)).toEqual([{relationshipId:id,accountId:ids[1],handle:"social_p1",state:"outgoing"}]);
  expect(relationships(1)).toEqual([{relationshipId:id,accountId:ids[0],handle:"social_p0",state:"incoming"}]);
  expect(relationships(2)).toEqual([]);
  expect(relationships(4)).toEqual([]);
  expect(()=>request(1,0)).toThrow("Respond to the existing friend request");
  expect(()=>accept(0,id)).toThrow("Social contact unavailable");
  expect(()=>accept(2,id)).toThrow("Social contact unavailable");
  accept(1,id);accept(1,id);request(1,0);
  expect(relationships(0)[0]!.state).toBe("friend");
  expect(relationships(1)[0]!.state).toBe("friend");
  expect(test.db.socialRelationship.count()).toBe(1n);
  expect(test.db.admissionWindow.key.find("global:social_request")?.accepted).toBe(1);
});
it("only owner or recipient removes; stale accept/remove cannot mutate a new request",()=>{
  const {request,accept,remove,relationships}=setup();
  request(0,1);const a=relationships(0)[0]!.relationshipId;
  remove(2,a);expect(relationships(0)).toHaveLength(1);
  remove(1,a);expect(relationships(0)).toEqual([]);
  request(0,1);const b=relationships(0)[0]!.relationshipId;expect(b).not.toBe(a);
  expect(()=>accept(1,a)).toThrow("Social contact unavailable");
  remove(0,a);expect(relationships(0)[0]!.relationshipId).toBe(b);
  accept(1,b);remove(0,b);expect(relationships(1)).toEqual([]);
});
it("directional reciprocal blocks atomically remove relationships and do not restore them",()=>{
  const {test,internal,ids,request,accept,block,unblock,relationships,blocks}=setup();
  request(0,1);accept(1,relationships(0)[0]!.relationshipId);
  block(0,1);block(0,1);
  expect(relationships(0)).toEqual([]);expect(relationships(1)).toEqual([]);
  expect(blocks(0)).toHaveLength(1);expect(blocks(1)).toEqual([]);expect(blocks(2)).toEqual([]);
  const a=blocks(0)[0]!.blockId;
  expect(()=>request(1,0)).toThrow("Social contact unavailable");
  expect(()=>request(0,1)).toThrow("Social contact unavailable");
  block(1,0);
  const b=blocks(1)[0]!.blockId;
  unblock(1,a);expect(blocks(0)).toHaveLength(1);
  unblock(0,a);expect(blocks(1)).toHaveLength(1);
  expect(test.withReducerTx(internal,ctx=>socialContactAllowed(ctx,ids[0]!,ids[1]!))).toBe(false);
  unblock(1,b);
  expect(test.db.socialBlock.count()).toBe(0n);
  expect(relationships(0)).toEqual([]);
  block(0,1);unblock(0,a);expect(blocks(0)).toHaveLength(1);
  unblock(0,blocks(0)[0]!.blockId);request(1,0);
  expect(relationships(0)[0]!.state).toBe("incoming");
});
it("guest, internal, self and nonexistent target cannot allocate social rows or quotas",()=>{
  const {test,internal,players,ids}=setup();
  for(const actor of [internal,players[4]!])expect(()=>test.withReducerTx(actor,ctx=>mod.requestFriend(ctx,{targetId:ids[0]!}))).toThrow();
  expect(()=>test.withReducerTx(players[0]!,ctx=>mod.requestFriend(ctx,{targetId:ids[0]!}))).toThrow("Social contact unavailable");
  expect(()=>test.withReducerTx(players[0]!,ctx=>mod.blockPlayer(ctx,{targetId:99999n}))).toThrow("Social contact unavailable");
  expect(test.db.socialRelationship.count()).toBe(0n);
  expect(test.db.socialBlock.count()).toBe(0n);
  expect(test.db.admissionWindow.key.find("global:social_request")).toBeNull();
});
it("admission pause denies new contacts and acceptance but permits removal and blocking",()=>{
  const {test,internal,request,accept,block,unblock,remove,relationships,blocks}=setup();
  request(0,1);const id=relationships(0)[0]!.relationshipId;
  test.withReducerTx(internal,ctx=>ctx.db.admissionControl.insert({id:0,paused:true}));
  expect(()=>request(2,0)).toThrow("paused");
  expect(()=>accept(1,id)).toThrow("paused");
  remove(0,id);block(0,1);expect(blocks(0)).toHaveLength(1);
  unblock(0,blocks(0)[0]!.blockId);expect(blocks(0)).toEqual([]);
});
it("incoming pending cap is distinct from friend cap and independent block ownership",()=>{
  const {test,internal,ids,request,block,relationships,blocks}=setup();
  test.withReducerTx(internal,ctx=>{
    for(let i=0;i<rules.maxIncoming;i++){
      const peer=1000n+BigInt(i);
      ctx.db.socialRelationship.insert({id:0n,pairKey:socialPairKey(peer,ids[0]!),requesterId:peer,recipientId:ids[0]!,state:"pending",createdAtUs:0n,updatedAtUs:0n});
    }
  });
  expect(()=>request(1,0)).toThrow("Social contact unavailable");
  request(0,1);expect(relationships(0)[0]?.state).toBe("outgoing");
  block(0,1);expect(blocks(0)).toHaveLength(1);
  expect(test.db.socialRelationship.count()).toBe(BigInt(rules.maxIncoming));
});
it("friend cap checked again at acceptance, quotas atomic and duplicate no-op",()=>{
  const {test,internal,ids,request,accept,relationships}=setup();
  request(0,1);const id=relationships(0)[0]!.relationshipId;
  test.withReducerTx(internal,ctx=>{
    for(let i=0;i<rules.maxFriends;i++){
      const peer=2000n+BigInt(i);
      ctx.db.socialRelationship.insert({id:0n,pairKey:socialPairKey(peer,ids[1]!),requesterId:peer,recipientId:ids[1]!,state:"friend",createdAtUs:0n,updatedAtUs:0n});
    }
    const key="account:social_request:"+ids[2];
    ctx.db.admissionWindow.insert({key,accepted:rules.maxRequestsPerAccountHour,windowStartUs:utcWindowStart(ctx.timestamp.microsSinceUnixEpoch,ADMISSION_WINDOWS.hourUs)});
  });
  expect(()=>accept(1,id)).toThrow("Social contact unavailable");
  expect(relationships(0)[0]!.state).toBe("outgoing");
  expect(()=>request(2,3)).toThrow("rate limit");
  expect(test.db.admissionWindow.key.find("global:social_request")?.accepted).toBe(1);
  expect(relationships(2)).toEqual([]);
  request(0,1);expect(test.db.admissionWindow.key.find("global:social_request")?.accepted).toBe(1);
});
it("block cap is owner-scoped; incoming blocks never limit self-protection",()=>{
  const {test,internal,ids,block,blocks}=setup();
  test.withReducerTx(internal,ctx=>{
    for(let i=0;i<rules.maxBlocks;i++){
      const peer=3000n+BigInt(i);
      ctx.db.socialBlock.insert({id:0n,directionKey:socialDirectionKey(peer,ids[0]!),ownerId:peer,targetId:ids[0]!,createdAtUs:0n});
    }
  });
  block(0,1);expect(blocks(0)).toHaveLength(1);
  test.withReducerTx(internal,ctx=>{
    for(let i=0;i<rules.maxBlocks-1;i++){
      const peer=4000n+BigInt(i);
      ctx.db.socialBlock.insert({id:0n,directionKey:socialDirectionKey(ids[0]!,peer),ownerId:ids[0]!,targetId:peer,createdAtUs:0n});
    }
  });
  expect(blocks(0)).toHaveLength(rules.maxBlocks);
  expect(()=>block(0,2)).toThrow("capacity");
  block(0,1);expect(blocks(0)).toHaveLength(rules.maxBlocks);
});
