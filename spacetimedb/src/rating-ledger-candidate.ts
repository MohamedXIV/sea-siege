import type { ReducerCtx } from "spacetimedb/server";
import type spacetimedb from "./schema.ts";
import {canonicalRatingInput,isSameRatingEvent,planRatingEvent,ratingSnapshotKey,type RatingEventInput} from "./sim/rating-ledger-policy.ts";

type Ctx=ReducerCtx<typeof spacetimedb.schemaType>;

/**
 * Unregistered transaction primitive for isolated harness experiments only.
 * NOT imported by the production entrypoint, finish reducers, scheduler,
 * procedures or matchmaking. No live caller exists. Input is synthetic trusted
 * fixture data, not an eligibility grant or client API. Do not wire this up
 * until the reviewed policy derives input from frozen authoritative evidence
 * and handles terminal failure independently of gameplay.
 *
 * The entire event + all derived snapshots commit/rollback in ONE caller
 * transaction. Never catch an error inside that transaction and continue.
 */
export function applyRatingLedgerCandidate(ctx:Ctx,input:RatingEventInput){
  if(!ctx.senderAuth.isInternal)throw new Error("Rating ledger candidate is internal-only");
  const canonical=canonicalRatingInput(input);
  const existing=ctx.db.ratingEvent.matchId.find(canonical.matchId);
  if(existing){
    if(!isSameRatingEvent(existing,canonical))throw new Error("Conflicting rating event for match");
    return {status:"duplicate" as const,event:existing};
  }
  const snapshots=canonical.placements.flatMap(p=>{
    const account=ctx.db.playerAccount.id.find(p.accountId);
    if(!account||!ctx.db.playerProfile.accountId.find(p.accountId))throw new Error("Missing rating account");
    const row=ctx.db.playerRating.snapshotKey.find(ratingSnapshotKey(canonical.seasonId,p.accountId));
    return row?[row]:[];
  });
  const plan=planRatingEvent(canonical,snapshots,ctx.timestamp.microsSinceUnixEpoch);
  // Complete validation before any write. A later insert/update failure
  // must abort the entire transaction, including this unique event row.
  const event=ctx.db.ratingEvent.insert(plan.event);
  for(const row of plan.snapshots){
    if(ctx.db.playerRating.snapshotKey.find(row.snapshotKey))ctx.db.playerRating.snapshotKey.update(row);
    else ctx.db.playerRating.insert(row);
  }
  return {status:"applied" as const,event};
}
