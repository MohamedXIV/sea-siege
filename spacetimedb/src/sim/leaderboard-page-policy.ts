import {LEADERBOARD_CANDIDATE,ratingScopeKey,scopedRatingOrderKey,ratingSnapshotKey,leaderboardScanKey,type RatingSnapshot} from "./rating-ledger-policy.ts";
import {RATING_CANDIDATE} from "./rating-candidate.ts";

export type LeaderboardRequest=Readonly<{seasonId:string;cursor?:string;limit?:number}>;
export type LeaderboardEntry=Readonly<{accountId:bigint;rating:number;ratedMatches:number}>;
export type LeaderboardPage=Readonly<{entries:LeaderboardEntry[];nextCursor:string|null}>;

/** Exact scope-bound ASCII keyset cursor; not a secret or access credential.
 * Mutable scores can move across a cursor between requests. No absolute rank
 * or consistent multi-page snapshot is implied. */
export function normalizeLeaderboardRequest(request:LeaderboardRequest){
  const scopeKey=ratingScopeKey(request.seasonId),prefix=scopeKey+":";
  const limit=request.limit??LEADERBOARD_CANDIDATE.defaultPageSize;
  if(!Number.isSafeInteger(limit)||limit<1||limit>LEADERBOARD_CANDIDATE.maxPageSize)
    throw new RangeError("Invalid leaderboard page size");
  const cursor=request.cursor??"";
  if(typeof cursor!=="string")throw new RangeError("Invalid leaderboard cursor");
  if(cursor){
    if(cursor.length!==prefix.length+25||!cursor.startsWith(prefix))
      throw new RangeError("Invalid leaderboard cursor scope");
    const suffix=cursor.slice(prefix.length);
    if(!/^[0-9a-f]{8}:[0-9a-f]{16}$/.test(suffix)||BigInt("0x"+suffix.slice(9))===0n)
      throw new RangeError("Invalid leaderboard cursor key");
  }
  return {seasonId:request.seasonId,scopeKey,limit,cursor};
}

/** A caller supplies an already ordered, scope/qualification-filtered index
 * iterator. Consume at most limit+1 rows, no materialize-all or JS sort.
 * Corrupt/out-of-order rows fail closed rather than silently scanning further. */
export function readBoundedLeaderboardPage(request:LeaderboardRequest,rows:Iterable<RatingSnapshot>):LeaderboardPage{
  const q=normalizeLeaderboardRequest(request);
  const entries:LeaderboardEntry[]=[];
  let previous=q.cursor;
  for(const row of rows){
    if(row.scopeKey!==q.scopeKey||row.seasonId!==q.seasonId||row.algorithmVersion!==RATING_CANDIDATE.version||
       !row.leaderboardQualified||!Number.isInteger(row.ratedMatches)||
       row.ratedMatches<LEADERBOARD_CANDIDATE.placementMatches||
       row.snapshotKey!==ratingSnapshotKey(q.seasonId,row.accountId)||
       row.orderKey!==scopedRatingOrderKey(q.seasonId,row.accountId,row.rating)||
       row.leaderboardScanKey!==leaderboardScanKey(q.seasonId,row.accountId,row.rating,true)||
       row.orderKey<=previous)throw new Error("Invalid leaderboard index row");
    if(entries.length===q.limit)return {entries,nextCursor:previous};
    entries.push({accountId:row.accountId,rating:row.rating,ratedMatches:row.ratedMatches});
    previous=row.orderKey;
  }
  return {entries,nextCursor:null};
}
