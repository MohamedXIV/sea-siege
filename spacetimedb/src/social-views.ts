import { t } from "spacetimedb/server";
import spacetimedb from "./schema.ts";
import { SOCIAL_RULES as rules,relationshipPerspective,socialDirectionKey } from "./sim/social-policy.ts";

const relationshipRow=t.row("MySocialRelationship",{
  relationshipId:t.u64().primaryKey(),accountId:t.u64(),handle:t.string(),state:t.string(),
});
const blockRow=t.row("MySocialBlock",{
  blockId:t.u64().primaryKey(),accountId:t.u64(),handle:t.string(),
});

/** Caller-only bounded view; no timestamps, identities, incoming block list,
 * connection details or presence from non-friends. */
export const mySocialRelationships=spacetimedb.view({name:"my_social_relationships",public:true},t.array(relationshipRow),ctx=>{
  const account=ctx.db.playerAccount.identity.find(ctx.sender);
  if(!account||!ctx.db.playerProfile.accountId.find(account.id))return [];
  const result:{relationshipId:bigint;accountId:bigint;handle:string;state:string}[]=[];
  let seen=0;
  for(const rows of [ctx.db.socialRelationship.requesterId.filter(account.id),ctx.db.socialRelationship.recipientId.filter(account.id)]){
    for(const row of rows){
      if(++seen>rules.maxFriends+rules.maxIncoming+rules.maxOutgoing)throw Error("Social relationship bound violated");
      const state=relationshipPerspective(row,account.id);
      const peer=row.requesterId===account.id?row.recipientId:row.requesterId;
      if(!state||peer===account.id)continue;
      if(ctx.db.socialBlock.directionKey.find(socialDirectionKey(account.id,peer))||
         ctx.db.socialBlock.directionKey.find(socialDirectionKey(peer,account.id)))continue;
      const profile=ctx.db.playerProfile.accountId.find(peer);
      if(profile)result.push({relationshipId:row.id,accountId:peer,handle:profile.handle,state});
    }
  }
  return result.sort((a,b)=>a.relationshipId<b.relationshipId?-1:a.relationshipId>b.relationshipId?1:0);
});
export const mySocialBlocks=spacetimedb.view({name:"my_social_blocks",public:true},t.array(blockRow),ctx=>{
  const account=ctx.db.playerAccount.identity.find(ctx.sender);
  if(!account||!ctx.db.playerProfile.accountId.find(account.id))return [];
  const result:{blockId:bigint;accountId:bigint;handle:string}[]=[];
  for(const row of ctx.db.socialBlock.ownerId.filter(account.id)){
    if(result.length>=rules.maxBlocks)throw Error("Social block bound violated");
    // Missing profile still leaves an unblockable-by-ID item, not hidden.
    result.push({blockId:row.id,accountId:row.targetId,handle:ctx.db.playerProfile.accountId.find(row.targetId)?.handle??""});
  }
  return result.sort((a,b)=>a.blockId<b.blockId?-1:a.blockId>b.blockId?1:0);
});

const friendPresenceRow=t.row("FriendPresenceProjection",{accountId:t.u64().primaryKey(),online:t.bool()});
/** Accepted friends only. Online means at least one retained opt-in lease,
 * not transport truth. Expiry is eventually consistent if scheduler delayed. */
export const myFriendPresence=spacetimedb.view({name:"my_friend_presence",public:true},t.array(friendPresenceRow),ctx=>{
  const account=ctx.db.playerAccount.identity.find(ctx.sender);
  if(!account||!ctx.db.playerProfile.accountId.find(account.id))return [];
  const result:{accountId:bigint;online:boolean}[]=[];
  let seen=0;
  for(const rows of [ctx.db.socialRelationship.requesterId.filter(account.id),ctx.db.socialRelationship.recipientId.filter(account.id)]){
    for(const row of rows){
      if(++seen>rules.maxFriends+rules.maxIncoming+rules.maxOutgoing)throw Error("Social relationship bound violated");
      if(relationshipPerspective(row,account.id)!=="friend")continue;
      const peer=row.requesterId===account.id?row.recipientId:row.requesterId;
      if(peer===account.id||!ctx.db.playerProfile.accountId.find(peer)||
         ctx.db.socialBlock.directionKey.find(socialDirectionKey(account.id,peer))||
         ctx.db.socialBlock.directionKey.find(socialDirectionKey(peer,account.id)))continue;
      let online=false;
      for(const _ of ctx.db.socialPresenceSession.accountId.filter(peer)){online=true;break;}
      if(result.length>=rules.maxFriends)throw Error("Friend capacity invariant violated");
      result.push({accountId:peer,online});
    }
  }
  return result.sort((a,b)=>a.accountId<b.accountId?-1:a.accountId>b.accountId?1:0);
});
