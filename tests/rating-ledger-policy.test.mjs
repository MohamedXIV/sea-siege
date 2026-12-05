import test from "node:test";
import assert from "node:assert/strict";
import {planRatingEvent,isSameRatingEvent,ratingScopeKey,ratingSnapshotKey,scopedRatingOrderKey,LEDGER_LIMITS} from "../spacetimedb/src/sim/rating-ledger-policy.ts";
const fixture=(matchId=1n,seasonId="pilot_a",ranks=[1,2,3,4])=>({matchId,seasonId,startedAtUs:10n,endedAtUs:20n,placements:ranks.map((rank,i)=>({accountId:BigInt(i+1),rank}))});
test("initial ledger event records integer transfers, count and prior match for every participant",()=>{
  const p=planRatingEvent(fixture(),[],30n);
  assert.deepEqual(p.event.transfers.map(t=>t.delta),[1599,533,-533,-1599]);
  assert.equal(p.event.transfers.reduce((sum,t)=>sum+t.delta,0),0);
  assert.ok(p.event.transfers.every(t=>t.before===150000&&t.beforeMatches===0&&t.afterMatches===1&&t.previousMatchId===0n));
  assert.deepEqual(p.snapshots.map(s=>s.rating),p.event.transfers.map(t=>t.after));
  assert.ok(p.snapshots.every(s=>s.lastMatchId===1n&&s.ratedMatches===1));
});
test("next event reads one pre-match snapshot, records chain and does not mutate previous event",()=>{
  const a=planRatingEvent(fixture(),[],30n);
  const b=planRatingEvent(fixture(2n,"pilot_a",[4,3,2,1]),a.snapshots,40n);
  assert.deepEqual(b.event.transfers.map(t=>t.before),a.snapshots.map(s=>s.rating));
  assert.ok(b.event.transfers.every(t=>t.previousMatchId===1n&&t.beforeMatches===1&&t.afterMatches===2));
  assert.ok(a.event.transfers.every(t=>t.afterMatches===1));
  assert.equal(b.event.transfers.reduce((sum,t)=>sum+t.delta,0),0);
});
test("duplicate identity is immutable across order, season, generation and rank changes",()=>{
  const f=fixture(),p=planRatingEvent(f,[],30n);
  assert.equal(isSameRatingEvent(p.event,{...f,placements:[...f.placements].reverse()}),true);
  for(const changed of [{...f,seasonId:"pilot_b"},{...f,endedAtUs:21n},fixture(1n,"pilot_a",[2,1,3,4]),fixture(2n)])
    assert.equal(isSameRatingEvent(p.event,changed),false);
});
test("invalid input and stale/malformed snapshots fail before plan creation",()=>{
  const f=fixture(),p=planRatingEvent(f,[],30n),next=fixture(2n);
  for(const invalid of [{...f,seasonId:"a:b"},{...f,seasonId:"pilot\n"},{...f,matchId:0n},{...f,endedAtUs:10n},fixture(1n,"pilot_a",[1,1,2,4]),{...f,placements:[f.placements[0],f.placements[0]]}])
    assert.throws(()=>planRatingEvent(invalid,[],30n),RangeError);
  assert.throws(()=>planRatingEvent(f,[],19n),/before match finish/);
  for(const corrupt of [{...p.snapshots[0],orderKey:"bad"},{...p.snapshots[0],ratedMatches:LEDGER_LIMITS.maxRatedMatches},{...p.snapshots[0],lastMatchId:2n},{...p.snapshots[0],seasonId:"other"},{...p.snapshots[0],rating:NaN}])
    assert.throws(()=>planRatingEvent(next,[corrupt],30n),RangeError);
  assert.throws(()=>planRatingEvent(next,[p.snapshots[0],p.snapshots[0]],30n),/Invalid current/);
});
test("scope keys isolate seasons; lexicographic keys support rating descending and ID ascending",()=>{
  const keys=[{id:10n,rating:150000},{id:1n,rating:150000},{id:2n,rating:151000},{id:3n,rating:-50}].map(x=>({id:x.id,key:scopedRatingOrderKey("pilot_a",x.id,x.rating)}));
  assert.deepEqual(keys.sort((a,b)=>a.key<b.key?-1:1).map(x=>x.id),[2n,1n,10n,3n]);
  assert.notEqual(ratingSnapshotKey("pilot_a",1n),ratingSnapshotKey("pilot_b",1n));
  assert.ok(keys.every(x=>x.key.startsWith(ratingScopeKey("pilot_a")+":")));
  assert.throws(()=>ratingSnapshotKey("pilot_a",0n),/Invalid ledger ID/);
});
