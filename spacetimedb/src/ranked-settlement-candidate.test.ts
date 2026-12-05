import {recoverRankedScheduledCandidate} from "./ranked-runtime.ts";
import { expect,it } from "vitest";
import { ConnectionId,TimeDuration } from "spacetimedb";
import { createModuleTestHarness,TestAuth } from "spacetimedb/server/test-utils";
import spacetimedb,* as mod from "./index";
import { enqueueRankedCandidate,assignRankedCandidate } from "./ranked-assignment-candidate.ts";
import { claimRankedSettlement,settleRankedCandidate,failRankedSettlement,recoverBlockedRankedSettlement } from "./ranked-settlement-candidate.ts";
import { RANKED_SETTLEMENT_CANDIDATE as delivery } from "./ranked-rating-evidence.ts";
import { RANKED_INTEGRATION_CANDIDATE as rules } from "./sim/ranked-integration-candidate.ts";
import { RATING_CANDIDATE } from "./sim/rating-candidate.ts";
import { MATCH_RULES } from "./sim/match-outcome.ts";
import { ratingSnapshotKey,scopedRatingOrderKey,leaderboardScanKey } from "./sim/rating-ledger-policy.ts";

function setup(size=2){
  const test=createModuleTestHarness(spacetimedb,mod),internal=TestAuth.internal();
  const players=Array.from({length:size},(_,i)=>TestAuth.fromJwtPayload(
    JSON.stringify({iss:"https://ranked-settlement.test.invalid",sub:"p"+i}),new ConnectionId(9100n+BigInt(i))));
  for(let i=0;i<size;i++)test.withReducerTx(players[i]!,ctx=>mod.registerPlayerProfile(ctx,{handle:"settle_p"+i}));
  const ids=players.map(p=>mod.myPlayerAccount(test.viewContext(p))[0]!.accountId);
  const seasonId="isolated_pilot";
  const policy={id:0,seasonId,policyVersion:rules.version,algorithmVersion:RATING_CANDIDATE.version,phase:"open",startsAtUs:0n,endsAtUs:0n};
  test.clock.advance(TimeDuration.fromMillis(1000));
  test.withReducerTx(internal,ctx=>{
    ctx.db.rankedPilotPolicy.insert(policy);
    for(let i=0;i<size;i++)ctx.db.rankedVerification.insert({accountId:ids[i]!,identity:test.viewContext(players[i]!).sender,verified:true});
  });
  for(const player of players)test.withReducerTx(player,ctx=>enqueueRankedCandidate(ctx,{minSlots:size,maxSlots:size}));
  const assigned=test.withReducerTx(internal,ctx=>assignRankedCandidate(ctx));
  if(assigned.kind!=="assigned")throw Error("Expected assignment");
  const matchId=assigned.matchId;
  const start=()=>test.withReducerTx(players[0]!,ctx=>mod.startMatch(ctx,{matchId}));
  const finish=()=>{
    // Create a distinct authoritative deadline score using actual world HP.
    test.withReducerTx(internal,ctx=>{
      for(const core of ctx.db.structure.matchId.filter(matchId))
        if(core.kind==="command_core"&&core.ownerSlot!==0)
          ctx.db.structure.id.update({...core,hp:core.hp-core.ownerSlot});
    });
    test.clock.advance(TimeDuration.fromMillis(MATCH_RULES.durationMs));
    const arg=[...test.db.matchDeadline.matchId.filter(matchId)][0]!;
    test.withReducerTx(internal,ctx=>mod.finishMatchAtDeadline(ctx,{arg}));
  };
  const claim=()=>test.withReducerTx(internal,ctx=>claimRankedSettlement(ctx,matchId));
  const settle=(generation:number)=>test.withReducerTx(internal,ctx=>settleRankedCandidate(ctx,matchId,generation));
  const fail=(generation:number)=>test.withReducerTx(internal,ctx=>failRankedSettlement(ctx,matchId,generation));
  const recover=(generation:number)=>test.withReducerTx(internal,ctx=>recoverBlockedRankedSettlement(ctx,matchId,generation));
  const outbox=()=>test.db.rankedRatingOutbox.matchId.find(matchId)!;
  const advance=(us:bigint)=>test.clock.advance(TimeDuration.fromMillis(Number(us/1000n)));
  return {test,internal,players,ids,matchId,seasonId,policy,start,finish,claim,settle,fail,recover,outbox,advance};
}
it.each([2,3,4])("isolated %i-player finish freezes ranked input then settles atomically under original season",size=>{
  const {test,internal,players,ids,matchId,seasonId,policy,start,finish,claim,settle,outbox}=setup(size);
  start();
  expect(test.db.rankedStartCandidate.matchId.find(matchId)?.entries.map(e=>e.accountId)).toEqual(ids);
  expect(test.db.competitiveStart.matchId.find(matchId)?.policyVersion).toBe("competitive-evidence-v1");
  finish();
  expect(test.db.match.id.find(matchId)?.phase).toBe("finished");
  expect(test.db.competitiveAssessment.matchId.find(matchId)?.eligible).toBe(false);
  expect(outbox().state).toBe("pending");
  expect(outbox().placements).toEqual(ids.map((accountId,i)=>({accountId,rank:i+1})));
  expect(test.db.ratingEvent.count()).toBe(0n);
  expect(test.db.rankedAccountLock.count()).toBe(BigInt(size));
  // Closing admissions / changing active scope does not re-scope settlement.
  test.withReducerTx(internal,ctx=>ctx.db.rankedPilotPolicy.id.update({...policy,seasonId:"next_pilot",phase:"closed"}));
  const lease=claim()!;
  expect(claim()).toBeNull();
  expect(settle(lease.generation)).toEqual({kind:"settled"});
  const event=test.db.ratingEvent.matchId.find(matchId)!;
  expect(event.seasonId).toBe(seasonId);
  expect(event.transfers.map(t=>t.rank)).toEqual(ids.map((_,i)=>i+1));
  expect(event.transfers.reduce((sum,t)=>sum+t.delta,0)).toBe(0);
  expect(event.transfers[0]!.delta).toBeGreaterThan(0);
  expect(test.db.playerRating.count()).toBe(BigInt(size));
  expect(test.db.rankedAccountLock.count()).toBe(0n);
  expect(test.db.rankedAssignment.matchId.find(matchId)?.disposition).toBe("settled");
  expect(outbox().state).toBe("settled");
  expect(settle(lease.generation)).toEqual({kind:"settled"});
  expect(test.db.ratingEvent.count()).toBe(1n);
  expect(test.withReducerTx(players[0]!,ctx=>enqueueRankedCandidate(ctx,{minSlots:size,maxSlots:size}))).toEqual({kind:"denied",reason:"ranked-scope-unavailable"});
});
it("revoked verification before start aborts without writing either start snapshot",()=>{
  const {test,internal,ids,matchId,start}=setup();
  test.withReducerTx(internal,ctx=>ctx.db.rankedVerification.accountId.delete(ids[1]!));
  expect(start).toThrow("Ranked participant no longer eligible");
  expect(test.db.match.id.find(matchId)?.phase).toBe("lobby");
  expect(test.db.competitiveStart.count()).toBe(0n);
  expect(test.db.rankedStartCandidate.count()).toBe(0n);
  expect(test.db.rankedAccountLock.count()).toBe(2n);
});
it("ledger collision rolls back all writes; separate failure accounting and retry preserve finished gameplay",()=>{
  const {test,internal,ids,matchId,seasonId,start,finish,claim,settle,fail,outbox,advance}=setup();
  start();finish();
  const blocker={snapshotKey:ratingSnapshotKey("other",ids[0]!),scopeKey:"fixture",seasonId:"other",
    algorithmVersion:"fixture",accountId:ids[0]!,rating:148400,ratedMatches:1,lastMatchId:999n,leaderboardQualified:false,
    orderKey:scopedRatingOrderKey(seasonId,ids[1]!,148400),leaderboardScanKey:leaderboardScanKey("other",ids[0]!,148400,false)};
  test.withReducerTx(internal,ctx=>ctx.db.playerRating.insert(blocker));
  const lease=claim()!;
  expect(()=>settle(lease.generation)).toThrow();
  expect(test.db.match.id.find(matchId)?.phase).toBe("finished");
  expect(test.db.ratingEvent.count()).toBe(0n);
  expect(test.db.playerRating.count()).toBe(1n);
  expect(test.db.rankedAccountLock.count()).toBe(2n);
  expect(outbox().state).toBe("processing");
  expect(fail(lease.generation)).toBe(true);
  expect(fail(lease.generation)).toBe(false);
  expect(claim()).toBeNull();
  test.withReducerTx(internal,ctx=>ctx.db.playerRating.snapshotKey.delete(blocker.snapshotKey));
  advance(delivery.retryDelayUs);
  const retry=claim()!;
  expect(settle(lease.generation)).toEqual({kind:"stale"});
  expect(settle(retry.generation)).toEqual({kind:"settled"});
  expect(test.db.playerRating.count()).toBe(2n);
  expect(test.db.rankedAccountLock.count()).toBe(0n);
});
it("lease loss exhausts finite retries; only explicit recovery re-arms, stale generation cannot settle",()=>{
  const {test,players,matchId,start,finish,claim,settle,fail,recover,outbox,advance}=setup();
  start();finish();
  expect(()=>test.withReducerTx(players[0]!,ctx=>claimRankedSettlement(ctx,matchId))).toThrow("internal-only");
  let generation=0;
  for(let attempt=0;attempt<delivery.maxAttempts;attempt++){
    const lease=claim()!;
    expect(lease.generation).toBeGreaterThan(generation);
    generation=lease.generation;
    advance(delivery.leaseUs);
    expect(settle(generation)).toEqual({kind:"stale"});
  }
  expect(claim()).toBeNull();
  expect(outbox().state).toBe("blocked");
  expect(claim()).toBeNull();
  expect(test.db.rankedAccountLock.count()).toBe(2n);
  expect(recover(generation-1)).toBe(false);
  expect(recover(generation)).toBe(true);
  const lease=claim()!;
  expect(fail(generation)).toBe(false);
  expect(settle(generation)).toEqual({kind:"stale"});
  expect(settle(lease.generation)).toEqual({kind:"settled"});
  expect(test.db.rankedAccountLock.count()).toBe(0n);
});
it("malformed new start evidence blocks settlement but does not block actual match finish",()=>{
  const {test,internal,matchId,start,finish,claim,recover,outbox}=setup();
  start();
  test.withReducerTx(internal,ctx=>{
    const row=ctx.db.rankedStartCandidate.matchId.find(matchId)!;
    ctx.db.rankedStartCandidate.matchId.update({...row,policyVersion:"competitive-evidence-v1"});
  });
  finish();
  expect(test.db.match.id.find(matchId)?.phase).toBe("finished");
  expect(outbox().state).toBe("blocked");
  expect(outbox().reason).toBe("invalid-terminal-evidence");
  expect(claim()).toBeNull();
  expect(recover(0)).toBe(false);
  expect(test.db.ratingEvent.count()).toBe(0n);
  expect(test.db.rankedAccountLock.count()).toBe(2n);
});

it("scheduled watchdog survives rolled-back apply and replaces stale generation",()=>{
  const {test,internal,players,matchId,start,finish,outbox,advance}=setup();
  start();finish();
  const initial=test.db.rankedSettlementWake.matchId.find(matchId)!;
  expect(test.db.rankedApplyWake.count()).toBe(0n);
  expect(()=>test.withReducerTx(players[0]!,ctx=>mod.runRankedSettlementWake(ctx,{arg:initial}))).toThrow("internal-only");
  advance(1000n);
  test.withReducerTx(internal,ctx=>mod.runRankedSettlementWake(ctx,{arg:initial}));
  const watchdog=test.db.rankedSettlementWake.matchId.find(matchId)!;
  const first=test.db.rankedApplyWake.matchId.find(matchId)!;
  expect(outbox().generation).toBe(1);
  expect(watchdog.dueAtUs).toBe(outbox().dueAtUs);
  advance(1000n);
  expect(()=>test.withReducerTx(players[0]!,ctx=>mod.runRankedApplyWake(ctx,{arg:first}))).toThrow("internal-only");
  expect(()=>test.withReducerTx(internal,ctx=>{
    mod.runRankedApplyWake(ctx,{arg:first});
    expect(ctx.db.ratingEvent.matchId.find(matchId)).not.toBeNull();
    throw Error("force apply rollback");
  })).toThrow("force apply rollback");
  expect(test.db.ratingEvent.count()).toBe(0n);
  expect(test.db.playerRating.count()).toBe(0n);
  expect(test.db.rankedAccountLock.count()).toBe(2n);
  expect(test.db.rankedSettlementWake.matchId.find(matchId)?.scheduledId).toBe(watchdog.scheduledId);
  advance(delivery.leaseUs);
  test.withReducerTx(internal,ctx=>mod.runRankedSettlementWake(ctx,{arg:watchdog}));
  const second=test.db.rankedApplyWake.matchId.find(matchId)!;
  expect(second.generation).toBe(2);
  expect(second.scheduledId).not.toBe(first.scheduledId);
  test.withReducerTx(internal,ctx=>mod.runRankedApplyWake(ctx,{arg:first}));
  expect(test.db.rankedAccountLock.count()).toBe(2n);
  advance(1000n);
  test.withReducerTx(internal,ctx=>mod.runRankedApplyWake(ctx,{arg:second}));
  expect(outbox().state).toBe("settled");
  expect(test.db.rankedSettlementWake.count()).toBe(0n);
  expect(test.db.rankedApplyWake.count()).toBe(0n);
  expect(test.db.rankedAccountLock.count()).toBe(0n);
  expect(test.db.ratingEvent.count()).toBe(1n);
  test.withReducerTx(internal,ctx=>mod.runRankedApplyWake(ctx,{arg:second}));
  expect(test.db.ratingEvent.count()).toBe(1n);
});
it("scheduled watchdog exhausts retries and explicit recovery alone re-arms",()=>{
  const {test,internal,matchId,start,finish,outbox,advance}=setup();
  start();finish();
  advance(1000n);
  for(let i=0;i<delivery.maxAttempts;i++){
    const wake=test.db.rankedSettlementWake.matchId.find(matchId)!;
    test.withReducerTx(internal,ctx=>mod.runRankedSettlementWake(ctx,{arg:wake}));
    expect(outbox().attempts).toBe(i+1);
    advance(delivery.leaseUs);
  }
  const last=test.db.rankedSettlementWake.matchId.find(matchId)!;
  test.withReducerTx(internal,ctx=>mod.runRankedSettlementWake(ctx,{arg:last}));
  expect(outbox().state).toBe("blocked");
  expect(test.db.rankedSettlementWake.count()).toBe(0n);
  expect(test.db.rankedApplyWake.count()).toBe(0n);
  expect(test.db.rankedAccountLock.count()).toBe(2n);
  expect(test.withReducerTx(internal,ctx=>recoverRankedScheduledCandidate(ctx,matchId,delivery.maxAttempts))).toBe(true);
  expect(test.db.rankedSettlementWake.count()).toBe(1n);
  advance(1000n);
  const recovery=test.db.rankedSettlementWake.matchId.find(matchId)!;
  test.withReducerTx(internal,ctx=>mod.runRankedSettlementWake(ctx,{arg:recovery}));
  const apply=test.db.rankedApplyWake.matchId.find(matchId)!;
  expect(apply.generation).toBe(delivery.maxAttempts+1);
  advance(1000n);
  test.withReducerTx(internal,ctx=>mod.runRankedApplyWake(ctx,{arg:apply}));
  expect(outbox().state).toBe("settled");
  expect(test.db.rankedAccountLock.count()).toBe(0n);
});
