import type { ReducerCtx } from "spacetimedb/server";
import type spacetimedb from "./schema.ts";
import { MATCH_CAPACITY } from "./sim/capacity-policy.ts";

type Ctx = ReducerCtx<typeof spacetimedb.schemaType>;

/** Called only after canonical pre-start cancellation/expiry. Validate every
 * lock before any release. Inconsistent evidence leaves all locks held for
 * review without preventing the gameplay lobby from closing. Never release
 * a started or finished match here. */
export function releaseCancelledRankedAssignment(ctx: Ctx, matchId: bigint): boolean {
  if (ctx.db.matchOrigin.matchId.find(matchId)?.source !== "ranked_matchmaking") return false;
  const match = ctx.db.match.id.find(matchId);
  const assignment = ctx.db.rankedAssignment.matchId.find(matchId);
  if (!match || !assignment || match.startedAtUs !== 0n ||
      (match.phase !== "cancelled" && match.phase !== "expired")) return false;
  if (assignment.disposition === "cancelled" || assignment.disposition === "expired") return true;
  if (assignment.disposition !== "outstanding" || assignment.entries.length !== match.maxSlots ||
      assignment.entries.length < MATCH_CAPACITY.minSlots || assignment.entries.length > MATCH_CAPACITY.publicMaxSlots ||
      new Set(assignment.entries.map(e => e.accountId)).size !== assignment.entries.length) return false;
  let actualCount=0;
  for(const lock of ctx.db.rankedAccountLock.matchId.filter(matchId)){
    if(++actualCount>assignment.entries.length||
       !assignment.entries.some(e=>e.accountId===lock.accountId&&e.ticketId===lock.ticketId))return false;
  }
  if(actualCount!==assignment.entries.length)return false;
  for (const e of assignment.entries) {
    const lock = ctx.db.rankedAccountLock.accountId.find(e.accountId);
    if (!lock || lock.matchId !== matchId || lock.ticketId !== e.ticketId) return false;
  }
  for (const e of assignment.entries) ctx.db.rankedAccountLock.accountId.delete(e.accountId);
  ctx.db.rankedAssignment.matchId.update({ ...assignment, disposition: match.phase });
  return true;
}
