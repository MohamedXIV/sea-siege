import test from "node:test";
import assert from "node:assert/strict";
import { RANKED_INTEGRATION_CANDIDATE as rules, rankedSearchUpperBound, selectRankedQueueCandidate, planRankedAdmissionCandidate } from "../spacetimedb/src/sim/ranked-integration-candidate.ts";
import { RATING_CANDIDATE } from "../spacetimedb/src/sim/rating-candidate.ts";
import { selectSkillMatchCandidate, SKILL_MATCHMAKING_CANDIDATE, skillRadius } from "../spacetimedb/src/sim/skill-matchmaking-candidate.ts";
import { planRatingEvent, ratingScopeKey } from "../spacetimedb/src/sim/rating-ledger-policy.ts";
import { ticketExpiryDeadlineUs, validateMatchmakingRequest, MATCHMAKING_RULES } from "../spacetimedb/src/sim/matchmaking-policy.ts";

const sec = n => BigInt(n)*1_000_000n;
const now = sec(120), seasonId = "isolated-pilot", scopeKey = ratingScopeKey(seasonId);
const ticket = (n, extra = {}) => ({ id: BigInt(n), accountId: BigInt(n), identityKey: "identity-"+n,
  scopeKey, rating: 150000, minSlots: 2, maxSlots: 4, busy: false,
  createdAtUs: 0n, expiresAtUs: ticketExpiryDeadlineUs(0n), ...extra });
const pick = (rows, excluded = [], at = now) => selectRankedQueueCandidate(rows, seasonId, at, excluded);
const ids = result => result.kind === "matched" ? result.group.map(t => Number(t.id)) : null;
function facts(extra = {}) {
  return { nowUs: now, callerIdentityKey: "identity-1", internalCaller: false, admissionOpen: true,
    season: { id: seasonId, policyVersion: rules.version, algorithmVersion: RATING_CANDIDATE.version,
      phase: "open", startsAtUs: 0n, endsAtUs: null },
    account: { id: 1n, identityKey: "identity-1", profileExists: true, verification: "verified" },
    outstandingMatchId: null, hasQueuedTicket: false, queuedCount: 0, ratingSnapshot: null, ...extra };
}
const request = { minSlots: 2, maxSlots: 4 };
const plan = extra => planRankedAdmissionCandidate(request, facts(extra));

test("ranked cap proves complete DFS budget without changing casual or generic 64 cap", () => {
  assert.equal(rules.maxQueuedTickets,20);
  assert.equal(rankedSearchUpperBound(20),7695);
  assert.equal(rankedSearchUpperBound(21),9275);
  assert.ok(rankedSearchUpperBound(20) <= SKILL_MATCHMAKING_CANDIDATE.maxSearchSteps);
  assert.ok(rankedSearchUpperBound(21) > SKILL_MATCHMAKING_CANDIDATE.maxSearchSteps);
  assert.equal(MATCHMAKING_RULES.maxActiveQueuedTickets,64);
  assert.equal(validateMatchmakingRequest("ranked",2,4).ok,false);
  assert.throws(() => pick(Array.from({length:21},(_,i)=>ticket(i+1))),RangeError);
});

test("adversarial tripartite graph completes without 4-clique or idle retry at final band", () => {
  function graph(n) {
    const rows=Array.from({length:n},(_,i)=>ticket(i+1,{minSlots:4,maxSlots:4}));
    const excluded=[];
    for(let i=0;i<n;i++) for(let j=i+1;j<n;j++) if(i%3===j%3)
      excluded.push({a:rows[i].accountId,b:rows[j].accountId});
    return {rows,excluded};
  }
  const large=graph(64);
  assert.equal(selectSkillMatchCandidate(large.rows,seasonId,now,large.excluded).kind,"budget_exhausted");
  const small=graph(20), result=pick(small.rows,small.excluded);
  assert.equal(result.kind,"waiting");
  assert.equal(result.nextExpansionAtUs,null);
  assert.ok(result.searchSteps<=rankedSearchUpperBound(20));
  assert.equal(result.pairChecks,190);
});

test("queue mutation is a fresh complete search; never uses stale selections or bypasses oldest feasible anchor", () => {
  const rows=[ticket(1),ticket(2),ticket(3),ticket(4),ticket(5)];
  assert.deepEqual(ids(pick(rows)),[1,2,3,4]);
  const after=rows.filter(t=>t.id!==2n).map(t=>t.id===3n?{...t,busy:true}:t);
  after.push(ticket(6,{createdAtUs:now,expiresAtUs:ticketExpiryDeadlineUs(now)}));
  assert.deepEqual(ids(pick(after,[{a:1n,b:4n}])),[1,5,6]);
  assert.deepEqual(ids(pick(after,[{a:1n,b:4n},{a:1n,b:5n},{a:1n,b:6n}])),[4,5,6]);
  assert.equal(pick(rows,[],sec(300)).kind,"waiting");
});

test("seeded capped queues match an independent ordered combinations oracle", () => {
  let seed=20261205; const next=()=>seed=(Math.imul(seed,1664525)+1013904223)>>>0;
  for(let trial=0;trial<60;trial++){
    const rows=Array.from({length:20},(_,i)=>{
      const min=2+next()%3, createdAtUs=sec(next()%121);
      return ticket(i+1,{rating:(1250+next()%501)*100,minSlots:min,maxSlots:min+next()%(5-min),
        createdAtUs,expiresAtUs:ticketExpiryDeadlineUs(createdAtUs),busy:next()%11===0});
    });
    const excluded=[];
    for(let i=0;i<20;i++) for(let j=i+1;j<20;j++) if(next()%5===0) excluded.push({a:rows[i].accountId,b:rows[j].accountId});
    const live=rows.filter(t=>!t.busy).sort((a,b)=>a.createdAtUs<b.createdAtUs?-1:a.createdAtUs>b.createdAtUs?1:a.id<b.id?-1:1);
    const blocked=new Set(excluded.map(p=>[p.a,p.b].sort((a,b)=>a<b?-1:1).join(":")));
    const valid=group=>group.every(a=>a.minSlots<=group.length&&a.maxSlots>=group.length)&&
      group.every((a,i)=>group.slice(i+1).every(b=>Math.abs(a.rating-b.rating)<=Math.min(skillRadius(now,a.createdAtUs),skillRadius(now,b.createdAtUs))&&
        !blocked.has([a.accountId,b.accountId].sort((a,b)=>a<b?-1:1).join(":"))));
    let expected=null;
    outer: for(let a=0;a<live.length;a++) for(let size=4;size>=2;size--){
      const combinations=[];
      const enumerate=(group,start)=>{if(group.length===size){combinations.push(group);return;}
        for(let i=start;i<live.length;i++)enumerate([...group,live[i]],i+1);};
      enumerate([live[a]],a+1);
      const match=combinations.find(valid);
      if(match){expected=match.map(t=>Number(t.id));break outer;}
    }
    const result=pick([...rows].reverse(),excluded);
    assert.deepEqual(ids(result),expected,"trial "+trial);
    assert.ok(result.searchSteps<=rankedSearchUpperBound(20));
  }
});

test("new ranked ticket derives identity, scope, time, rating, and expiry from server facts", () => {
  const result=planRankedAdmissionCandidate({...request,rating:999999,accountId:99n,seasonId:"foreign",createdAtUs:0n},facts());
  assert.equal(result.ok,true);
  assert.deepEqual(result.ticket,{accountId:1n,identityKey:"identity-1",scopeKey,rating:150000,
    minSlots:2,maxSlots:4,busy:false,createdAtUs:now,expiresAtUs:ticketExpiryDeadlineUs(now)});
  const {snapshots}=planRatingEvent({matchId:9n,seasonId,startedAtUs:1n,endedAtUs:2n,
    placements:[{accountId:1n,rank:1},{accountId:2n,rank:2}]},[],3n);
  assert.equal(plan({ratingSnapshot:snapshots[0]}).ticket.rating,151600);
  assert.throws(()=>plan({ratingSnapshot:snapshots[1]}),RangeError);
  assert.throws(()=>plan({ratingSnapshot:{...snapshots[0],rating:999999}}),RangeError);
});

test("ranked admission fails closed for guests, unknown verification, account mismatch, locks, pause and scope", () => {
  const base=facts();
  for(const [extra,reason] of [
    [{account:null},"verified-account-required"],
    [{account:{...base.account,verification:"unknown"}},"verified-account-required"],
    [{account:{...base.account,verification:"unverified"}},"verified-account-required"],
    [{account:{...base.account,identityKey:"other"}},"verified-account-required"],
    [{account:{...base.account,profileExists:false}},"verified-account-required"],
    [{internalCaller:true},"player-identity-required"],
    [{admissionOpen:false},"admission-paused"],
    [{season:null},"ranked-scope-unavailable"],
    [{season:{...base.season,phase:"draining"}},"ranked-scope-unavailable"],
    [{season:{...base.season,endsAtUs:now}},"ranked-scope-unavailable"],
    [{season:{...base.season,policyVersion:"competitive-evidence-v1"}},"ranked-scope-unavailable"],
    [{season:{...base.season,algorithmVersion:"other"}},"ranked-scope-unavailable"],
    [{outstandingMatchId:9n},"outstanding-ranked-assignment"],
    [{hasQueuedTicket:true},"existing-ranked-ticket"],
    [{queuedCount:20},"ranked-queue-full"],
  ]) assert.deepEqual(plan(extra),{ok:false,reason});
  assert.equal(plan({queuedCount:19}).ok,true);
  assert.throws(()=>plan({queuedCount:21}),RangeError);
  assert.deepEqual(planRankedAdmissionCandidate({minSlots:2,maxSlots:8},base),{ok:false,reason:"unsupported-ranked-size"});
});
