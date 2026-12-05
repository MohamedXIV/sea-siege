import {SenderError,t} from "spacetimedb/server";
import spacetimedb from "./schema.ts";
import {partyCaller,requirePartyEnabled,liveParty} from "./social-party.ts";
import {partyMembers,bumpPartyRevision} from "./party-lifecycle.ts";
import {socialContactAllowed} from "./social-access.ts";
import {rankedMatchmakingBusy} from "./matchmaking-mode-guard.ts";
import {MATCHMAKING_RULES as rules} from "./sim/matchmaking-policy.ts";
import {ADMISSION_WINDOWS} from "./sim/admission-policy.ts";
import {consumeAdmissionWindow,tryAdmitMatchmakingLobby} from "./match-admission.ts";
import {createEngineMatch,seatHumanPlayer} from "./match-creation.ts";

/** Full roster immediate casual allocation. No partial party tickets; each
 * member's existing solo ticket/assignment is checked before any writes.
 * Creates matched tickets only, never inserts independent queued tickets. */
export const launchReadyParty=spacetimedb.reducer({partyId:t.u64(),revision:t.u32()},(ctx,{partyId,revision})=>{
  const actor=partyCaller(ctx);requirePartyEnabled(ctx);
  const p=liveParty(ctx,partyId);
  if(p.leaderId!==actor)throw new SenderError("Party unavailable");
  const previous=p.lastMatchId!==0n?ctx.db.match.id.find(p.lastMatchId):null;
  if(p.lastMatchId!==0n&&!previous)throw Error("Missing party assignment");
  if(previous&&(previous.phase==="lobby"||previous.phase==="active")){
    if(revision===p.revision||revision===p.revision-1)return;
    throw new SenderError("Party unavailable");
  }
  if(p.revision!==revision)throw new SenderError("Party unavailable");
  const members=partyMembers(ctx,partyId),now=ctx.timestamp.microsSinceUnixEpoch;
  if(members.length<rules.minSlots||members.length>rules.maxSlots||!members.some(m=>m.accountId===actor)||
     members.some(m=>m.readyRevision!==revision))throw new SenderError("Party is not ready");
  for(const a of members)for(const b of members)if(!socialContactAllowed(ctx,a.accountId,b.accountId))throw new SenderError("Party unavailable");
  const seats=[members.find(m=>m.accountId===actor)!,...members.filter(m=>m.accountId!==actor)].map(m=>{
    const account=ctx.db.playerAccount.id.find(m.accountId);
    if(!account||!ctx.db.playerProfile.accountId.find(m.accountId))throw new SenderError("Party unavailable");
    if(rankedMatchmakingBusy(ctx,account.identity))throw new SenderError("Party member has outstanding ranked matchmaking");
    const recent=ctx.db.recentMatchmakingTickets.identity.find(account.identity);
    const latest=recent?.ticketIds[0]===undefined?null:ctx.db.matchmakingTicket.id.find(recent.ticketIds[0]);
    if(recent&&(!latest||!latest.identity.isEqual(account.identity)))throw Error("Invalid matchmaking projection");
    const assigned=latest?.status==="matched"?ctx.db.match.id.find(latest.matchedMatchId):null;
    if(latest?.status==="matched"&&!assigned)throw Error("Missing assigned match");
    if((latest?.status==="queued"&&latest.expiresAtUs>now)||(assigned&&(assigned.phase==="lobby"||assigned.phase==="active")))
      throw new SenderError("Party member already matchmaking");
    return {account,recent};
  });
  // Existing shared quota limits apply per participant and admission once.
  for(const {account} of seats){
    consumeAdmissionWindow(ctx,"global:matchmaking_enqueue:hour",ADMISSION_WINDOWS.hourUs,rules.maxEnqueuesPerUtcHour,"Matchmaking rate limit reached");
    consumeAdmissionWindow(ctx,"identity:matchmaking_enqueue:"+account.identity.toHexString(),ADMISSION_WINDOWS.hourUs,rules.maxIdentityEnqueuesPerUtcHour,"Matchmaking rate limit reached");
  }
  if(!tryAdmitMatchmakingLobby(ctx,seats[0]!.account.identity))throw new SenderError("Lobby capacity reached");
  const matchId=createEngineMatch(ctx,seats.length,seats[0]!.account.identity,"casual_matchmaking");
  for(let slot=1;slot<seats.length;slot++)seatHumanPlayer(ctx,matchId,seats[slot]!.account.identity,slot);
  for(const {account,recent} of seats){
    const ticket=ctx.db.matchmakingTicket.insert({id:0n,identity:account.identity,mode:"casual",minSlots:seats.length,maxSlots:seats.length,status:"matched",
      matchedMatchId:matchId,createdAtUs:now,expiresAtUs:now});
    const next={identity:account.identity,ticketIds:[ticket.id,...(recent?.ticketIds??[])].slice(0,rules.recentTicketsViewLimit)};
    if(recent)ctx.db.recentMatchmakingTickets.identity.update(next);else ctx.db.recentMatchmakingTickets.insert(next);
  }
  ctx.db.socialParty.id.update({...p,lastMatchId:matchId});
  // A fresh revision invalidates old launch requests and ready actions even
  // after the previous match terminates. Invalidate outstanding invitations.
  bumpPartyRevision(ctx,partyId);
});
