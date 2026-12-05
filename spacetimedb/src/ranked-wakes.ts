import { ScheduleAt } from "spacetimedb";
import type { ReducerCtx } from "spacetimedb/server";
import type spacetimedb from "./schema.ts";
import { RANKED_INTEGRATION_CANDIDATE } from "./sim/ranked-integration-candidate.ts";
import { MATCHMAKING_RULES } from "./sim/matchmaking-policy.ts";

type Ctx=ReducerCtx<typeof spacetimedb.schemaType>;
export const RANKED_WAKE_RULES={singleton:0,minimumDelayUs:1000n} as const;
type QueueResult={kind:"assigned"|"capacity-blocked"|"paused"|"waiting";nextExpansionAtUs?:bigint|null};

/** Earliest relevant deadline only; never poll an empty queue. Exact scan is
 * bounded by canonical cap, plus one overflow sentinel. */
export function nextRankedQueueWake(ctx:Ctx,result:QueueResult):bigint|null{
  const now=ctx.timestamp.microsSinceUnixEpoch;
  let count=0,earliest:bigint|null=null;
  for(const row of ctx.db.rankedQueueTicket.iter()){
    if(++count>RANKED_INTEGRATION_CANDIDATE.maxQueuedTickets)throw Error("Ranked queue capacity invariant violated");
    if(earliest===null||row.expiresAtUs<earliest)earliest=row.expiresAtUs;
  }
  if(earliest===null)return null;
  const sooner=(at:bigint)=>{if(earliest===null||at<earliest)earliest=at;};
  if(result.kind==="assigned"&&count>=MATCHMAKING_RULES.minSlots)sooner(now+RANKED_WAKE_RULES.minimumDelayUs);
  if(result.kind==="capacity-blocked")sooner(now+BigInt(MATCHMAKING_RULES.retryDelayMs)*1000n);
  if(result.kind==="waiting"&&result.nextExpansionAtUs!=null)sooner(result.nextExpansionAtUs);
  // Paused queues only wake for expiry. Reopening needs an explicit trusted
  // notification or new enqueue, not periodic idle retries.
  return earliest;
}
export function clearRankedQueueWake(ctx:Ctx):void{
  const old=ctx.db.rankedQueueWake.singleton.find(RANKED_WAKE_RULES.singleton);
  if(old)ctx.db.rankedQueueWake.scheduledId.delete(old.scheduledId);
}
export function armRankedQueueWake(ctx:Ctx,at:bigint):void{
  const now=ctx.timestamp.microsSinceUnixEpoch;
  const dueAtUs=at>now?at:now+RANKED_WAKE_RULES.minimumDelayUs;
  const old=ctx.db.rankedQueueWake.singleton.find(RANKED_WAKE_RULES.singleton);
  if(old&&old.dueAtUs<=dueAtUs)return;
  if(old)ctx.db.rankedQueueWake.scheduledId.delete(old.scheduledId);
  ctx.db.rankedQueueWake.insert({scheduledId:0n,singleton:RANKED_WAKE_RULES.singleton,dueAtUs,scheduledAt:ScheduleAt.time(dueAtUs)});
}
export function armRankedSettlementWake(ctx:Ctx,matchId:bigint,at:bigint):void{
  const now=ctx.timestamp.microsSinceUnixEpoch;
  const dueAtUs=at>now?at:now+RANKED_WAKE_RULES.minimumDelayUs;
  const old=ctx.db.rankedSettlementWake.matchId.find(matchId);
  if(old&&old.dueAtUs===dueAtUs)return;
  if(old)ctx.db.rankedSettlementWake.scheduledId.delete(old.scheduledId);
  ctx.db.rankedSettlementWake.insert({scheduledId:0n,matchId,dueAtUs,scheduledAt:ScheduleAt.time(dueAtUs)});
}
export function clearRankedSettlementWakes(ctx:Ctx,matchId:bigint):void{
  const wake=ctx.db.rankedSettlementWake.matchId.find(matchId);
  if(wake)ctx.db.rankedSettlementWake.scheduledId.delete(wake.scheduledId);
  const apply=ctx.db.rankedApplyWake.matchId.find(matchId);
  if(apply)ctx.db.rankedApplyWake.scheduledId.delete(apply.scheduledId);
}
