import type { ReducerCtx } from "spacetimedb/server";
import type spacetimedb from "./schema.ts";
import { captureRankedStartCandidate, recordRankedRatingOutbox } from "./ranked-rating-evidence.ts";
import { MATCH_CAPACITY } from "./sim/capacity-policy.ts";
import { COMPETITIVE_POLICY, assessCompetitiveEvidence, type RosterEntry } from "./sim/competitive-eligibility-policy.ts";

type Ctx=ReducerCtx<typeof spacetimedb.schemaType>;

/** Match-scoped roster evidence at start and finish only, never per tick. */
function readRoster(ctx:Ctx,matchId:bigint,maxSlots:number):{rosterValid:boolean;entries:RosterEntry[]} {
  const factions=[...ctx.db.factionState.matchId.filter(matchId)];
  const members=[...ctx.db.matchMember.matchId.filter(matchId)];
  const match=ctx.db.match.id.find(matchId);
  if(!match||factions.length>MATCH_CAPACITY.engineMaxSlots||members.length>MATCH_CAPACITY.engineMaxSlots)
    return {rosterValid:false,entries:[]};
  const bySlot=new Map(members.map(m=>[m.slot,m]));
  const identities=new Set(members.map(m=>m.identity.toHexString()));
  let rosterValid=members.length===bySlot.size&&identities.size===members.length&&
    members.some(m=>m.slot===0&&m.identity.isEqual(match.host))&&
    factions.length>=MATCH_CAPACITY.minSlots&&factions.length<=maxSlots&&
    new Set(factions.map(f=>f.slot)).size===factions.length&&
    members.every(m=>factions.some(f=>f.slot===m.slot&&f.controller==="human"&&f.factionKey===m.factionKey));
  const entries=factions.sort((a,b)=>a.slot-b.slot).map(f=>{
    const member=bySlot.get(f.slot);
    if(f.slot>=maxSlots||f.slot<0||(f.controller==="human"?!member||member.factionKey!==f.factionKey:
        f.controller!=="bot"||!!member))rosterValid=false;
    const account=member&&f.controller==="human"?ctx.db.playerAccount.identity.find(member.identity):null;
    const profile=account?ctx.db.playerProfile.accountId.find(account.id):null;
    if(account&&!profile)rosterValid=false;
    return {factionId:f.id,slot:f.slot,controller:f.controller,memberId:member?.id??0n,accountId:profile&&account?account.id:0n};
  });
  return {rosterValid,entries};
}

/** Called inside existing host-authorized start, after admission. Not exported
 * as a reducer; client supplies no roster, policy, season or source. */
export function captureCompetitiveStart(ctx:Ctx,matchId:bigint,startedAtUs:bigint):void {
  const match=ctx.db.match.id.find(matchId);
  if(!match||match.phase!=="lobby"||!match.host.isEqual(ctx.sender)||
      startedAtUs!==ctx.timestamp.microsSinceUnixEpoch||ctx.db.competitiveStart.matchId.find(matchId))return;
  const roster=readRoster(ctx,matchId,match.maxSlots);
  if(ctx.db.matchOrigin.matchId.find(matchId)?.source==="ranked_matchmaking")
    captureRankedStartCandidate(ctx,matchId,startedAtUs,roster);
  ctx.db.competitiveStart.insert({
    matchId,startedAtUs,origin:ctx.db.matchOrigin.matchId.find(matchId)?.source??"legacy_unknown",
    policyVersion:COMPETITIVE_POLICY.version,placementVersion:COMPETITIVE_POLICY.placementVersion,
    seasonId:COMPETITIVE_POLICY.seasonId,algorithmVersion:COMPETITIVE_POLICY.algorithmVersion,...roster,
  });
}

/** Internal terminal denial evidence, not a live rating system. */
export function recordCompetitiveAssessment(ctx:Ctx,matchId:bigint):void {
  if(!ctx.senderAuth.isInternal)throw new Error("Competitive assessment is internal-only");
  const match=ctx.db.match.id.find(matchId);
  if(!match||match.phase!=="finished"||ctx.db.competitiveAssessment.matchId.find(matchId))return;
  const start=ctx.db.competitiveStart.matchId.find(matchId);
  const roster=readRoster(ctx,matchId,match.maxSlots);
  const assessment=assessCompetitiveEvidence(start,{
    matchId,phase:match.phase,startedAtUs:match.startedAtUs,endedAtUs:match.endedAtUs,
    origin:ctx.db.matchOrigin.matchId.find(matchId)?.source??"legacy_unknown",
    maxSlots:match.maxSlots,...roster,placement:ctx.db.matchPlacement.matchId.find(matchId)??null,
  });
  ctx.db.competitiveAssessment.insert({matchId,policyVersion:COMPETITIVE_POLICY.version,...assessment});
  if(ctx.db.matchOrigin.matchId.find(matchId)?.source==="ranked_matchmaking")
    recordRankedRatingOutbox(ctx,matchId,roster);
}
