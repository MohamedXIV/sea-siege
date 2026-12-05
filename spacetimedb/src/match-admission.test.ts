import { expect, it } from "vitest";
import { ConnectionId, TimeDuration } from "spacetimedb";
import { createModuleTestHarness, TestAuth } from "spacetimedb/server/test-utils";
import spacetimedb, * as moduleExports from "./index";
import { ADMISSION_RULES as rules, ADMISSION_WINDOWS, utcWindowStart } from "./sim/admission-policy.ts";
import { MATCH_RULES } from "./sim/match-outcome.ts";

const auth=(n:number)=>TestAuth.fromJwtPayload(JSON.stringify({
  iss:"https://admission.test.invalid",sub:"seat-"+n,
}),new ConnectionId(BigInt(n)));

it("bounds simultaneous lobbies and per-host allocations before world generation",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const host=auth(2001), internal=TestAuth.internal();
  for(let i=0;i<rules.maxHostedLobbies;i++)
    test.withReducerTx(host,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}));
  const before=test.db.worldChunk.count();
  expect(()=>test.withReducerTx(host,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}))).toThrow("hosted lobby limit");
  expect(test.db.worldChunk.count()).toBe(before);
  const old=[...test.db.match.iter()][0]!;
  // Populate only the phase index to isolate the global cap from generation.
  test.withReducerTx(internal,ctx=>{
    for(let i=rules.maxHostedLobbies;i<rules.maxOpenLobbies;i++)
      ctx.db.match.insert({...old,id:0n});
  });
  expect(()=>test.withReducerTx(auth(2002),ctx=>moduleExports.createMatch(ctx,{maxSlots:2}))).toThrow("Lobby capacity");
  test.withReducerTx(host,ctx=>moduleExports.cancelLobby(ctx,{matchId:old.id}));
  test.withReducerTx(auth(2002),ctx=>moduleExports.createMatch(ctx,{maxSlots:2}));
  expect([...test.db.match.phase.filter("lobby")]).toHaveLength(rules.maxOpenLobbies);
});

it("limits starts, releases active capacity at natural finish, and does not charge denied starts",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const internal=TestAuth.internal();
  const ids:bigint[]=[];
  const hosts=Array.from({length:rules.maxActiveMatches+1},(_,i)=>auth(2100+i));
  for(const host of hosts){
    test.withReducerTx(host,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}));
    const id=[...test.db.match.iter()].at(-1)!.id;
    ids.push(id);
    test.withReducerTx(host,ctx=>moduleExports.addBot(ctx,{matchId:id,difficulty:"normal"}));
  }
  for(let i=0;i<rules.maxActiveMatches;i++)
    test.withReducerTx(hosts[i]!,ctx=>moduleExports.startMatch(ctx,{matchId:ids[i]!}));
  const denied=ids.at(-1)!;
  const count=test.db.admissionWindow.key.find("global:start")!.accepted;
  const originalTimer=test.db.lobbyExpiry.matchId.find(denied);
  expect(()=>test.withReducerTx(hosts.at(-1)!,ctx=>moduleExports.startMatch(ctx,{matchId:denied}))).toThrow("Active match capacity");
  expect(test.db.match.id.find(denied)?.phase).toBe("lobby");
  expect(test.db.lobbyExpiry.matchId.find(denied)).toEqual(originalTimer);
  expect(test.db.admissionWindow.key.find("global:start")!.accepted).toBe(count);
  test.clock.advance(TimeDuration.fromMillis(MATCH_RULES.durationMs));
  const deadline=[...test.db.matchDeadline.matchId.filter(ids[0]!)][0]!;
  test.withReducerTx(internal,ctx=>moduleExports.finishMatchAtDeadline(ctx,{arg:deadline}));
  test.withReducerTx(hosts.at(-1)!,ctx=>moduleExports.startMatch(ctx,{matchId:denied}));
  expect([...test.db.match.phase.filter("active")]).toHaveLength(rules.maxActiveMatches);
  expect(test.db.admissionWindow.key.find("global:start")!.accepted).toBe(count+1);
});

it("limits hosted active matches independently of global capacity",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const host=auth(2201);
  for(let i=0;i<rules.maxHostedActiveMatches+1;i++){
    test.withReducerTx(host,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}));
    const id=[...test.db.match.iter()].at(-1)!.id;
    test.withReducerTx(host,ctx=>moduleExports.addBot(ctx,{matchId:id,difficulty:"normal"}));
    if(i<rules.maxHostedActiveMatches)test.withReducerTx(host,ctx=>moduleExports.startMatch(ctx,{matchId:id}));
    else expect(()=>test.withReducerTx(host,ctx=>moduleExports.startMatch(ctx,{matchId:id}))).toThrow("hosted active match limit");
  }
  expect(test.db.admissionWindow.key.find("global:start")!.accepted).toBe(rules.maxHostedActiveMatches);
});

it("limits create/cancel churn and rolls back global quota on host denial; resets in next UTC hour",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const host=auth(2301);
  for(let i=0;i<rules.maxHostCreatesPerUtcHour;i++){
    test.withReducerTx(host,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}));
    const id=[...test.db.match.iter()].at(-1)!.id;
    test.withReducerTx(host,ctx=>moduleExports.cancelLobby(ctx,{matchId:id}));
  }
  expect(()=>test.withReducerTx(host,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}))).toThrow("Your lobby creation rate");
  expect(test.db.admissionWindow.key.find("global:create")!.accepted).toBe(rules.maxHostCreatesPerUtcHour);
  test.clock.advance(TimeDuration.fromMillis(60*60*1000));
  test.withReducerTx(host,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}));
  expect(test.db.admissionWindow.key.find("global:create")!.accepted).toBe(1);
});

it("enforces global accepted-transition quotas and UTC day rollover without touching denied lobbies",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const host=auth(2401),internal=TestAuth.internal();
  test.withReducerTx(internal,ctx=>{
    ctx.db.admissionWindow.insert({key:"global:create",windowStartUs:utcWindowStart(ctx.timestamp.microsSinceUnixEpoch,ADMISSION_WINDOWS.hourUs),accepted:rules.maxCreatesPerUtcHour});
  });
  expect(()=>test.withReducerTx(host,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}))).toThrow("Lobby creation rate");
  expect(test.db.match.count()).toBe(0n);
  expect(test.db.admissionWindow.count()).toBe(1n);
  test.clock.advance(TimeDuration.fromMillis(60*60*1000));
  test.withReducerTx(host,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}));
  const id=[...test.db.match.iter()][0]!.id;
  test.withReducerTx(host,ctx=>moduleExports.addBot(ctx,{matchId:id,difficulty:"normal"}));
  test.withReducerTx(internal,ctx=>{
    ctx.db.admissionWindow.insert({key:"global:start",windowStartUs:utcWindowStart(ctx.timestamp.microsSinceUnixEpoch,ADMISSION_WINDOWS.dayUs),accepted:rules.maxStartsPerUtcDay});
  });
  expect(()=>test.withReducerTx(host,ctx=>moduleExports.startMatch(ctx,{matchId:id}))).toThrow("Daily match start limit");
  expect(test.db.matchDeadline.count()).toBe(0n);
  expect(test.db.match.id.find(id)?.phase).toBe("lobby");
  // Cross the day, then create a fresh lobby; old lobby is beyond its TTL.
  test.clock.advance(TimeDuration.fromMillis(24*60*60*1000));
  test.withReducerTx(host,ctx=>moduleExports.cancelLobby(ctx,{matchId:id}));
  test.withReducerTx(host,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}));
  const next=[...test.db.match.iter()].at(-1)!.id;
  test.withReducerTx(host,ctx=>moduleExports.addBot(ctx,{matchId:next,difficulty:"normal"}));
  test.withReducerTx(host,ctx=>moduleExports.startMatch(ctx,{matchId:next}));
  expect(test.db.admissionWindow.key.find("global:start")!.accepted).toBe(1);
});


it("operator pause denies new allocations and starts, preserves existing memberships and lets matches drain",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const host=auth(2501),guest=auth(2502),internal=TestAuth.internal();
  const create=()=>{
    test.withReducerTx(host,ctx=>moduleExports.createMatch(ctx,{maxSlots:4}));
    return [...test.db.match.iter()].at(-1)!.id;
  };
  const active=create(), waiting=create(), cancellable=create();
  for(const id of [active,waiting]){
    test.withReducerTx(host,ctx=>moduleExports.addBot(ctx,{matchId:id,difficulty:"normal"}));
  }
  test.withReducerTx(host,ctx=>moduleExports.startMatch(ctx,{matchId:active}));
  test.withReducerTx(guest,ctx=>moduleExports.joinMatch(ctx,{matchId:waiting}));
  const originalTimer=test.db.lobbyExpiry.matchId.find(waiting);
  const counts=[...test.db.admissionWindow.iter()];
  test.withReducerTx(internal,ctx=>ctx.db.admissionControl.insert({id:0,paused:true}));
  expect(()=>create()).toThrow("admission is temporarily paused");
  expect(()=>test.withReducerTx(host,ctx=>moduleExports.startMatch(ctx,{matchId:waiting}))).toThrow("admission is temporarily paused");
  expect(()=>test.withReducerTx(host,ctx=>moduleExports.addBot(ctx,{matchId:waiting,difficulty:"normal"}))).toThrow("admission is temporarily paused");
  expect(()=>test.withReducerTx(auth(2503),ctx=>moduleExports.joinMatch(ctx,{matchId:waiting}))).toThrow("admission is temporarily paused");
  test.withReducerTx(guest,ctx=>moduleExports.joinMatch(ctx,{matchId:waiting}));
  expect(test.db.lobbyExpiry.matchId.find(waiting)).toEqual(originalTimer);
  expect([...test.db.admissionWindow.iter()]).toEqual(counts);
  test.withReducerTx(host,ctx=>moduleExports.cancelLobby(ctx,{matchId:cancellable}));
  expect(test.db.match.id.find(cancellable)?.phase).toBe("cancelled");
  test.clock.advance(TimeDuration.fromMillis(MATCH_RULES.durationMs));
  const deadline=[...test.db.matchDeadline.matchId.filter(active)][0]!;
  test.withReducerTx(internal,ctx=>moduleExports.finishMatchAtDeadline(ctx,{arg:deadline}));
  expect(test.db.match.id.find(active)?.phase).toBe("finished");
  expect([...test.db.matchFinalStanding.matchId.filter(active)]).toHaveLength(2);
  test.withReducerTx(internal,ctx=>ctx.db.admissionControl.id.update({id:0,paused:false}));
  test.withReducerTx(host,ctx=>moduleExports.startMatch(ctx,{matchId:waiting}));
  expect(test.db.match.id.find(waiting)?.phase).toBe("active");
  expect(test.db.admissionWindow.key.find("global:start")?.accepted).toBe(2);
});
