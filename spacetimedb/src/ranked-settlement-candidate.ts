import type { ReducerCtx } from "spacetimedb/server";
import type spacetimedb from "./schema.ts";
import { applyRatingLedgerCandidate } from "./rating-ledger-candidate.ts";
import { deriveRankedRatingInput, RANKED_SETTLEMENT_CANDIDATE as rules } from "./ranked-rating-evidence.ts";
import { ratingSnapshotKey } from "./sim/rating-ledger-policy.ts";
import { RATING_CANDIDATE } from "./sim/rating-candidate.ts";

type Ctx=ReducerCtx<typeof spacetimedb.schemaType>;
function requireInternal(ctx:Ctx){if(!ctx.senderAuth.isInternal)throw new Error("Ranked settlement is internal-only");}

/** Unregistered isolated worker. Claim and apply MUST be separate committed
 * transactions. A failed apply rolls back all writes; failure accounting
 * happens in another transaction or by lease expiry. No live scheduler. */
export function claimRankedSettlement(ctx:Ctx,matchId:bigint){
  requireInternal(ctx);
  const row=ctx.db.rankedRatingOutbox.matchId.find(matchId);
  const now=ctx.timestamp.microsSinceUnixEpoch;
  if(!row||(row.state!=="pending"&&row.state!=="processing")||now<row.dueAtUs)return null;
  if(row.attempts>=rules.maxAttempts||row.generation>=rules.maxGeneration){
    ctx.db.rankedRatingOutbox.matchId.update({...row,state:"blocked",reason:"retry-budget-exhausted",dueAtUs:rules.inactiveDueUs});
    return null;
  }
  const next={...row,state:"processing",attempts:row.attempts+1,generation:row.generation+1,dueAtUs:now+rules.leaseUs,reason:""};
  ctx.db.rankedRatingOutbox.matchId.update(next);
  return {matchId,generation:next.generation};
}

function validatedInput(ctx:Ctx,matchId:bigint){
  const row=ctx.db.rankedRatingOutbox.matchId.find(matchId),d=deriveRankedRatingInput(ctx,matchId);
  if(!row||!d||row.seasonId!==d.input.seasonId||row.scopeKey!==d.input.scopeKey||
     row.policyVersion!==d.assignment.policyVersion||row.algorithmVersion!==d.assignment.algorithmVersion||
     row.assignedAtUs!==d.assignment.assignedAtUs||row.startedAtUs!==d.input.startedAtUs||row.endedAtUs!==d.input.endedAtUs||
     row.placements.length!==d.input.placements.length||row.placements.some((p,i)=>
       p.accountId!==d.input.placements[i]!.accountId||p.rank!==d.input.placements[i]!.rank))
    throw new Error("Invalid frozen ranked settlement input");
  return {row,...d};
}

export function settleRankedCandidate(ctx:Ctx,matchId:bigint,generation:number){
  requireInternal(ctx);
  const existing=ctx.db.rankedRatingOutbox.matchId.find(matchId);
  if(existing?.state==="settled")return {kind:"settled" as const};
  if(!existing||existing.state!=="processing"||existing.generation!==generation||
     ctx.timestamp.microsSinceUnixEpoch>=existing.dueAtUs)return {kind:"stale" as const};
  const {row,input,assignment}=validatedInput(ctx,matchId);
  // With this worker, event + disposition + all locks commit together.
  // An existing event while processing indicates an unexpected write path.
  if(ctx.db.ratingEvent.matchId.find(matchId))throw new Error("Unexpected existing ranked rating event");
  for(const e of assignment.entries){
    const snapshot=ctx.db.playerRating.snapshotKey.find(ratingSnapshotKey(input.seasonId,e.accountId));
    if((snapshot?.rating??RATING_CANDIDATE.initialRating)!==e.rating)
      throw new Error("Ranked rating changed while assignment locked");
  }
  const applied=applyRatingLedgerCandidate(ctx,input);
  if(applied.status!=="applied")throw new Error("Unexpected duplicate ranked settlement");
  for(const e of assignment.entries)ctx.db.rankedAccountLock.accountId.delete(e.accountId);
  ctx.db.rankedAssignment.matchId.update({...assignment,disposition:"settled"});
  ctx.db.rankedRatingOutbox.matchId.update({...row,state:"settled",reason:"",dueAtUs:rules.inactiveDueUs});
  return {kind:"settled" as const};
}

/** Record rolled-back attempt failure ONLY in a fresh transaction. Stale
 * generations cannot mutate a new claim or settled item. No raw error strings
 * or user-controlled reason stored. */
export function failRankedSettlement(ctx:Ctx,matchId:bigint,generation:number):boolean{
  requireInternal(ctx);
  const row=ctx.db.rankedRatingOutbox.matchId.find(matchId);
  if(!row||row.state!=="processing"||row.generation!==generation)return false;
  const exhausted=row.attempts>=rules.maxAttempts||row.generation>=rules.maxGeneration;
  ctx.db.rankedRatingOutbox.matchId.update({...row,state:exhausted?"blocked":"pending",
    reason:exhausted?"retry-budget-exhausted":"worker-failed",
    dueAtUs:exhausted?rules.inactiveDueUs:ctx.timestamp.microsSinceUnixEpoch+rules.retryDelayUs});
  return true;
}

/** Explicit internal fixture recovery only; never auto-retry blocked rows,
 * never approve malformed terminal evidence or silently release locks. */
export function recoverBlockedRankedSettlement(ctx:Ctx,matchId:bigint,expectedGeneration:number):boolean{
  requireInternal(ctx);
  const row=ctx.db.rankedRatingOutbox.matchId.find(matchId);
  if(!row||row.state!=="blocked"||row.reason!=="retry-budget-exhausted"||
     row.generation!==expectedGeneration||row.generation>=rules.maxGeneration)return false;
  validatedInput(ctx,matchId);
  ctx.db.rankedRatingOutbox.matchId.update({...row,state:"pending",attempts:0,reason:"",
    dueAtUs:ctx.timestamp.microsSinceUnixEpoch});
  return true;
}
