import type { ReducerCtx } from "spacetimedb/server";
import type spacetimedb from "./schema.ts";

/** Cancel only this match's construction timers via existing indexes.
 * Keep finished world snapshots intact. */
export function cancelMatchConstruction(ctx:ReducerCtx<typeof spacetimedb.schemaType>,matchId:bigint):void{
  for(const structure of ctx.db.structure.matchId.filter(matchId)){
    for(const pending of Array.from(ctx.db.constructionSchedule.structureId.filter(structure.id)))
      ctx.db.constructionSchedule.scheduledId.delete(pending.scheduledId);
  }
}
