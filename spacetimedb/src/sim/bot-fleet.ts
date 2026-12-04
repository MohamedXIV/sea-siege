/** Small, stateless combined-arms plans. A pair is inferred each decision
 * from actual owned hulls and public objectives; no artificial squad rows.
 * Actual moves and attacks remain ordinary authoritative commands.
 */
import { COMBAT_RULES, terrainLineOfSight } from './combat.ts';
import { ECONOMY_RULES } from './economy.ts';
import { isNavigationCellBlocked, type CollisionEnvironment } from './collision.ts';
import type { BotShip, Position, VisibleEnemy } from './bot-policy.ts';
export const FLEET_RULES={
  minHealthRatio:.65,
  escortRadius:COMBAT_RULES.weapons.gunboat.range*.75,
  maxRallyDistance:COMBAT_RULES.weapons.gunboat.range*2,
  maxRallyBerths:3,
  // A periodic release window prevents the stateless rally policy from
  // waiting forever on a blocked route. No time-based world mutations.
  rallyWindowUs:12_000_000n,releaseWindowUs:4_000_000n,
  minRallyOffset:2,
  screenRadius:COMBAT_RULES.weapons.gunboat.range*1.5,
  objectiveWeights:{command_core:3,shipyard:2.2,salvage_rig:2.3,cannon:2.6,workshop:1.5},
} as const;
type FleetVessel=BotShip&Readonly<{routeTarget?:Position;radiusCells?:number}>;
export type FleetPlan=Readonly<
  {kind:'rally';siegeId:bigint;escortId:bigint;destination?:Position}|
  {kind:'assault';siegeId:bigint;escortId:bigint;objectiveId:bigint;
    screenTargetId?:bigint; siegeAlreadyAttacking:boolean}
>;
const dist=(a:Position,b:Position)=>Math.hypot(a.x-b.x,a.y-b.y);
const order=(a:{id:bigint},b:{id:bigint})=>a.id<b.id?-1:a.id>b.id?1:0;
const healthy=(s:BotShip)=>s.hp>=ECONOMY_RULES.ships[s.kind].hp*FLEET_RULES.minHealthRatio;
const isObjective=(e:VisibleEnemy)=>e.entityType==='structure'&&e.kind!==undefined&&
  Object.prototype.hasOwnProperty.call(FLEET_RULES.objectiveWeights,e.kind);
const currentTarget=(s:BotShip,enemies:readonly VisibleEnemy[])=>s.attackTarget&&!s.attackTarget.stalled?
  enemies.find(e=>e.id===s.attackTarget?.targetId&&e.entityType===s.attackTarget.targetType):undefined;
function screenTarget(siege:BotShip,escort:BotShip,enemies:readonly VisibleEnemy[]):VisibleEnemy|undefined{
  return enemies.filter(e=>e.entityType==='ship'&&
    dist(siege.position,e.position)<=FLEET_RULES.screenRadius&&
    dist(escort.position,e.position)<=FLEET_RULES.screenRadius)
    .sort((a,b)=>dist(siege.position,a.position)-dist(siege.position,b.position)||order(a,b))[0];
}
export function planCombinedArms(
  ships:readonly FleetVessel[],enemies:readonly VisibleEnemy[],
  excluded:ReadonlySet<bigint>,env:CollisionEnvironment,elapsedUs:bigint,
):FleetPlan|undefined{
  const siegeShips=ships.filter(s=>s.kind==='siege'&&healthy(s)&&!excluded.has(s.id))
    .sort(order);
  const escorts=ships.filter(s=>s.kind==='gunboat'&&healthy(s)&&!excluded.has(s.id)&&!s.attackTarget)
    .sort(order);
  if(!siegeShips.length||!escorts.length)return;
  // Prefer reinforcing a siege already attacking a building. Do not cancel
  // healthy persistent orders; another escort that is already attacking
  // nearby prevents allocating a second escort to the same siege.
  for(const siege of siegeShips){
    const target=currentTarget(siege,enemies);
    if(!target||!isObjective(target))continue;
    if(ships.some(g=>g.kind==='gunboat'&&g.attackTarget&&!g.attackTarget.stalled&&
      !excluded.has(g.id)&&dist(g.position,siege.position)<=FLEET_RULES.escortRadius))continue;
    const escort=escorts.filter(g=>!g.busy&&dist(g.position,siege.position)<=FLEET_RULES.escortRadius)
      .sort((a,b)=>dist(a.position,siege.position)-dist(b.position,siege.position)||order(a,b))[0];
    if(escort)return {kind:'assault',siegeId:siege.id,escortId:escort.id,objectiveId:target.id,
      screenTargetId:screenTarget(siege,escort,enemies)?.id,siegeAlreadyAttacking:true};
  }
  for(const siege of siegeShips){
    if(siege.busy||siege.attackTarget)continue;
    const objectives=enemies.filter(isObjective).sort((a,b)=>{
      const weight=(e:VisibleEnemy)=>FLEET_RULES.objectiveWeights[e.kind as keyof typeof FLEET_RULES.objectiveWeights]/
        (COMBAT_RULES.weapons.siege.range+dist(siege.position,e.position));
      return weight(b)-weight(a)||order(a,b);
    });
    const objective=objectives[0];if(!objective)continue;
    const available=escorts.filter(g=>dist(g.position,siege.position)<=FLEET_RULES.maxRallyDistance)
      .sort((a,b)=>dist(a.position,siege.position)-dist(b.position,siege.position)||order(a,b));
    const close=available.find(g=>!g.busy&&dist(g.position,siege.position)<=FLEET_RULES.escortRadius);
    if(close)return {kind:'assault',siegeId:siege.id,escortId:close.id,objectiveId:objective.id,
      screenTargetId:screenTarget(siege,close,enemies)?.id,siegeAlreadyAttacking:false};
    const cycle=FLEET_RULES.rallyWindowUs+FLEET_RULES.releaseWindowUs;
    if(elapsedUs%cycle>=FLEET_RULES.rallyWindowUs)continue;
    const inbound=available.find(g=>g.routeTarget&&dist(g.routeTarget,siege.position)<=FLEET_RULES.escortRadius);
    if(inbound)return {kind:'rally',siegeId:siege.id,escortId:inbound.id};
    const escort=available.find(g=>!g.busy);if(!escort)continue;
    const center=siege.position,radius=FLEET_RULES.escortRadius;
    const candidates:{position:Position;score:number}[]=[];
    for(let y=Math.max(0,Math.floor(center.y-radius));y<Math.min(env.mapCells,Math.ceil(center.y+radius));y++)
      for(let x=Math.max(0,Math.floor(center.x-radius));x<Math.min(env.mapCells,Math.ceil(center.x+radius));x++){
        const position={x:x+.5,y:y+.5},distance=dist(center,position);
        if(distance<FLEET_RULES.minRallyOffset||distance>radius||
          !terrainLineOfSight(center,position,env.terrain,env.mapCells))continue;
        if(enemies.some(e=>e.kind==='cannon'&&dist(position,e.position)<=COMBAT_RULES.weapons.cannon.range&&
          terrainLineOfSight(position,e.position,env.terrain,env.mapCells)))continue;
        candidates.push({position,score:dist(escort.position,position)});
      }
    candidates.sort((a,b)=>a.score-b.score||a.position.y-b.position.y||a.position.x-b.position.x);
    const berths:Position[]=[];
    for(const {position} of candidates){
      if(isNavigationCellBlocked(Math.floor(position.x),Math.floor(position.y),
        escort.radiusCells??ECONOMY_RULES.ships.gunboat.radius,env,escort.id))continue;
      berths.push(position);
      if(berths.length>=FLEET_RULES.maxRallyBerths)break;
    }
    if(berths.length)return {kind:'rally',siegeId:siege.id,escortId:escort.id,
      destination:berths[Number(elapsedUs/1_000_000n%BigInt(berths.length))]};
  }
  return;
}
