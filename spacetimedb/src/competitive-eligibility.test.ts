import { expect,it } from "vitest";
import { ConnectionId,TimeDuration } from "spacetimedb";
import { createModuleTestHarness,TestAuth } from "spacetimedb/server/test-utils";
import spacetimedb,* as mod from "./index";
import {captureCompetitiveStart,recordCompetitiveAssessment} from "./competitive-eligibility.ts";
import {MATCH_RULES} from "./sim/match-outcome.ts";
import {RETENTION_RULES} from "./sim/retention-policy.ts";
import {compactTerminalMatchBatch} from "./retention-compaction.ts";

const auth=(subject:string,conn:bigint)=>TestAuth.fromJwtPayload(JSON.stringify({iss:"https://competitive.test.invalid",sub:subject}),new ConnectionId(conn));
function fixture(){
  const test=createModuleTestHarness(spacetimedb,mod);
  const host=auth("host",7101n),guest=auth("guest",7102n),outsider=auth("outsider",7103n),internal=TestAuth.internal();
  test.withReducerTx(host,ctx=>mod.registerPlayerProfile(ctx,{handle:"rank_host"}));
  const create=(slots=2)=>{
    test.withReducerTx(host,ctx=>mod.createMatch(ctx,{maxSlots:slots}));
    const id=[...test.db.match.iter()].at(-1)!.id;
    test.withReducerTx(guest,ctx=>mod.joinMatch(ctx,{matchId:id}));
    return id;
  };
  const finish=(id:bigint)=>{
    test.clock.advance(TimeDuration.fromMillis(MATCH_RULES.durationMs));
    const deadline=[...test.db.matchDeadline.matchId.filter(id)][0]!;
    test.withReducerTx(internal,ctx=>{
      mod.finishMatchAtDeadline(ctx,{arg:deadline});
      if(ctx.db.matchDeadline.scheduledId.find(deadline.scheduledId))ctx.db.matchDeadline.scheduledId.delete(deadline.scheduledId);
    });
  };
  return {test,host,guest,outsider,internal,create,finish};
}

it("freezes start account and member IDs only after successful authorized start, preserves guest status",()=>{
  const {test,host,guest,outsider,internal,create,finish}=fixture();
  const id=create();
  expect(()=>test.withReducerTx(outsider,ctx=>mod.startMatch(ctx,{matchId:id}))).toThrow("Only the host");
  expect(test.db.competitiveStart.count()).toBe(0n);
  test.withReducerTx(outsider,ctx=>captureCompetitiveStart(ctx,id,ctx.timestamp.microsSinceUnixEpoch));
  expect(test.db.competitiveStart.count()).toBe(0n);
  test.withReducerTx(internal,ctx=>ctx.db.admissionControl.insert({id:0,paused:true}));
  expect(()=>test.withReducerTx(host,ctx=>mod.startMatch(ctx,{matchId:id}))).toThrow("temporarily paused");
  expect(test.db.competitiveStart.count()).toBe(0n);
  test.withReducerTx(internal,ctx=>ctx.db.admissionControl.id.update({id:0,paused:false}));
  test.withReducerTx(host,ctx=>mod.startMatch(ctx,{matchId:id}));
  const start=test.db.competitiveStart.matchId.find(id)!;
  expect(start.origin).toBe("manual");expect(start.rosterValid).toBe(true);
  expect(start.entries.map(e=>e.accountId)).toEqual([mod.myPlayerAccount(test.viewContext(host))[0]!.accountId,0n]);
  expect(start.seasonId).toBe("");expect(start.algorithmVersion).toBe("");
  expect(()=>test.withReducerTx(host,ctx=>mod.startMatch(ctx,{matchId:id}))).toThrow("Lobby unavailable");
  test.withReducerTx(guest,ctx=>mod.registerPlayerProfile(ctx,{handle:"rank_guest"}));
  expect(test.db.competitiveStart.matchId.find(id)).toEqual(start);
  expect(()=>test.withReducerTx(host,ctx=>recordCompetitiveAssessment(ctx,id))).toThrow("internal-only");
  finish(id);
  const result=test.db.competitiveAssessment.matchId.find(id)!;
  expect(result.eligible).toBe(false);
  expect(result.reasons).toContain("unregistered-at-start");
  expect(result.reasons).toContain("unranked-origin");
  expect(result.reasons).not.toContain("roster-changed");
  expect(test.db.competitiveStart.matchId.find(id)).toEqual(start);
  expect(mod.myPlayerStats(test.viewContext(guest))).toHaveLength(1);
  expect(mod.myRecentMatchResults(test.viewContext(guest))[0]?.competitiveEligible).toBe(false);
  test.withReducerTx(internal,ctx=>recordCompetitiveAssessment(ctx,id));
  expect(test.db.competitiveAssessment.count()).toBe(1n);
  test.clock.advance(TimeDuration.fromMillis(RETENTION_RULES.diagnosticGraceMs));
  for(let i=0;i<100;i++){
    const batch=test.withReducerTx(internal,ctx=>compactTerminalMatchBatch(ctx,id));
    if(batch.status==="complete")break;
    expect(batch.status).toBe("more");
  }
  expect([...test.db.ship.matchId.filter(id)]).toHaveLength(0);
  expect(test.db.competitiveStart.matchId.find(id)).toEqual(start);
  expect(test.db.competitiveAssessment.matchId.find(id)).toEqual(result);
});

it("casual matchmaking remains unranked; missing origin and forged origin cannot grant rating",()=>{
  const {test,host,guest,internal,create,finish}=fixture();
  test.withReducerTx(guest,ctx=>mod.registerPlayerProfile(ctx,{handle:"rank_guest"}));
  for(const player of [host,guest])test.withReducerTx(player,ctx=>mod.enqueueMatchmakingTicket(ctx,{mode:"casual",minSlots:2,maxSlots:2}));
  const id=mod.myMatchmakingTickets(test.viewContext(host))[0]!.matchedMatchId;
  test.withReducerTx(host,ctx=>mod.startMatch(ctx,{matchId:id}));
  expect(test.db.competitiveStart.matchId.find(id)?.origin).toBe("casual_matchmaking");
  finish(id);
  expect(test.db.competitiveAssessment.matchId.find(id)?.reasons).toContain("unranked-origin");
  const legacy=create();
  test.withReducerTx(internal,ctx=>ctx.db.matchOrigin.matchId.delete(legacy));
  test.withReducerTx(host,ctx=>mod.startMatch(ctx,{matchId:legacy}));
  expect(test.db.competitiveStart.matchId.find(legacy)?.origin).toBe("legacy_unknown");
  test.withReducerTx(internal,ctx=>ctx.db.matchOrigin.insert({matchId:legacy,source:"ranked_matchmaking"}));
  finish(legacy);
  const assessment=test.db.competitiveAssessment.matchId.find(legacy)!;
  expect(assessment.eligible).toBe(false);expect(assessment.reasons).toContain("origin-changed");
});

it("bots, incomplete placement evidence, legacy active matches and cancelled lobbies cannot rate",()=>{
  const {test,host,internal,create,finish}=fixture();
  const closed=create();
  test.withReducerTx(host,ctx=>mod.cancelLobby(ctx,{matchId:closed}));
  expect(test.db.competitiveStart.matchId.find(closed)).toBeNull();
  test.withReducerTx(internal,ctx=>recordCompetitiveAssessment(ctx,closed));
  expect(test.db.competitiveAssessment.matchId.find(closed)).toBeNull();
  const mixed=create(3);
  test.withReducerTx(host,ctx=>mod.addBot(ctx,{matchId:mixed,difficulty:"easy"}));
  test.withReducerTx(host,ctx=>mod.startMatch(ctx,{matchId:mixed}));
  expect(test.db.competitiveStart.matchId.find(mixed)?.entries[2]?.accountId).toBe(0n);
  test.withReducerTx(internal,ctx=>{
    const faction=[...ctx.db.factionState.matchId.filter(mixed)].find(f=>f.slot===2)!;
    ctx.db.factionState.id.update({...faction,eliminated:true});
    const core=[...ctx.db.structure.matchId.filter(mixed)].find(f=>f.ownerSlot===2&&f.kind==="command_core")!;
    ctx.db.structure.id.delete(core.id);
  });
  finish(mixed);
  expect(test.db.competitiveAssessment.matchId.find(mixed)?.reasons).toContain("nonhuman-participant");
  expect(test.db.competitiveAssessment.matchId.find(mixed)?.reasons).toContain("missing-or-unsupported-placement");
  const legacy=create();
  test.withReducerTx(host,ctx=>mod.startMatch(ctx,{matchId:legacy}));
  test.withReducerTx(internal,ctx=>ctx.db.competitiveStart.matchId.delete(legacy));
  finish(legacy);
  expect(test.db.competitiveAssessment.matchId.find(legacy)?.reasons).toContain("missing-start-evidence");
  expect(test.db.match.id.find(legacy)?.phase).toBe("finished");
});
