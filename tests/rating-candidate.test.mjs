import test from "node:test";
import assert from "node:assert/strict";
import { evaluateRatingCandidate, leaderboardOrderKey, RATING_CANDIDATE as rules } from "../spacetimedb/src/sim/rating-candidate.ts";

const roster=(n,ratings=[])=>Array.from({length:n},(_,i)=>({accountId:BigInt(i+1),rating:ratings[i]??rules.initialRating}));
const places=(...ranks)=>({kind:"placements",placements:ranks.map((rank,i)=>({accountId:BigInt(i+1),rank}))});
const delta=rows=>rows.map(r=>r.delta);
const sum=rows=>rows.reduce((a,r)=>a+r.delta,0);

test("2-player standard Elo reference and equal-rated FFA normalization",()=>{
  assert.deepEqual(delta(evaluateRatingCandidate(roster(2),places(1,2))),[1600,-1600]);
  assert.deepEqual(delta(evaluateRatingCandidate(roster(3),places(1,2,3))),[1600,0,-1600]);
  assert.deepEqual(delta(evaluateRatingCandidate(roster(4),places(1,2,3,4))),[1599,533,-533,-1599]);
});
test("upset gains more than expected win; equal-rated all-draw gives no delta",()=>{
  const players=roster(2,[130000,170000]);
  const upset=evaluateRatingCandidate(players,places(1,2)), expected=evaluateRatingCandidate(players,places(2,1));
  assert.ok(upset[0].delta>-expected[0].delta);
  assert.equal(sum(upset),0);
  assert.deepEqual(delta(evaluateRatingCandidate(roster(4),places(1,1,1,1))),[0,0,0,0]);
});
test("winner-only does not invent loser ties or order",()=>{
  const players=roster(4,[150000,140000,150000,160000]);
  const winner={kind:"winner_only",winnerAccountId:1n};
  const a=evaluateRatingCandidate(players,winner);
  assert.equal(sum(a),0);
  assert.ok(a.slice(1).every(r=>r.delta<0));
  assert.notDeepEqual(a,evaluateRatingCandidate(players,places(1,2,2,2)));
  assert.deepEqual(delta(evaluateRatingCandidate(roster(4),winner)),[1599,-533,-533,-533]);
});
test("explicit competition ties validated and do not favor account ID or slot",()=>{
  const out=evaluateRatingCandidate(roster(4),places(1,2,2,4));
  assert.equal(out[1].delta,out[2].delta);
  assert.equal(sum(out),0);
  assert.throws(()=>evaluateRatingCandidate(roster(4),places(1,2,2,3)),/competition ranks/);
  assert.throws(()=>evaluateRatingCandidate(roster(4),places(2,2,3,4)),/competition ranks/);
});
test("permutation invariance, zero-sum integer transfers and bounded delta",()=>{
  let seed=123456789;
  const next=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
  for(let n=2;n<=4;n++)for(let i=0;i<150;i++){
    const r=roster(n,Array.from({length:n},()=>80000+next()%140001));
    const order=[...r].sort((a,b)=>a.rating-b.rating||(a.accountId<b.accountId?-1:1));
    const outcome={kind:"placements",placements:order.map((p,j)=>({accountId:p.accountId,rank:j+1}))};
    const out=evaluateRatingCandidate(r,outcome);
    assert.deepEqual(out,evaluateRatingCandidate([...r].reverse(),{...outcome,placements:[...outcome.placements].reverse()}));
    assert.equal(sum(out),0);
    assert.ok(out.every(x=>Number.isInteger(x.delta)&&Math.abs(x.delta)<=rules.k+2&&x.before+x.delta===x.after));
  }
});
test("invalid rosters, placement omissions, duplicates and overflow fail closed",()=>{
  assert.throws(()=>evaluateRatingCandidate(roster(1),places(1)),/roster/);
  assert.throws(()=>evaluateRatingCandidate(roster(5),places(1,2,3,4,5)),/roster/);
  assert.throws(()=>evaluateRatingCandidate([roster(2)[0],roster(2)[0]],places(1,2)),/Duplicate/);
  assert.throws(()=>evaluateRatingCandidate(roster(2,[NaN,150000]),places(1,2)),/rating/);
  assert.throws(()=>evaluateRatingCandidate(roster(2),places(1)),/Incomplete/);
  assert.throws(()=>evaluateRatingCandidate(roster(2),{kind:"placements",placements:[{accountId:1n,rank:1},{accountId:1n,rank:2}]}),/placement/);
  assert.throws(()=>evaluateRatingCandidate(roster(2),{kind:"winner_only",winnerAccountId:3n}),/winner/);
  assert.throws(()=>evaluateRatingCandidate(roster(2,[rules.maxRating,rules.maxRating]),places(1,2)),/rating/);
});
test("fixed-width leaderboard key orders signed ratings descending and ties by ID ascending",()=>{
  const r=[
    {accountId:2n,rating:150000},{accountId:10n,rating:150000},{accountId:1n,rating:150000},
    {accountId:3n,rating:-1},{accountId:4n,rating:0},{accountId:5n,rating:rules.maxRating},
    {accountId:6n,rating:rules.minRating},{accountId:rules.maxAccountId,rating:150000},
  ];
  const keyed=[...r].sort((a,b)=>leaderboardOrderKey(a)<leaderboardOrderKey(b)?-1:1);
  assert.deepEqual(keyed.map(x=>x.accountId),[5n,1n,2n,10n,rules.maxAccountId,4n,3n,6n]);
  assert.ok(r.every(x=>leaderboardOrderKey(x).length===25));
  assert.throws(()=>leaderboardOrderKey({accountId:0n,rating:0}),/account ID/);
});
