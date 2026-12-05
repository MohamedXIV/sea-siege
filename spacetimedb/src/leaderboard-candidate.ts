import {Range,type ReducerCtx} from "spacetimedb/server";
import type spacetimedb from "./schema.ts";
import {normalizeLeaderboardRequest,readBoundedLeaderboardPage,type LeaderboardRequest} from "./sim/leaderboard-page-policy.ts";
import {ratingSnapshotKey,LEADERBOARD_CANDIDATE} from "./sim/rating-ledger-policy.ts";
import {RATING_CANDIDATE} from "./sim/rating-candidate.ts";

type Ctx=ReducerCtx<typeof spacetimedb.schemaType>;

/** Unregistered read helper for isolated tests. No public endpoint, approved
 * season, profile disclosure or production import. Qualified scoped scan
 * key excludes provisional rows before iteration. */
export function readLeaderboardCandidate(ctx:Ctx,request:LeaderboardRequest){
  const q=normalizeLeaderboardRequest(request);
  const prefix=q.scopeKey+":1:";
  // Bounds have the same fixed width as stored order keys, including the
  // largest possible u64 account and inverted signed i32 rating.
  const range=new Range<string>(
    q.cursor?{tag:"excluded",value:prefix+q.cursor.slice(q.scopeKey.length+1)}:{tag:"included",value:prefix+"00000000:0000000000000000"},
    {tag:"included",value:prefix+"ffffffff:ffffffffffffffff"},
  );
  const rows=ctx.db.playerRating.leaderboardScanKey.filter(range);
  return readBoundedLeaderboardPage(q,rows);
}

/** Caller-bound own-rating lookup; no account ID argument. A missing row
 * does not fabricate a rated player. No client registration yet. */
export function readMyRatingCandidate(ctx:Ctx,seasonId:string){
  normalizeLeaderboardRequest({seasonId});
  if(ctx.senderAuth.isInternal)return null;
  const account=ctx.db.playerAccount.identity.find(ctx.sender);
  if(!account||!ctx.db.playerProfile.accountId.find(account.id))return null;
  const row=ctx.db.playerRating.snapshotKey.find(ratingSnapshotKey(seasonId,account.id));
  if(!row)return null;
  return {seasonId,algorithmVersion:RATING_CANDIDATE.version,rating:row.rating,
    ratedMatches:row.ratedMatches,provisional:row.ratedMatches<LEADERBOARD_CANDIDATE.placementMatches};
}
