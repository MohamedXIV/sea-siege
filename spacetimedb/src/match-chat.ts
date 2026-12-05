import {ScheduleAt} from "spacetimedb";
import {SenderError,t,type ReducerCtx} from "spacetimedb/server";
import spacetimedb,{chatExpiry} from "./schema.ts";
import { CHAT_RULES as rules,normalizeChatBody,validChatNonce } from "./sim/chat-policy.ts";
import { ADMISSION_WINDOWS } from "./sim/admission-policy.ts";
import { consumeAdmissionWindow,requireAdmissionOpen } from "./match-admission.ts";
import { chatAccount,chatMatch,chatVisible,requireChatEnabled } from "./chat-access.ts";
type Ctx=ReducerCtx<typeof spacetimedb.schemaType>;
/** Internal deletion primitive: message and scheduled expiry removed atomically. */
export function deleteMessage(ctx:Ctx,id:bigint){
  const timer=ctx.db.chatExpiry.messageId.find(id);
  if(timer)ctx.db.chatExpiry.scheduledId.delete(timer.scheduledId);
  ctx.db.chatMessage.id.delete(id);
}
function matchMessages(ctx:Ctx,matchId:bigint){
  const rows=[];
  for(const row of ctx.db.chatMessage.matchId.filter(matchId)){
    if(rows.length>=rules.maxHistory)throw Error("Chat history bound violated");
    rows.push(row);
  }
  return rows.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
}
export const sendMatchChat=spacetimedb.reducer({matchId:t.u64(),nonce:t.string(),body:t.string()},(ctx,{matchId,nonce,body:input})=>{
  const account=chatAccount(ctx);requireChatEnabled(ctx);
  const match=chatMatch(ctx,matchId);
  if(!match||(match.phase!=="lobby"&&match.phase!=="active"))throw new SenderError("Chat unavailable");
  const body=normalizeChatBody(input);
  if(body===null||!validChatNonce(nonce))throw new SenderError("Invalid chat message");
  const now=ctx.timestamp.microsSinceUnixEpoch;
  const sanction=ctx.db.chatSanction.accountId.find(account.id);
  if(sanction&&sanction.untilUs>now)throw new SenderError("Chat sending restricted");
  const nonceKey=matchId+":"+account.id+":"+nonce;
  const prior=ctx.db.chatMessage.nonceKey.find(nonceKey);
  if(prior){
    if(prior.body===body)return;
    throw new SenderError("Chat nonce already used");
  }
  requireAdmissionOpen(ctx);
  consumeAdmissionWindow(ctx,"global:chat_send",rules.minuteUs,rules.globalSendsPerMinute,"Chat rate limit reached");
  consumeAdmissionWindow(ctx,"account:chat_send_min:"+account.id,rules.minuteUs,rules.sendsPerMinute,"Chat rate limit reached");
  consumeAdmissionWindow(ctx,"account:chat_send_hour:"+account.id,ADMISSION_WINDOWS.hourUs,rules.sendsPerHour,"Chat rate limit reached");
  const history=matchMessages(ctx,matchId);
  for(const row of history)if(row.expiresAtUs<=now)deleteMessage(ctx,row.id);
  const live=history.filter(row=>row.expiresAtUs>now);
  if(live.length>=rules.maxHistory)deleteMessage(ctx,live[0]!.id);
  if(ctx.db.chatMessage.count()>=BigInt(rules.maxStoredMessages))throw new SenderError("Chat capacity reached");
  const expiresAtUs=now+rules.messageTtlUs;
  const row=ctx.db.chatMessage.insert({id:0n,matchId,accountId:account.id,handle:account.handle,nonceKey,body,createdAtUs:now,expiresAtUs});
  ctx.db.chatExpiry.insert({scheduledId:0n,messageId:row.id,dueAtUs:expiresAtUs,scheduledAt:ScheduleAt.time(expiresAtUs)});
});
const historyRow=t.object("MatchChatHistoryItem",{messageId:t.u64(),accountId:t.u64(),handle:t.string(),body:t.string(),createdAtUs:t.i64()});
/** Explicit bounded read of ONE match. No global subscriptions or history
 * fan-out. Filtering is server-side, including retroactive block/mute. */
export const readMatchChat=spacetimedb.procedure({matchId:t.u64()},t.array(historyRow),(ctx,{matchId})=>ctx.withTx(tx=>{
  if(tx.senderAuth.isInternal)return [];
  const account=tx.db.playerAccount.identity.find(tx.sender);
  if(!account||!tx.db.playerProfile.accountId.find(account.id)||!tx.db.chatControl.id.find(0)?.enabled||!chatMatch(tx,matchId))return [];
  consumeAdmissionWindow(tx,"global:chat_read",rules.minuteUs,rules.globalReadsPerMinute,"Chat read rate limit reached");
  consumeAdmissionWindow(tx,"account:chat_read:"+account.id,rules.minuteUs,rules.readsPerMinute,"Chat read rate limit reached");
  const now=tx.timestamp.microsSinceUnixEpoch;
  return matchMessages(tx,matchId).filter(row=>row.expiresAtUs>now&&chatVisible(tx,account.id,row.accountId))
    .map(row=>({messageId:row.id,accountId:row.accountId,handle:row.handle,body:row.body,createdAtUs:row.createdAtUs}));
}));
export const expireMatchChat=spacetimedb.reducer({onSchedule:chatExpiry},{arg:chatExpiry.rowType},(ctx,{arg})=>{
  if(!ctx.senderAuth.isInternal)throw Error("Chat expiry is internal-only");
  const timer=ctx.db.chatExpiry.scheduledId.find(arg.scheduledId);
  if(!timer||timer.messageId!==arg.messageId||timer.dueAtUs!==arg.dueAtUs)return;
  if(ctx.timestamp.microsSinceUnixEpoch<timer.dueAtUs)throw Error("Chat expiry not due");
  const row=ctx.db.chatMessage.id.find(timer.messageId);
  if(row&&row.expiresAtUs!==timer.dueAtUs)throw Error("Chat expiry mismatch");
  deleteMessage(ctx,timer.messageId);
});
