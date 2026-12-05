/** Public fixed-gun danger model. Lazy per-faction, per-reducer snapshot:
 * each explored cell's LOS is evaluated at most once per field. No DB writes,
 * private enemy orders, extra timers or per-frame influence-grid rebuild.
 */
import { COMBAT_RULES,terrainLineOfSight } from './combat.ts';
export const THREAT_NAVIGATION_RULES={
  cannonPenalty:2.5,
  maxPenalty:6,
  edgeWeight:.35,
} as const;
export type ThreatStructure=Readonly<{
  ownerSlot:number;kind:string;complete:boolean;connected:boolean;hp:number;
  gridX:number;gridY:number;width:number;height:number;
}>;
export type CellPenalty=(x:number,y:number)=>number;
export function createCannonThreatField(slot:number,terrain:Uint8Array,mapCells:number,
  structures:readonly ThreatStructure[]):CellPenalty|undefined{
  const guns=structures.filter(s=>s.ownerSlot!==slot&&s.kind==='cannon'&&s.complete&&s.connected&&s.hp>0)
    .map(s=>({x:s.gridX+s.width/2,y:s.gridY+s.height/2}));
  if(!guns.length)return;
  const range=Math.min(COMBAT_RULES.weapons.cannon.range,COMBAT_RULES.weapons.cannon.vision);
  const cache=new Float64Array(terrain.length);cache.fill(-1);
  return (x,y)=>{
    const index=y*mapCells+x;
    if(cache[index]!>=0)return cache[index]!;
    const p={x:x+.5,y:y+.5};
    let penalty=0;
    for(const gun of guns){
      const distance=Math.hypot(p.x-gun.x,p.y-gun.y);
      if(distance>range||!terrainLineOfSight(gun,p,terrain,mapCells))continue;
      penalty+=THREAT_NAVIGATION_RULES.cannonPenalty*
        (THREAT_NAVIGATION_RULES.edgeWeight+(1-THREAT_NAVIGATION_RULES.edgeWeight)*(1-distance/range));
      if(penalty>=THREAT_NAVIGATION_RULES.maxPenalty){penalty=THREAT_NAVIGATION_RULES.maxPenalty;break;}
    }
    cache[index]=penalty;
    return penalty;
  };
}
/** Shared lazy lookup for repeated routes within one authoritative tick. */
export function createThreatRouting(
  terrain:Uint8Array,mapCells:number,structures:readonly ThreatStructure[],hardSlots:ReadonlySet<number>,
):(slot:number)=>CellPenalty|undefined{
  const fields=new Map<number,CellPenalty|undefined>();
  return slot=>{
    if(!hardSlots.has(slot))return;
    if(!fields.has(slot))fields.set(slot,createCannonThreatField(slot,terrain,mapCells,structures));
    return fields.get(slot);
  };
}
