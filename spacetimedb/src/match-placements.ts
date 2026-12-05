import { t, type ReducerCtx } from "spacetimedb/server";
import spacetimedb, { placementEntry } from "./schema.ts";
import { PLACEMENT_RULES, resolvePlacements } from "./sim/placement-policy.ts";

type Ctx = ReducerCtx<typeof spacetimedb.schemaType>;

/** Only called on real core loss, after all projectiles in one combat batch.
 * No per-tick write or extra scheduler. Sequence, not wall clock alone, makes
 * separate callbacks distinguishable even at identical observed timestamps. */
export function recordEliminationBatch(
  ctx: Ctx, matchId: bigint, factions: readonly { id: bigint; matchId: bigint; slot: number }[],
): void {
  if (!ctx.senderAuth.isInternal) throw new Error("Elimination recording is internal-only");
  const match=ctx.db.match.id.find(matchId);
  if (!match || match.phase!=="active" || factions.length===0) return;
  const previous=[...ctx.db.factionElimination.matchId.filter(matchId)];
  const batch=previous.reduce((max,row)=>Math.max(max,row.batch),0)+1;
  for (const faction of factions) {
    // Caller is the authoritative reconciliation; a repeated invocation cannot
    // replace the original evidence. Foreign/malformed inputs are ignored.
    if (faction.matchId!==matchId || ctx.db.factionElimination.factionId.find(faction.id)) continue;
    ctx.db.factionElimination.insert({
      factionId:faction.id,matchId,slot:faction.slot,batch,
      observedAtUs:ctx.timestamp.microsSinceUnixEpoch,
    });
  }
}

/** Terminal snapshot, same transaction as final standings. Missing historical
 * evidence becomes an incomplete snapshot, not guessed ranks or failed finish. */
export function recordMatchPlacements(ctx: Ctx,matchId: bigint): void {
  if(!ctx.senderAuth.isInternal)throw new Error("Placement recording is internal-only");
  const match=ctx.db.match.id.find(matchId);
  if(!match || match.phase!=="finished" || ctx.db.matchPlacement.matchId.find(matchId))return;
  const standings=[...ctx.db.matchFinalStanding.matchId.filter(matchId)];
  const factions=[...ctx.db.factionState.matchId.filter(matchId)];
  const factionById=new Map(factions.map(f=>[f.id,f]));
  const events=[...ctx.db.factionElimination.matchId.filter(matchId)];
  const rosterValid=factions.length===standings.length &&
    new Set(factions.map(f=>f.slot)).size===factions.length &&
    standings.every(s=>factions.some(f=>f.slot===s.slot&&f.controller===s.controller)) &&
    events.every(e=>factionById.get(e.factionId)?.slot===e.slot);
  const result=rosterValid
    ? resolvePlacements(standings,events,match.victoryReason,match.winnerSlot,match.startedAtUs,match.endedAtUs)
    : {complete:false,reason:"inconsistent-roster",entries:[]};
  ctx.db.matchPlacement.insert({matchId,version:PLACEMENT_RULES.version,...result});
}

const placementSnapshot=t.object("CompletedMatchPlacement",{
  matchId:t.u64(),version:t.string(),complete:t.bool(),reason:t.string(),
  entries:t.array(placementEntry),
});

/** Point lookup for finished match members only. No global/history subscription,
 * no raw identity or private event timestamp exposure. Legacy absent => []. */
export const getMyMatchPlacements=spacetimedb.procedure(
  {matchId:t.u64()},t.array(placementSnapshot),(ctx,{matchId})=>ctx.withTx(tx=>{
    if(tx.senderAuth.isInternal)return [];
    const match=tx.db.match.id.find(matchId);
    if(!match||match.phase!=="finished")return [];
    if(![...tx.db.matchMember.matchId.filter(matchId)].some(m=>m.identity.isEqual(tx.sender)))return [];
    const row=tx.db.matchPlacement.matchId.find(matchId);
    return row?[row]:[];
  }),
);
