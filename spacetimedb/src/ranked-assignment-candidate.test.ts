import { expect, it } from "vitest";
import { ConnectionId, TimeDuration } from "spacetimedb";
import { createModuleTestHarness, TestAuth } from "spacetimedb/server/test-utils";
import spacetimedb, * as mod from "./index";
import { enqueueRankedCandidate, cancelRankedCandidate, assignRankedCandidate } from "./ranked-assignment-candidate.ts";
import { releaseCancelledRankedAssignment } from "./ranked-assignment-locks.ts";
import { RANKED_INTEGRATION_CANDIDATE as rules } from "./sim/ranked-integration-candidate.ts";
import { RATING_CANDIDATE } from "./sim/rating-candidate.ts";
import { MATCHMAKING_RULES } from "./sim/matchmaking-policy.ts";
import { MATCH_RULES } from "./sim/match-outcome.ts";
import { ADMISSION_RULES, ADMISSION_WINDOWS, utcWindowStart } from "./sim/admission-policy.ts";
import { ratingScopeKey } from "./sim/rating-ledger-policy.ts";

function setup(n=4) {
  const test=createModuleTestHarness(spacetimedb,mod), internal=TestAuth.internal();
  const players=Array.from({length:n},(_,i)=>TestAuth.fromJwtPayload(
    JSON.stringify({iss:"https://ranked-fixture.test.invalid",sub:"p"+i}),new ConnectionId(8500n+BigInt(i))));
  for(let i=0;i<n;i++) test.withReducerTx(players[i]!,ctx=>mod.registerPlayerProfile(ctx,{handle:"ranked_p"+i}));
  const ids=players.map(p=>mod.myPlayerAccount(test.viewContext(p))[0]!.accountId);
  test.clock.advance(TimeDuration.fromMillis(1000));
  const scope={id:0,seasonId:"isolated_pilot",policyVersion:rules.version,algorithmVersion:RATING_CANDIDATE.version,
    phase:"open",startsAtUs:0n,endsAtUs:0n};
  const enable=()=>test.withReducerTx(internal,ctx=>{
    ctx.db.rankedPilotPolicy.insert(scope);
    for(let i=0;i<n;i++) ctx.db.rankedVerification.insert({accountId:ids[i]!,identity:test.viewContext(players[i]!).sender,verified:true});
  });
  const enqueue=(i:number,minSlots=2,maxSlots=minSlots)=>test.withReducerTx(players[i]!,ctx=>enqueueRankedCandidate(ctx,{minSlots,maxSlots}));
  const assign=()=>test.withReducerTx(internal,ctx=>assignRankedCandidate(ctx));
  const cancel=(i:number,ticketId:bigint)=>test.withReducerTx(players[i]!,ctx=>cancelRankedCandidate(ctx,ticketId));
  return {test,internal,players,ids,scope,enable,enqueue,assign,cancel};
}
it("no default ranked policy or verified account; public path remains disabled",()=>{
  const {test,players,internal,enable,enqueue,ids}=setup();
  expect(enqueue(0)).toEqual({kind:"denied",reason:"ranked-scope-unavailable"});
  enable();
  test.withReducerTx(internal,ctx=>ctx.db.rankedVerification.accountId.delete(ids[0]!));
  expect(enqueue(0)).toEqual({kind:"denied",reason:"verified-account-required"});
  expect(()=>test.withReducerTx(players[1]!,ctx=>mod.enqueueMatchmakingTicket(ctx,{mode:"ranked",minSlots:2,maxSlots:2}))).toThrow("Ranked matchmaking is not enabled");
  expect(()=>test.withReducerTx(players[1]!,ctx=>assignRankedCandidate(ctx))).toThrow("internal-only");
  expect(test.db.rankedQueueTicket.count()).toBe(0n);
  expect(test.db.rankedAccountLock.count()).toBe(0n);
});
it("owner cancellation, idempotent retry and expiry do not allocate or consume duplicate quota",()=>{
  const {test,enable,enqueue,cancel,assign}=setup();
  enable();
  const first=enqueue(0);
  if(first.kind!=="queued")throw Error("Expected ticket");
  expect(enqueue(0)).toEqual(first);
  expect(enqueue(0,3)).toEqual({kind:"denied",reason:"existing-ranked-ticket"});
  expect(test.db.admissionWindow.key.find("global:matchmaking_enqueue:hour")?.accepted).toBe(1);
  expect(cancel(1,first.ticketId)).toBe(false);
  expect(cancel(0,first.ticketId)).toBe(true);
  const second=enqueue(0);
  if(second.kind!=="queued")throw Error("Expected new ticket");
  expect(second.ticketId).not.toBe(first.ticketId);
  expect(cancel(0,first.ticketId)).toBe(false);
  test.clock.advance(TimeDuration.fromMillis(MATCHMAKING_RULES.ticketTtlMs));
  expect(assign().kind).toBe("waiting");
  expect(test.db.rankedQueueTicket.count()).toBe(0n);
  expect(test.db.match.count()).toBe(0n);
});
it.each([2,3,4])("atomically creates a pre-seated %i-player world, freezes assignment and locks accounts",size=>{
  const {test,enable,enqueue,assign,players,ids}=setup(size);
  enable();
  for(let i=0;i<size;i++) expect(enqueue(i,size).kind).toBe("queued");
  const result=assign();
  if(result.kind!=="assigned")throw Error("Expected assignment");
  const id=result.matchId;
  expect(test.db.matchOrigin.matchId.find(id)?.source).toBe("ranked_matchmaking");
  expect([...test.db.matchMember.matchId.filter(id)]).toHaveLength(size);
  expect([...test.db.factionState.matchId.filter(id)]).toHaveLength(size);
  expect([...test.db.ship.matchId.filter(id)]).toHaveLength(size);
  expect(test.db.rankedQueueTicket.count()).toBe(0n);
  expect(test.db.rankedAssignment.matchId.find(id)?.entries.map(e=>e.accountId)).toEqual(ids);
  expect(test.db.rankedAccountLock.count()).toBe(BigInt(size));
  expect(enqueue(0,size)).toEqual({kind:"assigned",matchId:id});
  expect(enqueue(0,size===2?3:2)).toEqual({kind:"denied",reason:"outstanding-ranked-assignment"});
  expect(assign().kind).toBe("waiting");
  expect(test.db.match.count()).toBe(1n);
  const reconnected=TestAuth.fromJwtPayload(JSON.stringify({iss:"https://ranked-fixture.test.invalid",sub:"p0"}),new ConnectionId(8990n));
  test.withReducerTx(reconnected,ctx=>mod.joinMatch(ctx,{matchId:id}));
  expect(test.withReducerTx(reconnected,ctx=>enqueueRankedCandidate(ctx,{minSlots:size,maxSlots:size}))).toEqual({kind:"assigned",matchId:id});
  const outsider=TestAuth.fromJwtPayload(JSON.stringify({iss:"https://ranked-fixture.test.invalid",sub:"outsider"}),new ConnectionId(8991n));
  expect(()=>test.withReducerTx(outsider,ctx=>mod.joinMatch(ctx,{matchId:id}))).toThrow("Ranked roster is locked");
  expect(()=>test.withReducerTx(players[0]!,ctx=>mod.addBot(ctx,{matchId:id,difficulty:"hard"}))).toThrow("Ranked roster is locked");
  expect(mod.publicLobbies(test.viewContext(outsider))).toEqual([]);
  expect(test.db.ratingEvent.count()).toBe(0n);
});
it("capacity or pause preserves tickets and quotas; revoked verification is not matched",()=>{
  const {test,internal,enable,enqueue,assign,ids}=setup();
  enable();enqueue(0);enqueue(1);
  test.withReducerTx(internal,ctx=>ctx.db.admissionControl.insert({id:0,paused:true}));
  expect(assign().kind).toBe("paused");
  expect(test.db.rankedQueueTicket.count()).toBe(2n);
  test.withReducerTx(internal,ctx=>{
    ctx.db.admissionControl.id.update({id:0,paused:false});
    ctx.db.admissionWindow.insert({key:"global:create",windowStartUs:utcWindowStart(ctx.timestamp.microsSinceUnixEpoch,ADMISSION_WINDOWS.hourUs),accepted:ADMISSION_RULES.maxCreatesPerUtcHour});
  });
  expect(assign().kind).toBe("capacity-blocked");
  expect(test.db.rankedQueueTicket.count()).toBe(2n);
  expect(test.db.rankedAccountLock.count()).toBe(0n);
  expect(test.db.admissionWindow.key.find("global:create")?.accepted).toBe(ADMISSION_RULES.maxCreatesPerUtcHour);
  test.withReducerTx(internal,ctx=>ctx.db.rankedVerification.accountId.delete(ids[1]!));
  expect(assign().kind).toBe("waiting");
  expect(test.db.rankedQueueTicket.count()).toBe(1n);
  expect(test.db.match.count()).toBe(0n);
});
it("host cancellation and scheduled lobby expiry release only matching pre-start locks",()=>{
  const {test,internal,players,enable,enqueue,assign}=setup(2);
  enable();enqueue(0);enqueue(1);
  const a=assign();if(a.kind!=="assigned")throw Error("Expected assignment");
  test.withReducerTx(players[0]!,ctx=>mod.cancelLobby(ctx,{matchId:a.matchId}));
  expect(test.db.rankedAccountLock.count()).toBe(0n);
  expect(test.db.rankedAssignment.matchId.find(a.matchId)?.disposition).toBe("cancelled");
  enqueue(0);enqueue(1);
  const b=assign();if(b.kind!=="assigned")throw Error("Expected assignment");
  expect(test.withReducerTx(internal,ctx=>releaseCancelledRankedAssignment(ctx,a.matchId))).toBe(true);
  expect(test.db.rankedAccountLock.count()).toBe(2n);
  const timer=test.db.lobbyExpiry.matchId.find(b.matchId)!;
  test.clock.advance(TimeDuration.fromMillis(Number((timer.deadlineUs-1000000n)/1000n)+1));
  test.withReducerTx(internal,ctx=>mod.expireLobby(ctx,{arg:timer}));
  expect(test.db.rankedAccountLock.count()).toBe(0n);
  expect(test.db.rankedAssignment.matchId.find(b.matchId)?.disposition).toBe("expired");
});
it("finished gameplay keeps locks pending settlement and old evidence denies positive rating",()=>{
  const {test,internal,players,enable,enqueue,assign}=setup(2);
  enable();enqueue(0);enqueue(1);
  const a=assign();if(a.kind!=="assigned")throw Error("Expected assignment");
  test.withReducerTx(players[0]!,ctx=>mod.startMatch(ctx,{matchId:a.matchId}));
  test.clock.advance(TimeDuration.fromMillis(MATCH_RULES.durationMs));
  const arg=[...test.db.matchDeadline.matchId.filter(a.matchId)][0]!;
  test.withReducerTx(internal,ctx=>mod.finishMatchAtDeadline(ctx,{arg}));
  expect(test.db.match.id.find(a.matchId)?.phase).toBe("finished");
  expect(test.db.competitiveAssessment.matchId.find(a.matchId)?.eligible).toBe(false);
  expect(test.db.ratingEvent.count()).toBe(0n);
  expect(test.db.rankedAccountLock.count()).toBe(2n);
  expect(test.db.rankedRatingOutbox.matchId.find(a.matchId)?.state).toBe("pending");
  expect(test.withReducerTx(internal,ctx=>releaseCancelledRankedAssignment(ctx,a.matchId))).toBe(false);
  expect(enqueue(0)).toEqual({kind:"assigned",matchId:a.matchId});
});
it("hard canonical queue cap and stale scope revalidation",()=>{
  const {test,internal,ids,players,scope,enable,enqueue,assign}=setup(21);
  enable();
  for(let i=0;i<20;i++)expect(enqueue(i,4).kind).toBe("queued");
  expect(enqueue(20,4)).toEqual({kind:"denied",reason:"ranked-queue-full"});
  expect(test.db.rankedQueueTicket.count()).toBe(20n);
  test.withReducerTx(internal,ctx=>ctx.db.rankedPilotPolicy.id.update({...scope,seasonId:"other_pilot"}));
  expect(assign().kind).toBe("waiting");
  expect(test.db.rankedQueueTicket.count()).toBe(0n);
  expect(enqueue(20,4).kind).toBe("queued");
  expect(test.db.rankedQueueTicket.accountId.find(ids[20]!)?.scopeKey).toBe(ratingScopeKey("other_pilot"));
  expect(test.db.match.count()).toBe(0n);
});

it("failure after allocation rolls back world, assignment, quota and queue consumption",()=>{
  const {test,internal,enable,enqueue,assign}=setup(2);
  enable();enqueue(0);enqueue(1);
  expect(()=>test.withReducerTx(internal,ctx=>{
    const result=assignRankedCandidate(ctx);
    expect(result.kind).toBe("assigned");
    throw Error("forced rollback after allocation");
  })).toThrow("forced rollback after allocation");
  expect(test.db.match.count()).toBe(0n);
  expect(test.db.rankedAssignment.count()).toBe(0n);
  expect(test.db.rankedAccountLock.count()).toBe(0n);
  expect(test.db.rankedQueueTicket.count()).toBe(2n);
  expect(test.db.admissionWindow.key.find("global:create")).toBeNull();
  expect(assign().kind).toBe("assigned");
});
