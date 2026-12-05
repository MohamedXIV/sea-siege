import { t, SenderError, type ReducerCtx } from "spacetimedb/server";
import spacetimedb from "./schema.ts";
import { consumeAdmissionWindow,requireAdmissionOpen } from "./match-admission.ts";
import { ADMISSION_WINDOWS } from "./sim/admission-policy.ts";
import { SOCIAL_RULES as rules,socialPairKey,socialDirectionKey,validSocialPair,relationshipPerspective } from "./sim/social-policy.ts";
import { socialContactAllowed } from "./social-access.ts";
import { notifySocial } from "./social-notifications.ts";
import { leaveSharedPartyOnBlock,revokeContactPartyInvites } from "./party-lifecycle.ts";

type Ctx=ReducerCtx<typeof spacetimedb.schemaType>;
function ownAccount(ctx:Ctx):bigint{
  if(ctx.senderAuth.isInternal)throw new SenderError("Player identity required");
  const account=ctx.db.playerAccount.identity.find(ctx.sender);
  if(!account||!ctx.db.playerProfile.accountId.find(account.id))throw new SenderError("Registered profile required");
  return account.id;
}
const unavailable=()=>new SenderError("Social contact unavailable");
function requireTarget(ctx:Ctx,actor:bigint,target:bigint):void{
  if(!validSocialPair(actor,target)||!ctx.db.playerAccount.id.find(target)||
     !ctx.db.playerProfile.accountId.find(target))throw unavailable();
}
type RelationshipCounts={friend:number;incoming:number;outgoing:number};
/** Indexed reads; no global scan or mutable drift-prone counters. */
function countRelationships(ctx:Ctx,accountId:bigint):RelationshipCounts{
  const counts={friend:0,incoming:0,outgoing:0};
  let seen=0;
  const add=(row:{id:bigint;requesterId:bigint;recipientId:bigint;state:string})=>{
    if(++seen>rules.maxFriends+rules.maxIncoming+rules.maxOutgoing)throw Error("Social relationship bound violated");
    const kind=relationshipPerspective(row,accountId);
    if(!kind)throw Error("Invalid relationship state");
    counts[kind]++;
  };
  for(const row of ctx.db.socialRelationship.requesterId.filter(accountId))add(row);
  for(const row of ctx.db.socialRelationship.recipientId.filter(accountId))add(row);
  return counts;
}

/** Duplicate/crossed requests are safe; acceptance is explicitly recipient
 * authorized by generation ID, not a blind reverse add. */
export const requestFriend=spacetimedb.reducer({targetId:t.u64()},(ctx,{targetId})=>{
  const actor=ownAccount(ctx);
  requireTarget(ctx,actor,targetId);
  if(!socialContactAllowed(ctx,actor,targetId))throw unavailable();
  const pairKey=socialPairKey(actor,targetId);
  const existing=ctx.db.socialRelationship.pairKey.find(pairKey);
  if(existing){
    if(existing.state==="friend"||(existing.state==="pending"&&existing.requesterId===actor))return;
    if(existing.state==="pending")throw new SenderError("Respond to the existing friend request");
    throw Error("Invalid relationship state");
  }
  requireAdmissionOpen(ctx);
  const own=countRelationships(ctx,actor),peer=countRelationships(ctx,targetId);
  if(own.outgoing>=rules.maxOutgoing||peer.incoming>=rules.maxIncoming||
     own.friend>=rules.maxFriends||peer.friend>=rules.maxFriends)throw unavailable();
  consumeAdmissionWindow(ctx,"global:social_request",ADMISSION_WINDOWS.hourUs,rules.maxRequestsGlobalHour,"Friend request rate limit reached");
  consumeAdmissionWindow(ctx,"account:social_request:"+actor,ADMISSION_WINDOWS.hourUs,rules.maxRequestsPerAccountHour,"Friend request rate limit reached");
  const now=ctx.timestamp.microsSinceUnixEpoch;
  const row=ctx.db.socialRelationship.insert({id:0n,pairKey,requesterId:actor,recipientId:targetId,state:"pending",createdAtUs:now,updatedAtUs:now});
  notifySocial(ctx,targetId,actor,"friend-request",row.id);
});
export const acceptFriend=spacetimedb.reducer({relationshipId:t.u64()},(ctx,{relationshipId})=>{
  const actor=ownAccount(ctx);
  const row=ctx.db.socialRelationship.id.find(relationshipId);
  if(!row||row.recipientId!==actor)throw unavailable();
  if(!socialContactAllowed(ctx,actor,row.requesterId))throw unavailable();
  if(row.state==="friend")return;
  if(row.state!=="pending")throw unavailable();
  requireTarget(ctx,actor,row.requesterId);
  requireAdmissionOpen(ctx);
  if(countRelationships(ctx,actor).friend>=rules.maxFriends||
     countRelationships(ctx,row.requesterId).friend>=rules.maxFriends)throw unavailable();
  ctx.db.socialRelationship.id.update({...row,state:"friend",updatedAtUs:ctx.timestamp.microsSinceUnixEpoch});
  notifySocial(ctx,row.requesterId,actor,"friend-accepted",row.id);
});
/** Cancel outgoing, decline incoming, remove accepted. No effect on blocks.
 * Missing or another actor's generation is a uniform no-op. */
export const removeFriend=spacetimedb.reducer({relationshipId:t.u64()},(ctx,{relationshipId})=>{
  const actor=ownAccount(ctx);
  const row=ctx.db.socialRelationship.id.find(relationshipId);
  if(!row||(row.requesterId!==actor&&row.recipientId!==actor))return;
  ctx.db.socialRelationship.id.delete(row.id);
  revokeContactPartyInvites(ctx,row.requesterId,row.recipientId);
});
/** Safety actions available during admission pause. A block removes any
 * relationship atomically; incoming blocks never consume owner's cap. */
export const blockPlayer=spacetimedb.reducer({targetId:t.u64()},(ctx,{targetId})=>{
  const actor=ownAccount(ctx);
  requireTarget(ctx,actor,targetId);
  const directionKey=socialDirectionKey(actor,targetId);
  if(ctx.db.socialBlock.directionKey.find(directionKey))return;
  let count=0;
  for(const _ of ctx.db.socialBlock.ownerId.filter(actor))if(++count>=rules.maxBlocks)throw new SenderError("Block list capacity reached");
  consumeAdmissionWindow(ctx,"account:social_block:"+actor,ADMISSION_WINDOWS.hourUs,rules.maxBlocksPerAccountHour,"Block action rate limit reached");
  const old=ctx.db.socialRelationship.pairKey.find(socialPairKey(actor,targetId));
  if(old)ctx.db.socialRelationship.id.delete(old.id);
  ctx.db.socialBlock.insert({id:0n,directionKey,ownerId:actor,targetId,createdAtUs:ctx.timestamp.microsSinceUnixEpoch});
  revokeContactPartyInvites(ctx,actor,targetId);
  leaveSharedPartyOnBlock(ctx,actor,targetId);
});
export const unblockPlayer=spacetimedb.reducer({blockId:t.u64()},(ctx,{blockId})=>{
  const actor=ownAccount(ctx);
  const row=ctx.db.socialBlock.id.find(blockId);
  if(row?.ownerId===actor)ctx.db.socialBlock.id.delete(blockId);
});
