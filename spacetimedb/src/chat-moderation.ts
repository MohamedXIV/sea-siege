import {SenderError,t,type ReducerCtx} from "spacetimedb/server";
import spacetimedb from "./schema.ts";
import { CHAT_RULES as rules,validReportReason,sanctionDuration } from "./sim/chat-policy.ts";
import { ADMISSION_WINDOWS } from "./sim/admission-policy.ts";
import { consumeAdmissionWindow } from "./match-admission.ts";
import { socialDirectionKey,validSocialPair } from "./sim/social-policy.ts";
import { chatAccount,chatMatch } from "./chat-access.ts";
import { deleteMessage } from "./match-chat.ts";
type Ctx=ReducerCtx<typeof spacetimedb.schemaType>;
function operator(ctx:Ctx,write:boolean){
  if(ctx.senderAuth.isInternal)throw new SenderError("Moderation access denied");
  const role=ctx.db.moderationOperator.identity.find(ctx.sender)?.role;
  if(role!=="enforcer"&&(write||role!=="reviewer"))throw new SenderError("Moderation access denied");
  return ctx.sender.toHexString();
}
export const muteChatPlayer=spacetimedb.reducer({targetId:t.u64()},(ctx,{targetId})=>{
  const account=chatAccount(ctx);
  if(!validSocialPair(account.id,targetId)||!ctx.db.playerProfile.accountId.find(targetId))throw new SenderError("Chat contact unavailable");
  const directionKey=socialDirectionKey(account.id,targetId);
  if(ctx.db.chatMute.directionKey.find(directionKey))return;
  let n=0;
  for(const _ of ctx.db.chatMute.ownerId.filter(account.id))if(++n>=rules.maxMutes)throw new SenderError("Mute capacity reached");
  consumeAdmissionWindow(ctx,"account:chat_mute:"+account.id,ADMISSION_WINDOWS.hourUs,rules.mutesPerHour,"Mute rate limit reached");
  ctx.db.chatMute.insert({id:0n,directionKey,ownerId:account.id,targetId});
});
export const unmuteChatPlayer=spacetimedb.reducer({muteId:t.u64()},(ctx,{muteId})=>{
  const account=chatAccount(ctx);
  if(ctx.db.chatMute.id.find(muteId)?.ownerId===account.id)ctx.db.chatMute.id.delete(muteId);
});
const muteRow=t.row("OwnChatMuteItem",{muteId:t.u64().primaryKey(),accountId:t.u64()});
export const myChatMutes=spacetimedb.view({name:"my_chat_mutes",public:true},t.array(muteRow),ctx=>{
  const account=ctx.db.playerAccount.identity.find(ctx.sender);
  if(!account||!ctx.db.playerProfile.accountId.find(account.id))return [];
  const rows:{muteId:bigint;accountId:bigint}[]=[];
  for(const row of ctx.db.chatMute.ownerId.filter(account.id)){
    if(rows.length>=rules.maxMutes)throw Error("Mute bound violated");
    rows.push({muteId:row.id,accountId:row.targetId});
  }
  return rows;
});
/** Report only real retained message in own match, not caller-supplied
 * evidence. Allowed after mute/block and during chat/admission pause.
 * No message content is returned; moderator evidence remains private. */
export const reportChatMessage=spacetimedb.reducer({messageId:t.u64(),reason:t.string()},(ctx,{messageId,reason})=>{
  const account=chatAccount(ctx);
  if(!validReportReason(reason))throw new SenderError("Invalid report reason");
  const msg=ctx.db.chatMessage.id.find(messageId),now=ctx.timestamp.microsSinceUnixEpoch;
  if(!msg||msg.accountId===account.id||msg.expiresAtUs<=now||!chatMatch(ctx,msg.matchId))throw new SenderError("Report unavailable");
  const reportKey=account.id+":"+messageId;
  if(ctx.db.chatReport.reportKey.find(reportKey))return;
  if(ctx.db.chatReport.count()>=BigInt(rules.maxReports))throw new SenderError("Report capacity reached");
  let count=0;
  for(const _ of ctx.db.chatReport.reporterId.filter(account.id))if(++count>=rules.maxReportsPerAccount)throw new SenderError("Report capacity reached");
  consumeAdmissionWindow(ctx,"global:chat_report",ADMISSION_WINDOWS.hourUs,rules.globalReportsPerHour,"Report rate limit reached");
  consumeAdmissionWindow(ctx,"account:chat_report:"+account.id,ADMISSION_WINDOWS.hourUs,rules.reportsPerHour,"Report rate limit reached");
  ctx.db.chatReport.insert({id:0n,reportKey,reporterId:account.id,targetId:msg.accountId,messageId,matchId:msg.matchId,body:msg.body,handle:msg.handle,
    messageAtUs:msg.createdAtUs,reportedAtUs:now,reason,state:"pending",decision:"",reviewedBy:"",reviewedAtUs:0n,revokedBy:"",revokedAtUs:0n});
});
const reportRow=t.object("ModerationCaseSummary",{reportId:t.u64(),targetId:t.u64(),matchId:t.u64(),messageId:t.u64(),body:t.string(),handle:t.string(),reason:t.string(),reportedAtUs:t.i64()});
export const listPendingChatReports=spacetimedb.procedure({},t.array(reportRow),(ctx)=>ctx.withTx(tx=>{
  const actor=operator(tx,false);
  consumeAdmissionWindow(tx,"operator:chat_review:"+actor,rules.minuteUs,rules.reviewsPerMinute,"Review rate limit reached");
  const rows=[];
  for(const r of tx.db.chatReport.state.filter("pending")){
    rows.push({reportId:r.id,targetId:r.targetId,matchId:r.matchId,messageId:r.messageId,body:r.body,handle:r.handle,reason:r.reason,reportedAtUs:r.reportedAtUs});
    if(rows.length>=rules.reviewPageSize)break;
  }
  return rows;
}));
/** Exact reviewed case only. No auto-sanction from report count or public
 * privilege grants. Do not shorten/replace a currently stronger sanction. */
export const resolveChatReport=spacetimedb.reducer({reportId:t.u64(),decision:t.string()},(ctx,{reportId,decision})=>{
  const actor=operator(ctx,true),duration=sanctionDuration(decision);
  if(duration===null)throw new SenderError("Invalid moderation decision");
  const row=ctx.db.chatReport.id.find(reportId);
  if(!row)throw new SenderError("Report unavailable");
  if(row.state==="resolved"){
    if(row.decision===decision)return;
    throw new SenderError("Report already resolved");
  }
  if(row.state!=="pending")throw Error("Invalid report state");
  const now=ctx.timestamp.microsSinceUnixEpoch;
  if(duration>0n){
    const old=ctx.db.chatSanction.accountId.find(row.targetId);
    if(old&&old.untilUs>now&&(old.kind==="chat-ban"&&decision==="mute"||old.untilUs>=now+duration))
      throw new SenderError("Existing stronger chat sanction");
    const next={accountId:row.targetId,reportId,kind:decision,untilUs:now+duration};
    if(old)ctx.db.chatSanction.accountId.update(next);else ctx.db.chatSanction.insert(next);
  }
  // Explicit remove, or a confirmed sanction, takes the offending message
  // out of all subsequent history reads. The report retains the exact evidence.
  // If already pruned, no new row can share this auto-inc message ID.
  if(decision!=="dismiss"){
    const message=ctx.db.chatMessage.id.find(row.messageId);
    if(message&&(message.accountId!==row.targetId||message.matchId!==row.matchId||
        message.body!==row.body||message.handle!==row.handle||message.createdAtUs!==row.messageAtUs))
      throw Error("Moderation evidence mismatch");
    if(message)deleteMessage(ctx,message.id);
  }
  ctx.db.chatReport.id.update({...row,state:"resolved",decision,reviewedBy:actor,reviewedAtUs:now});
});
/** Exact generation revoke, auditable in original report, never stale
 * revoke of a replacement sanction. No gameplay/account login change. */
export const revokeChatSanction=spacetimedb.reducer({reportId:t.u64()},(ctx,{reportId})=>{
  const actor=operator(ctx,true);
  const row=ctx.db.chatReport.id.find(reportId);
  if(!row||row.state!=="resolved"||row.revokedBy)return;
  const sanction=ctx.db.chatSanction.accountId.find(row.targetId);
  if(!sanction||sanction.reportId!==reportId)return;
  ctx.db.chatSanction.accountId.delete(row.targetId);
  ctx.db.chatReport.id.update({...row,revokedBy:actor,revokedAtUs:ctx.timestamp.microsSinceUnixEpoch});
});
