import {expect,it} from "vitest";
import {createModuleTestHarness,TestAuth} from "spacetimedb/server/test-utils";
import spacetimedb,* as mod from "./index";
import {readLeaderboardCandidate} from "./leaderboard-candidate.ts";
import {ratingSnapshotKey,ratingScopeKey,scopedRatingOrderKey,leaderboardScanKey} from "./sim/rating-ledger-policy.ts";
import {RATING_CANDIDATE} from "./sim/rating-candidate.ts";

it("scoped range index isolates scope and qualification, pages ties, and reorders updated ratings",()=>{
  const test=createModuleTestHarness(spacetimedb,mod),internal=TestAuth.internal();
  const read=(seasonId:string,limit=2,cursor?:string)=>test.withReducerTx(internal,ctx=>readLeaderboardCandidate(ctx,{seasonId,limit,cursor}));
  test.withReducerTx(internal,ctx=>{
    const insert=(accountId:bigint,rating:number,seasonId="pilot",ratedMatches=10)=>ctx.db.playerRating.insert({
      accountId,rating,seasonId,ratedMatches,lastMatchId:1n,algorithmVersion:RATING_CANDIDATE.version,
      snapshotKey:ratingSnapshotKey(seasonId,accountId),scopeKey:ratingScopeKey(seasonId),
      orderKey:scopedRatingOrderKey(seasonId,accountId,rating),leaderboardQualified:ratedMatches>=10,
      leaderboardScanKey:leaderboardScanKey(seasonId,accountId,rating,ratedMatches>=10),
    });
    // Insert deliberately unordered, with many higher-rated provisional rows.
    insert(10n,150000);insert(4n,-100);insert(2n,150000);insert(1n,160000);
    insert(1n,200000,"other");
    for(let i=100n;i<300n;i++)insert(i,200000,"pilot",9);
  });
  const a=read("pilot");expect(a.entries.map(r=>r.accountId)).toEqual([1n,2n]);
  const b=read("pilot",2,a.nextCursor!);expect(b.entries.map(r=>r.accountId)).toEqual([10n,4n]);
  expect(b.nextCursor).toBeNull();expect(read("other").entries.map(r=>r.accountId)).toEqual([1n]);
  expect(read("absent").entries).toEqual([]);
  expect(()=>read("other",2,a.nextCursor!)).toThrow("cursor scope");
  test.withReducerTx(internal,ctx=>{
    const key=ratingSnapshotKey("pilot",4n),old=ctx.db.playerRating.snapshotKey.find(key)!;
    ctx.db.playerRating.snapshotKey.update({...old,rating:170000,orderKey:scopedRatingOrderKey("pilot",4n,170000),leaderboardScanKey:leaderboardScanKey("pilot",4n,170000,true)});
  });
  expect(read("pilot",4).entries.map(r=>r.accountId)).toEqual([4n,1n,2n,10n]);
});
