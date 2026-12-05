import {ScheduleAt} from "spacetimedb";
import {SenderError,t} from "spacetimedb/server";
import spacetimedb from "./schema.ts";
import {partyCaller,requirePartyEnabled,liveParty} from "./social-party.ts";
import {partyMembers} from "./party-lifecycle.ts";
import {socialContactAllowed} from "./social-access.ts";
import {rankedMatchmakingBusy} from "./matchmaking-mode-guard.ts";
import {MATCHMAKING_RULES as rules,validateMatchmakingRequest,ticketExpiryDeadlineUs} from "./sim/matchmaking-policy.ts";
import {ADMISSION_WINDOWS} from "./sim/admission-policy.ts";
import {consumeAdmissionWindow} from "./match-admission.ts";
import {sweepQueuedTickets,tryFormMatch} from "./matchmaking.ts";
import {bundleTickets} from "./party-queue-bundle.ts";

/** Shared casual pool: all member tickets and bundle links commit together.
 * Existing solo projections and timer API remain compatible. Any member
 * can cancel their own ticket, which cancels the entire bundle. */
export const enqueueReadyParty=spacetimedb.reducer({partyId:t.u64(),revision:t.u32(),minSlots:t.u32(),maxSlots:t.u32()},(ctx,{partyId,revision,minSlots,maxSlots})=>{
  const actor=partyCaller(ctx);requirePartyEnabled(ctx);
  const p=liveParty(ctx,partyId);
  if(p.leaderId!==actor||p.revision!==revision)throw new SenderError("Party unavailable");
  const range=validateMatchmakingRequest("casual",minSlots,maxSlots);
  if(!range.ok)throw new SenderError(range.reason);
  const now=ctx.timestamp.microsSinceUnixEpoch;
  const old=bundleTickets(ctx,partyId);
  if(old){
    if(old.every(t=>t.minSlots===minSlots&&t.maxSlots===maxSlots&&t.expiresAtUs>now))return;
    throw new SenderError("Party already matchmaking; cancel first");
  }
  const members=partyMembers(ctx,partyId);
  if(members.length<rules.minSlots||members.length>maxSlots||!members.some(m=>m.accountId===actor)||
      members.some(m=>m.readyRevision!==revision))throw new SenderError("Party is not ready");
  if(p.lastMatchId!==0n){
    const m=ctx.db.match.id.find(p.lastMatchId);
    if(!m)throw Error("Missing party assignment");
    if(m.phase==="lobby"||m.phase==="active")throw new SenderError("Party already matchmaking");
  }
  for(const a of members)for(const b of members)if(!socialContactAllowed(ctx,a.accountId,b.accountId))throw new SenderError("Party unavailable");
  const active=sweepQueuedTickets(ctx);
  if(active.length+members.length>rules.maxActiveQueuedTickets)throw new SenderError("Matchmaking queue capacity reached");
  const seats=[members.find(m=>m.accountId===actor)!,...members.filter(m=>m.accountId!==actor)].map(m=>{
    const account=ctx.db.playerAccount.id.find(m.accountId);
    if(!account||!ctx.db.playerProfile.accountId.find(m.accountId))throw new SenderError("Party unavailable");
    if(rankedMatchmakingBusy(ctx,account.identity))throw new SenderError("Party member has outstanding ranked matchmaking");
    const recent=ctx.db.recentMatchmakingTickets.identity.find(account.identity);
    const latest=recent?.ticketIds[0]===undefined?null:ctx.db.matchmakingTicket.id.find(recent.ticketIds[0]);
    if(recent&&(!latest||!latest.identity.isEqual(account.identity)))throw Error("Invalid matchmaking projection");
    const assigned=latest?.status==="matched"?ctx.db.match.id.find(latest.matchedMatchId):null;
    if(latest?.status==="matched"&&!assigned)throw Error("Missing assigned match");
    if(active.some(t=>t.identity.isEqual(account.identity))||(assigned&&(assigned.phase==="lobby"||assigned.phase==="active")))
      throw new SenderError("Party member already matchmaking");
    return {account,recent};
  });
  const deadline=ticketExpiryDeadlineUs(now);
  const expiresAtUs=deadline<p.expiresAtUs?deadline:p.expiresAtUs;
  const ticketIds:bigint[]=[];
  for(const {account,recent} of seats){
    consumeAdmissionWindow(ctx,"global:matchmaking_enqueue:hour",ADMISSION_WINDOWS.hourUs,rules.maxEnqueuesPerUtcHour,"Matchmaking rate limit reached");
    consumeAdmissionWindow(ctx,"identity:matchmaking_enqueue:"+account.identity.toHexString(),ADMISSION_WINDOWS.hourUs,rules.maxIdentityEnqueuesPerUtcHour,"Matchmaking rate limit reached");
    const ticket=ctx.db.matchmakingTicket.insert({id:0n,identity:account.identity,mode:"casual",minSlots,maxSlots,status:"queued",
      matchedMatchId:0n,createdAtUs:now,expiresAtUs});
    ticketIds.push(ticket.id);
    ctx.db.partyQueueSeat.insert({ticketId:ticket.id,partyId});
    ctx.db.matchmakingTicketExpiry.insert({scheduledId:0n,ticketId:ticket.id,deadlineUs:expiresAtUs,scheduledAt:ScheduleAt.time(expiresAtUs)});
    const projection={identity:account.identity,ticketIds:[ticket.id,...(recent?.ticketIds??[])].slice(0,rules.recentTicketsViewLimit)};
    if(recent)ctx.db.recentMatchmakingTickets.identity.update(projection);else ctx.db.recentMatchmakingTickets.insert(projection);
  }
  ctx.db.partyQueueBundle.insert({partyId,revision,ticketIds});
  tryFormMatch(ctx,ticketIds[0]!);
});
