import type {Identity} from "spacetimedb";
import type {ReducerCtx} from "spacetimedb/server";
import type spacetimedb from "./schema.ts";
type Ctx=ReducerCtx<typeof spacetimedb.schemaType>;

/** Matchmaking-only exclusion. Manual lobbies and reconnect are unchanged.
 * A ranked settlement lock remains busy even after terminal match until
 * validated release. No scan of historical tickets or gameplay membership. */
export function rankedMatchmakingBusy(ctx:Ctx,identity:Identity):boolean{
  const account=ctx.db.playerAccount.identity.find(identity);
  if(!account)return false;
  if(ctx.db.rankedAccountLock.accountId.find(account.id))return true;
  const queued=ctx.db.rankedQueueTicket.accountId.find(account.id);
  if(!queued)return false;
  if(!queued.identity.isEqual(identity))throw Error("Ranked queue identity mismatch");
  return queued.expiresAtUs>ctx.timestamp.microsSinceUnixEpoch;
}
export function casualMatchmakingBusy(ctx:Ctx,identity:Identity):boolean{
  const recent=ctx.db.recentMatchmakingTickets.identity.find(identity);
  if(!recent)return false;
  const latestId=recent.ticketIds[0];
  const latest=latestId===undefined?null:ctx.db.matchmakingTicket.id.find(latestId);
  if(!latest||!latest.identity.isEqual(identity))throw Error("Invalid matchmaking projection");
  if(latest.status==="queued")return latest.expiresAtUs>ctx.timestamp.microsSinceUnixEpoch;
  if(latest.status!=="matched")return false;
  const match=ctx.db.match.id.find(latest.matchedMatchId);
  if(!match)throw Error("Missing assigned match");
  return match.phase==="lobby"||match.phase==="active";
}
