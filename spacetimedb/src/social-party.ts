import {ScheduleAt} from "spacetimedb";
import {SenderError,t,type ReducerCtx} from "spacetimedb/server";
import spacetimedb,{partyExpiry,partyInviteExpiry} from "./schema.ts";
import {PARTY_RULES as rules} from "./sim/party-policy.ts";
import {ADMISSION_WINDOWS} from "./sim/admission-policy.ts";
import {consumeAdmissionWindow,requireAdmissionOpen} from "./match-admission.ts";
import {socialContactAllowed} from "./social-access.ts";
import {socialPairKey,validSocialPair} from "./sim/social-policy.ts";
import {notifySocial} from "./social-notifications.ts";
import {partyMembers,partyInvites,deletePartyInvite,closeParty,bumpPartyRevision,removePartyMember} from "./party-lifecycle.ts";
type Ctx=ReducerCtx<typeof spacetimedb.schemaType>;
const unavailable=()=>new SenderError("Party unavailable");
export function partyCaller(ctx:Ctx){
  if(ctx.senderAuth.isInternal)throw new SenderError("Player identity required");
  const account=ctx.db.playerAccount.identity.find(ctx.sender);
  if(!account||!ctx.db.playerProfile.accountId.find(account.id))throw new SenderError("Registered profile required");
  return account.id;
}
export function requirePartyEnabled(ctx:Ctx){
  if(!ctx.db.partyControl.id.find(0)?.enabled)throw unavailable();
  requireAdmissionOpen(ctx);
}
export function liveParty(ctx:Ctx,partyId:bigint){
  const p=ctx.db.socialParty.id.find(partyId);
  if(!p||p.expiresAtUs<=ctx.timestamp.microsSinceUnixEpoch)throw unavailable();
  return p;
}
export const createSocialParty=spacetimedb.reducer({},ctx=>{
  const actor=partyCaller(ctx);requirePartyEnabled(ctx);
  const old=ctx.db.partyMember.accountId.find(actor);
  if(old){
    const p=ctx.db.socialParty.id.find(old.partyId);
    if(!p)throw Error("Missing party");
    if(p.expiresAtUs>ctx.timestamp.microsSinceUnixEpoch)return;
    closeParty(ctx,p.id);
  }
  if(ctx.db.socialParty.count()>=BigInt(rules.maxParties))throw new SenderError("Party capacity reached");
  consumeAdmissionWindow(ctx,"global:party_create",ADMISSION_WINDOWS.hourUs,rules.globalCreatesPerHour,"Party rate limit reached");
  consumeAdmissionWindow(ctx,"account:party_create:"+actor,ADMISSION_WINDOWS.hourUs,rules.maxCreatesPerHour,"Party rate limit reached");
  const now=ctx.timestamp.microsSinceUnixEpoch,expiresAtUs=now+rules.partyTtlUs;
  const p=ctx.db.socialParty.insert({id:0n,leaderId:actor,revision:1,expiresAtUs,lastMatchId:0n});
  ctx.db.partyMember.insert({accountId:actor,partyId:p.id,joinedAtUs:now,readyRevision:0});
  ctx.db.partyExpiry.insert({scheduledId:0n,partyId:p.id,dueAtUs:expiresAtUs,scheduledAt:ScheduleAt.time(expiresAtUs)});
});
export const invitePartyFriend=spacetimedb.reducer({partyId:t.u64(),targetId:t.u64()},(ctx,{partyId,targetId})=>{
  const actor=partyCaller(ctx);requirePartyEnabled(ctx);
  const p=liveParty(ctx,partyId);
  if(p.leaderId!==actor||ctx.db.partyMember.accountId.find(actor)?.partyId!==partyId||
     !validSocialPair(actor,targetId)||!ctx.db.playerProfile.accountId.find(targetId)||
     ctx.db.partyMember.accountId.find(targetId))throw unavailable();
  const rel=ctx.db.socialRelationship.pairKey.find(socialPairKey(actor,targetId));
  if(rel?.state!=="friend")throw unavailable();
  const members=partyMembers(ctx,partyId);
  if(members.length>=rules.maxMembers||members.some(m=>!socialContactAllowed(ctx,m.accountId,targetId)))throw unavailable();
  const now=ctx.timestamp.microsSinceUnixEpoch,pairKey=partyId+":"+targetId;
  const existing=ctx.db.partyInvite.pairKey.find(pairKey);
  if(existing&&existing.expiresAtUs>now&&existing.revision===p.revision)return;
  if(existing)deletePartyInvite(ctx,existing.id);
  const pending=partyInvites(ctx,partyId);
  for(const i of pending)if(i.expiresAtUs<=now)deletePartyInvite(ctx,i.id);
  if(pending.filter(i=>i.expiresAtUs>now).length>=rules.maxInvitesPerParty)throw unavailable();
  let seen=0,active=0;
  const expired:bigint[]=[];
  for(const i of ctx.db.partyInvite.recipientId.filter(targetId)){
    if(++seen>rules.maxInvitesPerRecipient)throw Error("Invite recipient bound violated");
    if(i.expiresAtUs<=now)expired.push(i.id);else active++;
  }
  for(const id of expired)deletePartyInvite(ctx,id);
  if(active>=rules.maxInvitesPerRecipient)throw unavailable();
  consumeAdmissionWindow(ctx,"global:party_invite",ADMISSION_WINDOWS.hourUs,rules.globalInvitesPerHour,"Party invite rate limit reached");
  consumeAdmissionWindow(ctx,"account:party_invite:"+actor,ADMISSION_WINDOWS.hourUs,rules.maxInvitesPerHour,"Party invite rate limit reached");
  const expiresAtUs=now+rules.inviteTtlUs<p.expiresAtUs?now+rules.inviteTtlUs:p.expiresAtUs;
  const invite=ctx.db.partyInvite.insert({id:0n,pairKey,partyId,recipientId:targetId,inviterId:actor,revision:p.revision,expiresAtUs});
  ctx.db.partyInviteExpiry.insert({scheduledId:0n,inviteId:invite.id,dueAtUs:expiresAtUs,scheduledAt:ScheduleAt.time(expiresAtUs)});
  notifySocial(ctx,targetId,actor,"party-invite",invite.id);
});
export const acceptPartyInvite=spacetimedb.reducer({inviteId:t.u64()},(ctx,{inviteId})=>{
  const actor=partyCaller(ctx);requirePartyEnabled(ctx);
  const i=ctx.db.partyInvite.id.find(inviteId),now=ctx.timestamp.microsSinceUnixEpoch;
  if(!i||i.recipientId!==actor||i.expiresAtUs<=now||ctx.db.partyMember.accountId.find(actor))throw unavailable();
  const p=liveParty(ctx,i.partyId),members=partyMembers(ctx,p.id);
  if(p.revision!==i.revision||p.leaderId!==i.inviterId||members.length>=rules.maxMembers||
     !members.some(m=>m.accountId===p.leaderId)||members.some(m=>!socialContactAllowed(ctx,actor,m.accountId))||
     ctx.db.socialRelationship.pairKey.find(socialPairKey(actor,p.leaderId))?.state!=="friend")throw unavailable();
  ctx.db.partyMember.insert({accountId:actor,partyId:p.id,joinedAtUs:now,readyRevision:0});
  bumpPartyRevision(ctx,p.id);
  // Remove other incoming invitations: bounded owner index, not a global scan.
  const others=[];
  for(const row of ctx.db.partyInvite.recipientId.filter(actor)){
    if(others.length>=rules.maxInvitesPerRecipient)throw Error("Invite recipient bound violated");
    others.push(row);
  }
  for(const row of others)deletePartyInvite(ctx,row.id);
});
export const declinePartyInvite=spacetimedb.reducer({inviteId:t.u64()},(ctx,{inviteId})=>{
  const actor=partyCaller(ctx),i=ctx.db.partyInvite.id.find(inviteId);
  if(i?.recipientId===actor||i?.inviterId===actor)deletePartyInvite(ctx,inviteId);
});
export const leaveSocialParty=spacetimedb.reducer({partyId:t.u64()},(ctx,{partyId})=>removePartyMember(ctx,partyId,partyCaller(ctx)));
export const kickPartyMember=spacetimedb.reducer({partyId:t.u64(),targetId:t.u64()},(ctx,{partyId,targetId})=>{
  const actor=partyCaller(ctx),p=liveParty(ctx,partyId);
  if(p.leaderId!==actor||actor===targetId)throw unavailable();
  removePartyMember(ctx,partyId,targetId);
});
export const disbandSocialParty=spacetimedb.reducer({partyId:t.u64()},(ctx,{partyId})=>{
  const actor=partyCaller(ctx),p=ctx.db.socialParty.id.find(partyId);
  if(p?.leaderId===actor)closeParty(ctx,partyId);
});
export const setPartyReady=spacetimedb.reducer({partyId:t.u64(),revision:t.u32(),ready:t.bool()},(ctx,{partyId,revision,ready})=>{
  const actor=partyCaller(ctx);if(ready)requirePartyEnabled(ctx);
  const p=liveParty(ctx,partyId),m=ctx.db.partyMember.accountId.find(actor);
  if(p.revision!==revision||m?.partyId!==partyId)throw unavailable();
  if(!ready&&ctx.db.partyQueueBundle.partyId.find(partyId)){
    bumpPartyRevision(ctx,partyId);return;
  }
  const value=ready?revision:0;
  if(m.readyRevision!==value)ctx.db.partyMember.accountId.update({...m,readyRevision:value});
});
export const expireSocialParty=spacetimedb.reducer({onSchedule:partyExpiry},{arg:partyExpiry.rowType},(ctx,{arg})=>{
  if(!ctx.senderAuth.isInternal)throw Error("Party expiry is internal-only");
  const row=ctx.db.partyExpiry.scheduledId.find(arg.scheduledId);
  if(!row||row.partyId!==arg.partyId||row.dueAtUs!==arg.dueAtUs)return;
  if(ctx.timestamp.microsSinceUnixEpoch<row.dueAtUs)throw Error("Party expiry not due");
  closeParty(ctx,row.partyId);
});
export const expirePartyInvite=spacetimedb.reducer({onSchedule:partyInviteExpiry},{arg:partyInviteExpiry.rowType},(ctx,{arg})=>{
  if(!ctx.senderAuth.isInternal)throw Error("Party invite expiry is internal-only");
  const row=ctx.db.partyInviteExpiry.scheduledId.find(arg.scheduledId);
  if(!row||row.inviteId!==arg.inviteId||row.dueAtUs!==arg.dueAtUs)return;
  if(ctx.timestamp.microsSinceUnixEpoch<row.dueAtUs)throw Error("Party invite expiry not due");
  deletePartyInvite(ctx,row.inviteId);
});
