import type {ReducerCtx} from "spacetimedb/server";
import type spacetimedb from "./schema.ts";
import {MATCHMAKING_RULES as rules} from "./sim/matchmaking-policy.ts";
type Ctx=ReducerCtx<typeof spacetimedb.schemaType>;
export function disarmEmptyQueueRetry(ctx:Ctx){
  if(!ctx.db.matchmakingTicket.status.filter("queued")[Symbol.iterator]().next().done)return;
  const timer=ctx.db.matchmakingRetry.singleton.find(0);
  if(timer)ctx.db.matchmakingRetry.scheduledId.delete(timer.scheduledId);
}
export function bundleTickets(ctx:Ctx,partyId:bigint){
  const b=ctx.db.partyQueueBundle.partyId.find(partyId);
  if(!b)return null;
  if(b.ticketIds.length<2||b.ticketIds.length>rules.maxSlots||new Set(b.ticketIds).size!==b.ticketIds.length)
    throw Error("Invalid party bundle");
  let seen=0;
  for(const link of ctx.db.partyQueueSeat.partyId.filter(partyId)){
    if(++seen>b.ticketIds.length||!b.ticketIds.includes(link.ticketId))throw Error("Invalid party bundle links");
  }
  if(seen!==b.ticketIds.length)throw Error("Missing party bundle links");
  return b.ticketIds.map(id=>{
    const t=ctx.db.matchmakingTicket.id.find(id);
    if(!t||t.status!=="queued"||ctx.db.partyQueueSeat.ticketId.find(id)?.partyId!==partyId)throw Error("Invalid party queue ticket");
    return t;
  });
}
/** Remove active bundle and every link before any roster revision change.
 * Cancel/expire all rows atomically, preserving existing ticket history. */
export function endPartyBundle(ctx:Ctx,partyId:bigint,status:"cancelled"|"expired"|"matched",matchId=0n){
  const tickets=bundleTickets(ctx,partyId);
  if(!tickets)return false;
  for(const t of tickets){
    const timer=ctx.db.matchmakingTicketExpiry.ticketId.find(t.id);
    if(timer)ctx.db.matchmakingTicketExpiry.scheduledId.delete(timer.scheduledId);
    ctx.db.matchmakingTicket.id.update({...t,status,matchedMatchId:matchId});
    ctx.db.partyQueueSeat.ticketId.delete(t.id);
  }
  ctx.db.partyQueueBundle.partyId.delete(partyId);
  disarmEmptyQueueRetry(ctx);
  return true;
}
