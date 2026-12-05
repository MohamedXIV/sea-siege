import { t,SenderError,type ReducerCtx } from "spacetimedb/server";
import spacetimedb from "./schema.ts";
import { NOTIFICATION_RULES as rules,PARTY_RULES } from "./sim/party-policy.ts";
import { socialContactAllowed } from "./social-access.ts";
import { socialPairKey } from "./sim/social-policy.ts";
type Ctx=ReducerCtx<typeof spacetimedb.schemaType>;
type NoticeKind="friend-request"|"friend-accepted"|"party-invite";
/** Server-internal, synchronous best-effort bounded inbox. Source rows are
 * canonical. Evict read first, otherwise oldest; no idle sweep. */
export function notifySocial(ctx:Ctx,recipientId:bigint,actorId:bigint,kind:NoticeKind,sourceId:bigint){
  if(!socialContactAllowed(ctx,recipientId,actorId))return;
  const eventKey=recipientId+":"+kind+":"+sourceId;
  if(ctx.db.socialNotification.eventKey.find(eventKey))return;
  const rows=[];
  for(const row of ctx.db.socialNotification.recipientId.filter(recipientId)){
    if(rows.length>=rules.maxInbox)throw Error("Notification bound violated");
    rows.push(row);
  }
  if(rows.length===rules.maxInbox){
    rows.sort((a,b)=>a.read!==b.read?(a.read?-1:1):a.id<b.id?-1:1);
    ctx.db.socialNotification.id.delete(rows[0]!.id);
  }
  ctx.db.socialNotification.insert({id:0n,eventKey,recipientId,actorId,kind,sourceId,createdAtUs:ctx.timestamp.microsSinceUnixEpoch,read:false});
}
function caller(ctx:Ctx){
  if(ctx.senderAuth.isInternal)throw new SenderError("Player identity required");
  const account=ctx.db.playerAccount.identity.find(ctx.sender);
  if(!account||!ctx.db.playerProfile.accountId.find(account.id))throw new SenderError("Registered profile required");
  return account.id;
}
export const markNotificationRead=spacetimedb.reducer({notificationId:t.u64()},(ctx,{notificationId})=>{
  const id=caller(ctx),row=ctx.db.socialNotification.id.find(notificationId);
  if(row?.recipientId===id&&!row.read)ctx.db.socialNotification.id.update({...row,read:true});
});
export const dismissNotification=spacetimedb.reducer({notificationId:t.u64()},(ctx,{notificationId})=>{
  const id=caller(ctx);
  if(ctx.db.socialNotification.id.find(notificationId)?.recipientId===id)ctx.db.socialNotification.id.delete(notificationId);
});
const projection=t.row("SocialInboxProjection",{
  notificationId:t.u64().primaryKey(),kind:t.string(),actorId:t.u64(),handle:t.string(),sourceId:t.u64(),read:t.bool(),
});
/** Actionable notifications reflect current canonical state; a removed,
 * accepted, expired or blocked invitation never becomes a new invitation. */
export const mySocialNotifications=spacetimedb.view({name:"my_social_notifications",public:true},t.array(projection),ctx=>{
  const account=ctx.db.playerAccount.identity.find(ctx.sender);
  if(!account||!ctx.db.playerProfile.accountId.find(account.id))return [];
  const rows:{notificationId:bigint;kind:string;actorId:bigint;handle:string;sourceId:bigint;read:boolean}[]=[];
  let seen=0;
  for(const row of ctx.db.socialNotification.recipientId.filter(account.id)){
    if(++seen>rules.maxInbox)throw Error("Notification bound violated");
    if(!socialContactAllowed(ctx,account.id,row.actorId))continue;
    const profile=ctx.db.playerProfile.accountId.find(row.actorId);
    if(!profile)continue;
    if(row.kind==="party-invite"){
      const invite=ctx.db.partyInvite.id.find(row.sourceId);
      const party=invite&&ctx.db.socialParty.id.find(invite.partyId);
      if(!invite||invite.recipientId!==account.id||invite.inviterId!==row.actorId||!party||
         party.revision!==invite.revision||party.leaderId!==invite.inviterId||ctx.db.partyMember.accountId.find(account.id)||
         ctx.db.socialRelationship.pairKey.find(socialPairKey(account.id,invite.inviterId))?.state!=="friend")continue;
      let allowed=true,n=0;
      for(const m of ctx.db.partyMember.partyId.filter(party.id)){
        if(++n>PARTY_RULES.maxMembers)throw Error("Party bound violated");
        if(!socialContactAllowed(ctx,account.id,m.accountId))allowed=false;
      }
      if(!allowed)continue;
    }else{
      const rel=ctx.db.socialRelationship.id.find(row.sourceId);
      if(!rel)continue;
      if(row.kind==="friend-request"){
        if(rel.state!=="pending"||rel.requesterId!==row.actorId||rel.recipientId!==account.id)continue;
      }else if(row.kind==="friend-accepted"){
        if(rel.state!=="friend"||rel.requesterId!==account.id||rel.recipientId!==row.actorId)continue;
      }else continue;
    }
    rows.push({notificationId:row.id,kind:row.kind,actorId:row.actorId,handle:profile.handle,sourceId:row.sourceId,read:row.read});
  }
  return rows.sort((a,b)=>a.notificationId>b.notificationId?-1:a.notificationId<b.notificationId?1:0);
});
