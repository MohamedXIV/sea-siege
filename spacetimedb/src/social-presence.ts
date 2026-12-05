import { ScheduleAt } from "spacetimedb";
import { SenderError,t,type ReducerCtx } from "spacetimedb/server";
import spacetimedb,{socialPresenceExpiry} from "./schema.ts";
import { PRESENCE_RULES as rules } from "./sim/social-policy.ts";
import { consumeAdmissionWindow,requireAdmissionOpen } from "./match-admission.ts";
import { ADMISSION_WINDOWS } from "./sim/admission-policy.ts";

type Ctx=ReducerCtx<typeof spacetimedb.schemaType>;
function ownConnection(ctx:Ctx){
  if(ctx.senderAuth.isInternal||!ctx.connectionId)throw new SenderError("Player connection required");
  const account=ctx.db.playerAccount.identity.find(ctx.sender);
  if(!account||!ctx.db.playerProfile.accountId.find(account.id))throw new SenderError("Registered profile required");
  return {accountId:account.id,key:ctx.connectionId.toHexString()};
}
function clearLease(ctx:Ctx,key:string){
  const timer=ctx.db.socialPresenceExpiry.connectionKey.find(key);
  if(timer)ctx.db.socialPresenceExpiry.scheduledId.delete(timer.scheduledId);
  ctx.db.socialPresenceSession.connectionKey.delete(key);
}
function armExpiry(ctx:Ctx,key:string,at:bigint){
  if(ctx.db.socialPresenceExpiry.connectionKey.find(key))return;
  ctx.db.socialPresenceExpiry.insert({scheduledId:0n,connectionKey:key,dueAtUs:at,scheduledAt:ScheduleAt.time(at)});
}

/** No caller-supplied account, session, time or status. Client explicitly
 * opts in; no guest/connect-hook row allocation and no automatic heartbeat. */
export const renewMySocialPresence=spacetimedb.reducer({},ctx=>{
  const {accountId,key}=ownConnection(ctx),now=ctx.timestamp.microsSinceUnixEpoch;
  let existing=ctx.db.socialPresenceSession.connectionKey.find(key);
  if(existing&&existing.accountId!==accountId)throw Error("Presence identity mismatch");
  if(existing&&existing.expiresAtUs<=now){clearLease(ctx,key);existing=null;}
  if(existing){
    if(now<existing.refreshedAtUs)throw Error("Presence clock moved backwards");
    if(now-existing.refreshedAtUs<rules.minRenewalUs)return;
    requireAdmissionOpen(ctx);
    ctx.db.socialPresenceSession.connectionKey.update({...existing,refreshedAtUs:now,expiresAtUs:now+rules.leaseUs});
    // Existing earlier one-shot observes the renewed lease and re-arms once.
    armExpiry(ctx,key,now+rules.leaseUs);
    return;
  }
  requireAdmissionOpen(ctx);
  let count=0;
  const expired:string[]=[];
  for(const row of ctx.db.socialPresenceSession.accountId.filter(accountId)){
    if(++count>rules.maxConnectionsPerAccount)throw Error("Presence connection bound violated");
    if(row.expiresAtUs<=now)expired.push(row.connectionKey);
  }
  if(count-expired.length>=rules.maxConnectionsPerAccount)throw new SenderError("Presence connection capacity reached");
  for(const old of expired)clearLease(ctx,old);
  consumeAdmissionWindow(ctx,"global:presence_start",ADMISSION_WINDOWS.hourUs,rules.maxStartsGlobalHour,"Presence rate limit reached");
  consumeAdmissionWindow(ctx,"account:presence_start:"+accountId,ADMISSION_WINDOWS.hourUs,rules.maxStartsPerAccountHour,"Presence rate limit reached");
  ctx.db.socialPresenceSession.insert({connectionKey:key,accountId,refreshedAtUs:now,expiresAtUs:now+rules.leaseUs});
  armExpiry(ctx,key,now+rules.leaseUs);
});
export const leaveMySocialPresence=spacetimedb.reducer({},ctx=>{
  const {accountId,key}=ownConnection(ctx);
  if(ctx.db.socialPresenceSession.connectionKey.find(key)?.accountId===accountId)clearLease(ctx,key);
});
/** Runtime lifecycle hook, not a public reducer. Exact connection removal;
 * other connections, account, matches, assignments and results unchanged. */
export const onSocialDisconnect=spacetimedb.clientDisconnected(ctx=>{
  if(!ctx.connectionId)return;
  const key=ctx.connectionId.toHexString(),row=ctx.db.socialPresenceSession.connectionKey.find(key);
  if(!row)return;
  const account=ctx.db.playerAccount.id.find(row.accountId);
  if(account?.identity.isEqual(ctx.sender))clearLease(ctx,key);
});
export const expireSocialPresence=spacetimedb.reducer({onSchedule:socialPresenceExpiry},{arg:socialPresenceExpiry.rowType},(ctx,{arg})=>{
  if(!ctx.senderAuth.isInternal)throw Error("Presence expiry is internal-only");
  const timer=ctx.db.socialPresenceExpiry.scheduledId.find(arg.scheduledId);
  if(!timer||timer.connectionKey!==arg.connectionKey||timer.dueAtUs!==arg.dueAtUs)return;
  const now=ctx.timestamp.microsSinceUnixEpoch;
  if(now<timer.dueAtUs)throw Error("Presence expiry not due");
  ctx.db.socialPresenceExpiry.scheduledId.delete(timer.scheduledId);
  const session=ctx.db.socialPresenceSession.connectionKey.find(timer.connectionKey);
  if(!session)return;
  if(session.expiresAtUs<=now)ctx.db.socialPresenceSession.connectionKey.delete(session.connectionKey);
  else armExpiry(ctx,session.connectionKey,session.expiresAtUs);
});
