/** Stateless bounded service-berth selection. A workshop is a solid
 * footprint, not a valid ship destination. Choose actual water cell centers
 * inside the service radius and rotate among a few nearest valid berths. */
import { isNavigationCellBlocked, type CollisionEnvironment } from './collision.ts';
import { workshopTier, calculateRepair } from './workshop.ts';
import { ECONOMY_RULES } from './economy.ts';
import type { BotDifficulty } from './bot-policy.ts';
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

/** Strategy thresholds only; repair prices and healing limits remain shared. */
export const BOT_RECOVERY_RULES={
  retreatBelow:{easy:0,normal:.25,hard:.45},
  serviceBelow:.85,
  minimumRepairHp:20,
  maxRetreatCandidates:3,
} as const;
export function recoveryQuote(input:Readonly<{
  difficulty:BotDifficulty; hp:number; maxHp:number; level:number;
  salvage:number; inRange:boolean;
}>):Readonly<{requestedHp:number;cost:number}>|undefined{
  const {difficulty,hp,maxHp,level,salvage,inRange}=input;
  const critical=hp/maxHp<=BOT_RECOVERY_RULES.retreatBelow[difficulty];
  if(hp<=0||hp>=maxHp||(!inRange&&!critical)||
    hp/maxHp>=BOT_RECOVERY_RULES.serviceBelow)return;
  const tier=workshopTier(level);
  // Reserve a replacement economy hull unless the vessel is critically hurt.
  const available=Math.max(0,salvage-(critical?0:ECONOMY_RULES.ships.scout.cost));
  const requestedHp=Math.min(maxHp-hp,tier.maxRepairHp,available*tier.hpPerSalvage);
  if(requestedHp<Math.min(BOT_RECOVERY_RULES.minimumRepairHp,maxHp-hp))return;
  const quote=calculateRepair(hp,maxHp,requestedHp,level);
  return {requestedHp,cost:quote.salvageCost};
}
