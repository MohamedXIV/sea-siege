import test from "node:test";
import assert from "node:assert/strict";
import {normalizeLeaderboardRequest,readBoundedLeaderboardPage} from "../spacetimedb/src/sim/leaderboard-page-policy.ts";
import {ratingScopeKey,ratingSnapshotKey,scopedRatingOrderKey,leaderboardScanKey,LEADERBOARD_CANDIDATE} from "../spacetimedb/src/sim/rating-ledger-policy.ts";
import {RATING_CANDIDATE} from "../spacetimedb/src/sim/rating-candidate.ts";

const snapshot=(id,rating=150000,seasonId="pilot")=>({snapshotKey:ratingSnapshotKey(seasonId,id),scopeKey:ratingScopeKey(seasonId),seasonId,
 algorithmVersion:RATING_CANDIDATE.version,accountId:id,rating,ratedMatches:10,lastMatchId:1n,leaderboardQualified:true,orderKey:scopedRatingOrderKey(seasonId,id,rating),leaderboardScanKey:leaderboardScanKey(seasonId,id,rating,true)});
test("strict page/cursor validation prevents cross-season and malformed key reuse",()=>{
  assert.equal(normalizeLeaderboardRequest({seasonId:"pilot"}).limit,20);
  for(const limit of [0,51,1.5,NaN,Infinity])assert.throws(()=>normalizeLeaderboardRequest({seasonId:"pilot",limit}),RangeError);
  const cursor=snapshot(1n).orderKey;
  assert.equal(normalizeLeaderboardRequest({seasonId:"pilot",cursor}).cursor,cursor);
  for(const invalid of [cursor+"\n",cursor.toUpperCase(),cursor.slice(0,-1),"x",cursor.slice(0,-16)+"0000000000000000"])
    assert.throws(()=>normalizeLeaderboardRequest({seasonId:"pilot",cursor:invalid}),RangeError);
  assert.throws(()=>normalizeLeaderboardRequest({seasonId:"other",cursor}),RangeError);
});
test("page consumes at most limit+1 even with huge candidate population",()=>{
  let consumed=0;
  function* rows(){for(let i=1n;i<=50000n;i++){consumed++;if(consumed>21)throw Error("Unbounded read");yield snapshot(i);}}
  const result=readBoundedLeaderboardPage({seasonId:"pilot"},rows());
  assert.equal(consumed,21);
  assert.equal(result.entries.length,20);
  assert.equal(result.nextCursor,snapshot(20n).orderKey);
  assert.deepEqual(result.entries[0],{accountId:1n,rating:150000,ratedMatches:10});
});
test("stable tie paging and exact terminal page without phantom cursor",()=>{
  const rows=[snapshot(1n,160000),snapshot(2n),snapshot(10n),snapshot(4n,-100)];
  const a=readBoundedLeaderboardPage({seasonId:"pilot",limit:2},rows);
  assert.deepEqual(a.entries.map(x=>x.accountId),[1n,2n]);
  const b=readBoundedLeaderboardPage({seasonId:"pilot",limit:2,cursor:a.nextCursor},rows.slice(2));
  assert.deepEqual(b.entries.map(x=>x.accountId),[10n,4n]);
  assert.equal(b.nextCursor,null);
  assert.deepEqual(readBoundedLeaderboardPage({seasonId:"pilot"},[]),{entries:[],nextCursor:null});
});
test("invalid or unordered index rows fail closed rather than sort or skip",()=>{
  for(const rows of [[snapshot(1n,150000,"other")],[{...snapshot(1n),leaderboardQualified:false}],
    [{...snapshot(1n),ratedMatches:9}],[snapshot(2n),snapshot(1n)],[{...snapshot(1n),orderKey:"bad"}]])
    assert.throws(()=>readBoundedLeaderboardPage({seasonId:"pilot"},rows),/Invalid leaderboard index row/);
  assert.throws(()=>readBoundedLeaderboardPage({seasonId:"pilot",cursor:snapshot(1n).orderKey},[snapshot(1n)]),/Invalid leaderboard index row/);
});
