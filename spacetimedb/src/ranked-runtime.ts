import { ScheduleAt } from "spacetimedb";
import type { ReducerCtx } from "spacetimedb/server";
import spacetimedb,{rankedQueueWake,rankedSettlementWake,rankedApplyWake} from "./schema.ts";
import { assignRankedCandidate,enqueueRankedCandidate,cancelRankedCandidate } from "./ranked-assignment-candidate.ts";
import { claimRankedSettlement,settleRankedCandidate,recoverBlockedRankedSettlement } from "./ranked-settlement-candidate.ts";
import { armRankedQueueWake,clearRankedQueueWake,nextRankedQueueWake,armRankedSettlementWake,clearRankedSettlementWakes,RANKED_WAKE_RULES } from "./ranked-wakes.ts";
import type { RankedRequest } from "./sim/ranked-integration-candidate.ts";

type Ctx=ReducerCtx<typeof spacetimedb.schemaType>;
function requireInternal(ctx:Ctx){if(!ctx.senderAuth.isInternal)throw Error("Ranked runtime is internal-only");}

/** Unregistered enrollment/cancel helpers. Production public matchmaking
 * still rejects ranked. The local-only probe temporarily wires these helpers. */
export function enqueueRankedScheduledCandidate(ctx:Ctx,request:RankedRequest){
  const result=enqueueRankedCandidate(ctx,request);
  if(result.kind==="queued")armRankedQueueWake(ctx,ctx.timestamp.microsSinceUnixEpoch);
  return result;
}
export function cancelRankedScheduledCandidate(ctx:Ctx,ticketId:bigint){
  const removed=cancelRankedCandidate(ctx,ticketId);
  if(removed){
    clearRankedQueueWake(ctx);
    if(nextRankedQueueWake(ctx,{kind:"paused"})!==null)armRankedQueueWake(ctx,ctx.timestamp.microsSinceUnixEpoch);
  }
  return removed;
}

/** Singleton queue wake: one assignment at most per transaction. */
export const runRankedQueueWake=spacetimedb.reducer({onSchedule:rankedQueueWake},{arg:rankedQueueWake.rowType},(ctx,{arg})=>{
  requireInternal(ctx);
  const timer=ctx.db.rankedQueueWake.scheduledId.find(arg.scheduledId);
  if(!timer||timer.singleton!==arg.singleton||timer.dueAtUs!==arg.dueAtUs)return;
  if(ctx.timestamp.microsSinceUnixEpoch<timer.dueAtUs)throw Error("Ranked queue wake not due");
  clearRankedQueueWake(ctx);
  const result=assignRankedCandidate(ctx);
  const next=nextRankedQueueWake(ctx,result);
  if(next!==null)armRankedQueueWake(ctx,next);
});

/** Claim and lease watchdog commit before application is dispatched. A failed
 * apply never rolls back the watchdog. Stale apply rows are removed only
 * after the watchdog becomes due; the new generation gets a new schedule ID. */
export const runRankedSettlementWake=spacetimedb.reducer({onSchedule:rankedSettlementWake},{arg:rankedSettlementWake.rowType},(ctx,{arg})=>{
  requireInternal(ctx);
  const timer=ctx.db.rankedSettlementWake.scheduledId.find(arg.scheduledId);
  if(!timer||timer.matchId!==arg.matchId||timer.dueAtUs!==arg.dueAtUs)return;
  const now=ctx.timestamp.microsSinceUnixEpoch;
  if(now<timer.dueAtUs)throw Error("Ranked settlement wake not due");
  clearRankedSettlementWakes(ctx,timer.matchId);
  const lease=claimRankedSettlement(ctx,timer.matchId);
  const row=ctx.db.rankedRatingOutbox.matchId.find(timer.matchId);
  if(!row)return;
  if(row.state==="pending"||row.state==="processing")armRankedSettlementWake(ctx,timer.matchId,row.dueAtUs);
  if(!lease)return;
  const dueAtUs=now+RANKED_WAKE_RULES.minimumDelayUs;
  ctx.db.rankedApplyWake.insert({scheduledId:0n,matchId:timer.matchId,generation:lease.generation,
    dueAtUs,scheduledAt:ScheduleAt.time(dueAtUs)});
});

export const runRankedApplyWake=spacetimedb.reducer({onSchedule:rankedApplyWake},{arg:rankedApplyWake.rowType},(ctx,{arg})=>{
  requireInternal(ctx);
  const timer=ctx.db.rankedApplyWake.scheduledId.find(arg.scheduledId);
  if(!timer||timer.matchId!==arg.matchId||timer.generation!==arg.generation||timer.dueAtUs!==arg.dueAtUs)return;
  if(ctx.timestamp.microsSinceUnixEpoch<timer.dueAtUs)throw Error("Ranked apply wake not due");
  const outcome=settleRankedCandidate(ctx,timer.matchId,timer.generation);
  // Do not catch apply errors. A different committed lease watchdog retries.
  if(outcome.kind==="settled")clearRankedSettlementWakes(ctx,timer.matchId);
  else ctx.db.rankedApplyWake.scheduledId.delete(timer.scheduledId);
});

/** Explicit recovery helper only; never registered as a client API. */
export function recoverRankedScheduledCandidate(ctx:Ctx,matchId:bigint,generation:number){
  requireInternal(ctx);
  if(!recoverBlockedRankedSettlement(ctx,matchId,generation))return false;
  armRankedSettlementWake(ctx,matchId,ctx.timestamp.microsSinceUnixEpoch);
  return true;
}
