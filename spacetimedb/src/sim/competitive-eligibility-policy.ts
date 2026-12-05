import { MATCH_CAPACITY } from "./capacity-policy.ts";
import { PLACEMENT_RULES } from "./placement-policy.ts";

/** This evidence version cannot authorize rated updates. A future reviewed
 * policy must introduce a new version, not flip a mutable row or flag. */
export const COMPETITIVE_POLICY = {
  version: "competitive-evidence-v1", placementVersion: PLACEMENT_RULES.version,
  seasonId: "", algorithmVersion: "",
} as const;
export type RosterEntry = Readonly<{
  factionId: bigint; slot: number; controller: string; memberId: bigint; accountId: bigint;
}>;
export type StartEvidence = Readonly<{
  matchId: bigint; startedAtUs: bigint; origin: string; policyVersion: string;
  placementVersion: string; seasonId: string; algorithmVersion: string;
  rosterValid: boolean; entries: readonly RosterEntry[];
}>;
export type FinishEvidence = Readonly<{
  matchId: bigint; phase: string; startedAtUs: bigint; endedAtUs: bigint; origin: string;
  maxSlots: number; rosterValid: boolean; entries: readonly RosterEntry[];
  placement: null | Readonly<{ version: string; complete: boolean; entries: readonly {slot:number;rank:number}[] }>;
}>;

function validRoster(entries: readonly RosterEntry[], capacity: number): boolean {
  if (!Number.isInteger(capacity) || capacity < MATCH_CAPACITY.minSlots || capacity > MATCH_CAPACITY.engineMaxSlots ||
      entries.length < MATCH_CAPACITY.minSlots || entries.length > capacity) return false;
  const factions=new Set<bigint>(),slots=new Set<number>(),members=new Set<bigint>(),accounts=new Set<bigint>();
  for (const e of entries) {
    if(e.factionId<=0n||factions.has(e.factionId)||!Number.isInteger(e.slot)||e.slot<0||e.slot>=capacity||slots.has(e.slot))return false;
    if(e.controller==="human"){
      if(e.memberId<=0n||members.has(e.memberId)||e.accountId<0n)return false;
      members.add(e.memberId);
      if(e.accountId!==0n){
        if(accounts.has(e.accountId))return false;
        accounts.add(e.accountId);
      }
    } else if(e.controller!=="bot"||e.memberId!==0n||e.accountId!==0n)return false;
    factions.add(e.factionId);slots.add(e.slot);
  }
  return true;
}

/** Structural diagnostics ONLY; never an authorization API. */
export function validateCompetitiveEvidence(start: StartEvidence|null|undefined, finish: FinishEvidence): string[] {
  const reasons:string[]=[];
  if(finish.phase!=="finished"||finish.endedAtUs<finish.startedAtUs)reasons.push("not-valid-finish");
  if(!start)return [...reasons,"missing-start-evidence"];
  if(start.matchId!==finish.matchId||start.startedAtUs!==finish.startedAtUs)reasons.push("start-generation-mismatch");
  if(start.origin!==finish.origin)reasons.push("origin-changed");
  if(start.origin!=="ranked_matchmaking")reasons.push("unranked-origin");
  if(start.policyVersion!==COMPETITIVE_POLICY.version||start.placementVersion!==COMPETITIVE_POLICY.placementVersion)
    reasons.push("unsupported-evidence-version");
  // Presence is not proof of approval. No season/algorithm is approved here.
  if(!start.seasonId||!start.algorithmVersion)reasons.push("missing-season-or-algorithm");
  if(!start.rosterValid||!validRoster(start.entries,finish.maxSlots))reasons.push("invalid-start-roster");
  if(start.entries.length>MATCH_CAPACITY.publicMaxSlots||finish.maxSlots>MATCH_CAPACITY.publicMaxSlots||
      start.entries.length!==finish.maxSlots)reasons.push("unsupported-ranked-capacity");
  if(start.entries.some(e=>e.controller!=="human"))reasons.push("nonhuman-participant");
  if(start.entries.some(e=>e.controller==="human"&&e.accountId===0n))reasons.push("unregistered-at-start");
  const current=new Map(finish.entries.map(e=>[e.slot,e]));
  if(!finish.rosterValid||!validRoster(finish.entries,finish.maxSlots)||finish.entries.length!==start.entries.length||
      start.entries.some(e=>{
        const f=current.get(e.slot);
        return !f||f.factionId!==e.factionId||f.memberId!==e.memberId||f.controller!==e.controller||
          (e.accountId!==0n&&f.accountId!==e.accountId);
      }))reasons.push("roster-changed");
  const p=finish.placement;
  if(!p||!p.complete||p.version!==start.placementVersion)reasons.push("missing-or-unsupported-placement");
  else {
    const slots=new Set(start.entries.map(e=>e.slot)),seen=new Set<number>(),ranks:number[]=[];
    let invalid=p.entries.length!==start.entries.length;
    for(const e of p.entries){
      if(!slots.has(e.slot)||seen.has(e.slot)||!Number.isInteger(e.rank)||e.rank<1||e.rank>start.entries.length)invalid=true;
      seen.add(e.slot);ranks.push(e.rank);
    }
    ranks.sort((a,b)=>a-b);
    for(let i=0;i<ranks.length;i++)if((i===0||ranks[i]!==ranks[i-1])&&ranks[i]!==i+1)invalid=true;
    if(invalid)reasons.push("invalid-placement-roster");
  }
  return reasons;
}

export function assessCompetitiveEvidence(start:StartEvidence|null|undefined,finish:FinishEvidence): {eligible:false;reasons:string[]} {
  return {eligible:false,reasons:["ranked-policy-disabled",...validateCompetitiveEvidence(start,finish)]};
}
