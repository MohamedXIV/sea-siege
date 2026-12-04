/** Internal transaction adapter; call only in authorized active reducers. */
import { ScheduleAt } from 'spacetimedb';
import type { ReducerCtx } from 'spacetimedb/server';
import type schema from './schema.ts';
import { COMBAT_RULES } from './sim/combat.ts';
import { hasPotentialCannonContact, operationalCannon, type WakeStructure, type WakeShip } from './sim/combat-activity.ts';
export function wakeCannonCombat(ctx:ReducerCtx<typeof schema.schemaType>,matchId:bigint,
  structures?:readonly WakeStructure[],ships?:()=>readonly WakeShip[]):boolean{
  if([...ctx.db.combatSchedule.matchId.filter(matchId)].length)return false;
  const rows=structures??[...ctx.db.structure.matchId.filter(matchId)];
  if(!rows.some(operationalCannon))return false;
  if(!hasPotentialCannonContact(rows,ships?.()??[...ctx.db.ship.matchId.filter(matchId)]))return false;
  ctx.db.combatSchedule.insert({scheduledId:0n,matchId,
    scheduledAt:ScheduleAt.interval(COMBAT_RULES.tickMicroseconds),lastTickAt:ctx.timestamp});
  return true;
}
