import { expect,it } from "vitest";
import { ConnectionId,TimeDuration } from "spacetimedb";
import { createModuleTestHarness,TestAuth } from "spacetimedb/server/test-utils";
import spacetimedb,* as mod from "./index";
import {applyRatingLedgerCandidate} from "./rating-ledger-candidate.ts";
import {scopedRatingOrderKey,ratingSnapshotKey,leaderboardScanKey,LEADERBOARD_CANDIDATE} from "./sim/rating-ledger-policy.ts";
import {readLeaderboardCandidate,readMyRatingCandidate} from "./leaderboard-candidate.ts";
import {MATCH_RULES} from "./sim/match-outcome.ts";

function setup(){
  const test=createModuleTestHarness(spacetimedb,mod),internal=TestAuth.internal();
  const players=Array.from({length:4},(_,i)=>TestAuth.fromJwtPayload(JSON.stringify({iss:"https://ledger.test.invalid",sub:"p"+i}),new ConnectionId(7400n+BigInt(i))));
  for(let i=0;i<players.length;i++)test.withReducerTx(players[i]!,ctx=>mod.registerPlayerProfile(ctx,{handle:"ledger_p"+i}));
  const ids=players.map(p=>mod.myPlayerAccount(test.viewContext(p))[0]!.accountId);
  test.clock.advance(TimeDuration.fromMillis(1000));
  const input=(matchId=100n,seasonId="test_pilot",ranks=[1,2,3,4])=>({matchId,seasonId,startedAtUs:1n,endedAtUs:2n,placements:ranks.map((rank,i)=>({accountId:ids[i]!,rank}))});
  const apply=(i= input())=>test.withReducerTx(internal,ctx=>applyRatingLedgerCandidate(ctx,i));
  const all=()=>[...test.db.playerRating.iter()].sort((a,b)=>a.accountId<b.accountId?-1:1);
  return {test,internal,players,ids,input,apply,all};
}
it("persists one immutable event and all snapshots; retries after subsequent matches never recalculate",()=>{
  const {test,input,apply,all}=setup();
  const a=apply();
  expect(a.status).toBe("applied");
  expect(a.event.transfers.map(t=>t.delta)).toEqual([1599,533,-533,-1599]);
  expect(test.db.ratingEvent.count()).toBe(1n);
  expect(test.db.playerRating.count()).toBe(4n);
  const b=apply(input(101n,"test_pilot",[4,3,2,1]));
  expect(b.event.transfers.map(t=>t.before)).toEqual(a.event.transfers.map(t=>t.after));
  expect(b.event.transfers.every(t=>t.previousMatchId===100n&&t.afterMatches===2)).toBe(true);
  const before=all();
  expect(apply({...input(),placements:[...input().placements].reverse()})).toEqual({status:"duplicate",event:a.event});
  expect(all()).toEqual(before);
  expect(()=>apply(input(100n,"different_season"))).toThrow("Conflicting rating event");
  expect(()=>apply(input(100n,"test_pilot",[2,1,3,4]))).toThrow("Conflicting rating event");
  expect(test.db.ratingEvent.count()).toBe(2n);
  expect(all()).toEqual(before);
  const other=apply(input(102n,"next_season"));
  expect(other.event.transfers.every(t=>t.before===150000&&t.previousMatchId===0n)).toBe(true);
  expect(test.db.playerRating.count()).toBe(8n);
});
it("denies external invocation and unknown accounts without any writes",()=>{
  const {test,players,input,apply}=setup();
  expect(()=>test.withReducerTx(players[0]!,ctx=>applyRatingLedgerCandidate(ctx,input()))).toThrow("internal-only");
  const f=input();
  expect(()=>apply({...f,placements:[...f.placements.slice(0,3),{accountId:999999n,rank:4}]})).toThrow("Missing rating account");
  expect(test.db.ratingEvent.count()).toBe(0n);expect(test.db.playerRating.count()).toBe(0n);
});
it("rolls back ledger and first participant writes if a later unique-index insert fails",()=>{
  const {test,internal,ids,input,apply,all}=setup();
  // Corrupt isolated fixture: unrelated snapshot holds the second player's
  // expected order key. First participant insert succeeds before collision.
  const blocker={snapshotKey:ratingSnapshotKey("other",ids[3]!),scopeKey:"fixture",seasonId:"other",
    algorithmVersion:"fixture",accountId:ids[3]!,rating:150533,ratedMatches:1,lastMatchId:999n,leaderboardQualified:false,
    orderKey:scopedRatingOrderKey("test_pilot",ids[1]!,150533),leaderboardScanKey:leaderboardScanKey("other",ids[3]!,150533,false)};
  test.withReducerTx(internal,ctx=>ctx.db.playerRating.insert(blocker));
  const before=all();
  expect(()=>apply()).toThrow();
  expect(test.db.ratingEvent.count()).toBe(0n);
  expect(all()).toEqual(before);
  test.withReducerTx(internal,ctx=>ctx.db.playerRating.snapshotKey.delete(blocker.snapshotKey));
  expect(apply().status).toBe("applied");
  expect(test.db.playerRating.count()).toBe(4n);
});
it("real casual finish never calls candidate writer, even with all registered participants",()=>{
  const {test,players,internal}=setup();
  const host=players[0]!,guest=players[1]!;
  test.withReducerTx(host,ctx=>mod.createMatch(ctx,{maxSlots:2}));
  const id=[...test.db.match.iter()][0]!.id;
  test.withReducerTx(guest,ctx=>mod.joinMatch(ctx,{matchId:id}));
  test.withReducerTx(host,ctx=>mod.startMatch(ctx,{matchId:id}));
  test.clock.advance(TimeDuration.fromMillis(MATCH_RULES.durationMs));
  const arg=[...test.db.matchDeadline.matchId.filter(id)][0]!;
  test.withReducerTx(internal,ctx=>mod.finishMatchAtDeadline(ctx,{arg}));
  expect(test.db.match.id.find(id)?.phase).toBe("finished");
  expect(test.db.competitiveAssessment.matchId.find(id)?.eligible).toBe(false);
  expect(test.db.ratingEvent.count()).toBe(0n);
  expect(test.db.playerRating.count()).toBe(0n);
});


it("qualifies only after candidate placement threshold; own lookup is identity bound",()=>{
  const {test,internal,players,ids,apply,input}=setup();
  const mine=(who:typeof players[number],seasonId="test_pilot")=>test.withReducerTx(who,ctx=>readMyRatingCandidate(ctx,seasonId));
  const page=()=>test.withReducerTx(internal,ctx=>readLeaderboardCandidate(ctx,{seasonId:"test_pilot",limit:2}));
  expect(mine(players[0]!)).toBeNull();
  expect(page()).toEqual({entries:[],nextCursor:null});
  for(let i=1;i<LEADERBOARD_CANDIDATE.placementMatches;i++)apply(input(200n+BigInt(i)));
  expect(mine(players[0]!)?.provisional).toBe(true);
  expect(page().entries).toEqual([]);
  apply(input(300n));
  expect(mine(players[0]!)?.provisional).toBe(false);
  expect(mine(players[0]!)?.ratedMatches).toBe(10);
  expect(mine(players[1]!)?.rating).not.toBe(mine(players[0]!)?.rating);
  expect(mine(players[0]!,"other")).toBeNull();
  expect(mine(internal)).toBeNull();
  const guest=TestAuth.fromJwtPayload(JSON.stringify({iss:"https://ledger.test.invalid",sub:"guest"}),new ConnectionId(7999n));
  expect(mine(guest)).toBeNull();
  const first=page();
  expect(first.entries.map(r=>r.accountId)).toEqual(ids.slice(0,2));
  expect(first.nextCursor).not.toBeNull();
  const second=test.withReducerTx(internal,ctx=>readLeaderboardCandidate(ctx,{seasonId:"test_pilot",limit:2,cursor:first.nextCursor!}));
  expect(second.entries.map(r=>r.accountId)).toEqual(ids.slice(2));
  expect(second.nextCursor).toBeNull();
});
