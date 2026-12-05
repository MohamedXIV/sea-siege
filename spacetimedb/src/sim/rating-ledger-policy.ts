import { RATING_CANDIDATE, evaluateRatingCandidate, leaderboardOrderKey, type CandidatePlacement } from "./rating-candidate.ts";
import { MATCH_CAPACITY } from "./capacity-policy.ts";

/** Experimental storage plan. There is deliberately no approved season or
 * eligibility decision in this module. Pure planning is not authorization. */
export const LEDGER_LIMITS={maxSeasonIdLength:32,maxRatedMatches:0xffff_ffff} as const;
/** Candidate display policy, not approved public onboarding. */
export const LEADERBOARD_CANDIDATE={placementMatches:10,defaultPageSize:20,maxPageSize:50} as const;
export type RatingEventInput=Readonly<{
  matchId:bigint; seasonId:string; startedAtUs:bigint; endedAtUs:bigint;
  placements:readonly CandidatePlacement[];
}>;
export type RatingSnapshot=Readonly<{
  snapshotKey:string; scopeKey:string; seasonId:string; algorithmVersion:string;
  accountId:bigint; rating:number; ratedMatches:number; lastMatchId:bigint; orderKey:string;
  leaderboardQualified:boolean;leaderboardScanKey:string;
}>;
export type RatingTransfer=Readonly<{
  accountId:bigint;rank:number;before:number;delta:number;after:number;
  beforeMatches:number;afterMatches:number;previousMatchId:bigint;
}>;
export type RatingEvent=Readonly<{
  matchId:bigint;scopeKey:string;seasonId:string;algorithmVersion:string;
  startedAtUs:bigint;endedAtUs:bigint;appliedAtUs:bigint;transfers:readonly RatingTransfer[];
}>;
function requireId(id:bigint):void{
  if(typeof id!=="bigint"||id<=0n||id>RATING_CANDIDATE.maxAccountId)throw new RangeError("Invalid ledger ID");
}
export function ratingScopeKey(seasonId:string):string{
  if(typeof seasonId!=="string"||seasonId.length<1||seasonId.length>LEDGER_LIMITS.maxSeasonIdLength||
      !/^[a-z]/.test(seasonId)||/[^a-z0-9_-]/.test(seasonId))throw new RangeError("Invalid season ID");
  return seasonId+":"+RATING_CANDIDATE.version;
}
export function ratingSnapshotKey(seasonId:string,accountId:bigint):string{
  requireId(accountId);return ratingScopeKey(seasonId)+":"+accountId.toString(16).padStart(16,"0");
}
export function scopedRatingOrderKey(seasonId:string,accountId:bigint,rating:number):string{
  return ratingScopeKey(seasonId)+":"+leaderboardOrderKey({accountId,rating});
}
/** One ranged key, scoped and qualification-prefixed. Unique orderKey
 * remains the canonical integrity constraint; this is a derived scan key. */
export function leaderboardScanKey(seasonId:string,accountId:bigint,rating:number,qualified:boolean):string{
  return ratingScopeKey(seasonId)+":"+(qualified?"1":"0")+":"+leaderboardOrderKey({accountId,rating});
}
export function canonicalRatingInput(input:RatingEventInput){
  requireId(input.matchId);
  const scopeKey=ratingScopeKey(input.seasonId);
  if(input.startedAtUs<0n||input.endedAtUs<=input.startedAtUs)throw new RangeError("Invalid rated match time");
  if(input.placements.length<MATCH_CAPACITY.minSlots||input.placements.length>MATCH_CAPACITY.publicMaxSlots)
    throw new RangeError("Invalid ledger roster size");
  const placements=[...input.placements].sort((a,b)=>a.accountId<b.accountId?-1:a.accountId>b.accountId?1:0);
  const seen=new Set<bigint>();
  const ranks:number[]=[];
  for(const p of placements){
    requireId(p.accountId);
    if(seen.has(p.accountId)||!Number.isInteger(p.rank)||p.rank<1||p.rank>placements.length)
      throw new RangeError("Invalid ledger placement");
    seen.add(p.accountId);ranks.push(p.rank);
  }
  ranks.sort((a,b)=>a-b);
  for(let i=0;i<ranks.length;i++)if((i===0||ranks[i]!==ranks[i-1])&&ranks[i]!==i+1)
    throw new RangeError("Invalid competition ranks");
  return {...input,scopeKey,placements};
}

/** Compare original immutable input only, never recompute from current ratings.
 * Reordered identical retries are allowed; changed season/time/roster/rank
 * conflicts. Match ID is unique across every scope. */
export function isSameRatingEvent(event:RatingEvent,input:RatingEventInput):boolean{
  const c=canonicalRatingInput(input);
  return event.matchId===c.matchId&&event.scopeKey===c.scopeKey&&event.seasonId===c.seasonId&&
    event.algorithmVersion===RATING_CANDIDATE.version&&event.startedAtUs===c.startedAtUs&&event.endedAtUs===c.endedAtUs&&
    event.transfers.length===c.placements.length&&event.transfers.every((t,i)=>
      t.accountId===c.placements[i]!.accountId&&t.rank===c.placements[i]!.rank);
}

/** Build all writes from a single pre-update snapshot. No mutable state,
 * implicit current season, arbitrary deltas or partial participant updates. */
export function planRatingEvent(input:RatingEventInput,current:readonly RatingSnapshot[],appliedAtUs:bigint){
  const c=canonicalRatingInput(input);
  if(appliedAtUs<c.endedAtUs)throw new RangeError("Rating application before match finish");
  const byId=new Map<bigint,RatingSnapshot>();
  for(const row of current){
    if(byId.has(row.accountId)||!c.placements.some(p=>p.accountId===row.accountId)||
       row.seasonId!==c.seasonId||row.scopeKey!==c.scopeKey||row.algorithmVersion!==RATING_CANDIDATE.version||
       row.snapshotKey!==ratingSnapshotKey(c.seasonId,row.accountId)||
       row.orderKey!==scopedRatingOrderKey(c.seasonId,row.accountId,row.rating)||
       !Number.isInteger(row.ratedMatches)||row.ratedMatches<1||row.ratedMatches>=LEDGER_LIMITS.maxRatedMatches||
       row.leaderboardQualified!==(row.ratedMatches>=LEADERBOARD_CANDIDATE.placementMatches)||
       row.leaderboardScanKey!==leaderboardScanKey(c.seasonId,row.accountId,row.rating,row.leaderboardQualified)||
       row.lastMatchId===c.matchId)throw new RangeError("Invalid current rating snapshot");
    requireId(row.lastMatchId);byId.set(row.accountId,row);
  }
  const updates=evaluateRatingCandidate(c.placements.map(p=>({
    accountId:p.accountId,rating:byId.get(p.accountId)?.rating??RATING_CANDIDATE.initialRating,
  })),{kind:"placements",placements:c.placements});
  const transfers=updates.map((u,i)=>{
    const prev=byId.get(u.accountId),beforeMatches=prev?.ratedMatches??0;
    return {...u,rank:c.placements[i]!.rank,beforeMatches,afterMatches:beforeMatches+1,previousMatchId:prev?.lastMatchId??0n};
  });
  const event={
    matchId:c.matchId,scopeKey:c.scopeKey,seasonId:c.seasonId,algorithmVersion:RATING_CANDIDATE.version,
    startedAtUs:c.startedAtUs,endedAtUs:c.endedAtUs,appliedAtUs,transfers,
  };
  const snapshots=transfers.map(t=>({
    snapshotKey:ratingSnapshotKey(c.seasonId,t.accountId),scopeKey:c.scopeKey,seasonId:c.seasonId,
    algorithmVersion:RATING_CANDIDATE.version,accountId:t.accountId,rating:t.after,ratedMatches:t.afterMatches,
    lastMatchId:c.matchId,orderKey:scopedRatingOrderKey(c.seasonId,t.accountId,t.after),
    leaderboardQualified:t.afterMatches>=LEADERBOARD_CANDIDATE.placementMatches,
    leaderboardScanKey:leaderboardScanKey(c.seasonId,t.accountId,t.after,t.afterMatches>=LEADERBOARD_CANDIDATE.placementMatches),
  }));
  return {event,snapshots};
}
