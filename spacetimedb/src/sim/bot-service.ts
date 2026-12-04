/** Stateless bounded service-berth selection. A workshop is a solid
 * footprint, not a valid ship destination. Choose actual water cell centers
 * inside the service radius and rotate among a few nearest valid berths. */
import { isNavigationCellBlocked, type CollisionEnvironment } from './collision.ts';
import { workshopTier } from './workshop.ts';
import type { Position } from './bot-policy.ts';
export const BOT_SERVICE_RULES={alternativeBerths:3} as const;
export function chooseServiceBerth(
  center:Position,level:number,ship:Readonly<{id:bigint;x:number;y:number;radiusCells:number}>,
  env:CollisionEnvironment,epoch:bigint,
):Position|undefined{
  const radius=workshopTier(level).radiusCells;
  const points: {x:number;y:number;distance:number}[]=[];
  for(let y=Math.max(0,Math.floor(center.y-radius));y<Math.min(env.mapCells,Math.ceil(center.y+radius));y++)
    for(let x=Math.max(0,Math.floor(center.x-radius));x<Math.min(env.mapCells,Math.ceil(center.x+radius));x++){
      const px=x+.5,py=y+.5;
      if(Math.hypot(px-center.x,py-center.y)>radius)continue;
      const distance=Math.hypot(px-ship.x,py-ship.y);
      if(distance<.1)continue;
      points.push({x:px,y:py,distance});
    }
  points.sort((a,b)=>a.distance-b.distance||a.y-b.y||a.x-b.x);
  const choices:Position[]=[];
  for(const p of points){
    if(isNavigationCellBlocked(Math.floor(p.x),Math.floor(p.y),ship.radiusCells,env,ship.id))continue;
    choices.push({x:p.x,y:p.y});
    if(choices.length>=BOT_SERVICE_RULES.alternativeBerths)break;
  }
  return choices.length?choices[Number(epoch%BigInt(choices.length))]:undefined;
}
