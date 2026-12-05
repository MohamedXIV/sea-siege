import test from "node:test";
import assert from "node:assert/strict";
import {COMPETITIVE_POLICY as policy,assessCompetitiveEvidence,validateCompetitiveEvidence} from "../spacetimedb/src/sim/competitive-eligibility-policy.ts";
const roster=()=>[0,1].map(slot=>({factionId:BigInt(slot+1),slot,controller:"human",memberId:BigInt(slot+10),accountId:BigInt(slot+20)}));
function fixture(){
  const start={matchId:1n,startedAtUs:10n,origin:"ranked_matchmaking",policyVersion:policy.version,
    placementVersion:policy.placementVersion,seasonId:"hypothetical",algorithmVersion:"hypothetical",rosterValid:true,entries:roster()};
  const finish={matchId:1n,phase:"finished",startedAtUs:10n,endedAtUs:100n,origin:start.origin,maxSlots:2,
    rosterValid:true,entries:roster(),placement:{version:policy.placementVersion,complete:true,entries:[{slot:0,rank:1},{slot:1,rank:2}]}};
  return {start,finish};
}
test("even structurally valid hypothetical ranked evidence cannot enable rating",()=>{
  const {start,finish}=fixture();
  assert.deepEqual(validateCompetitiveEvidence(start,finish),[]);
  assert.deepEqual(assessCompetitiveEvidence(start,finish),{eligible:false,reasons:["ranked-policy-disabled"]});
});
test("legacy, manual/casual source, unknown rules and tampered generation fail closed",()=>{
  const {start,finish}=fixture();
  assert.ok(assessCompetitiveEvidence(null,finish).reasons.includes("missing-start-evidence"));
  for(const origin of ["manual","casual_matchmaking","legacy_unknown"])assert.ok(validateCompetitiveEvidence({...start,origin},{...finish,origin}).includes("unranked-origin"));
  assert.ok(validateCompetitiveEvidence(start,{...finish,origin:"manual"}).includes("origin-changed"));
  assert.ok(validateCompetitiveEvidence({...start,startedAtUs:9n},finish).includes("start-generation-mismatch"));
  assert.ok(validateCompetitiveEvidence({...start,policyVersion:"other"},finish).includes("unsupported-evidence-version"));
  assert.ok(validateCompetitiveEvidence({...start,seasonId:""},finish).includes("missing-season-or-algorithm"));
});
test("late registration cannot upgrade zero start account; changed registered mapping fails",()=>{
  const {start,finish}=fixture();
  const guest={...start,entries:[start.entries[0],{...start.entries[1],accountId:0n}]};
  assert.deepEqual(validateCompetitiveEvidence(guest,finish),["unregistered-at-start"]);
  assert.ok(validateCompetitiveEvidence(start,{...finish,entries:[finish.entries[0],{...finish.entries[1],accountId:99n}]}).includes("roster-changed"));
});
test("rejects duplicate accounts/seats, bots, incomplete capacity, and substituted members",()=>{
  const {start,finish}=fixture();
  const reason=(entries)=>validateCompetitiveEvidence({...start,entries},finish);
  assert.ok(reason([start.entries[0],{...start.entries[1],accountId:start.entries[0].accountId}]).includes("invalid-start-roster"));
  assert.ok(reason([start.entries[0],{...start.entries[1],slot:0}]).includes("invalid-start-roster"));
  assert.ok(reason([start.entries[0],{...start.entries[1],controller:"bot",memberId:0n,accountId:0n}]).includes("nonhuman-participant"));
  assert.ok(validateCompetitiveEvidence(start,{...finish,maxSlots:4}).includes("unsupported-ranked-capacity"));
  assert.ok(validateCompetitiveEvidence(start,{...finish,entries:[finish.entries[0],{...finish.entries[1],memberId:99n}]}).includes("roster-changed"));
});
test("rejects incomplete placement and malformed ties; explicit first place tie is structural evidence only",()=>{
  const {start,finish}=fixture();
  for(const placement of [null,{...finish.placement,complete:false},{...finish.placement,version:"wrong"}])
    assert.ok(validateCompetitiveEvidence(start,{...finish,placement}).includes("missing-or-unsupported-placement"));
  for(const entries of [[{slot:0,rank:1},{slot:0,rank:2}],[{slot:0,rank:2},{slot:1,rank:2}],[{slot:0,rank:1}]])
    assert.ok(validateCompetitiveEvidence(start,{...finish,placement:{...finish.placement,entries}}).includes("invalid-placement-roster"));
  assert.deepEqual(validateCompetitiveEvidence(start,{...finish,placement:{...finish.placement,entries:[{slot:0,rank:1},{slot:1,rank:1}]}}),[]);
});
