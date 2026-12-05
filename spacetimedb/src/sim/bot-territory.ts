/** Bounded territorial pressure, without claiming nodes or adding a mission table.
 * Inputs are public contacts/resources, own ships and the normal collision map.
 */
import { COMBAT_RULES, terrainLineOfSight, weaponDefinition } from './combat.ts';
import { ECONOMY_RULES } from './economy.ts';
import { isNavigationCellBlocked, type CollisionEnvironment } from './collision.ts';
import type { BotStructure, KnownDeposit, Position, VisibleEnemy } from './bot-policy.ts';
import type { AdvancedResourceKind } from './materials.ts';
export type PressureResource=KnownDeposit&Readonly<{kind?:AdvancedResourceKind}>;
export type PressureVessel=Readonly<{id:bigint;kind:string;hp:number;radiusCells:number;
  x:number;y:number;busy:boolean;routeTarget?:Position;hasAttack:boolean;harvesting:boolean}>;
export type PressurePlan=Readonly<{shipId:bigint;nodeId:bigint;kind?:AdvancedResourceKind;
  destination?:Position}>;
export const TERRITORY_RULES={
  minimumCombatHullCount:3,
  guardMinHpRatio:.65,
  minBaseDistance:COMBAT_RULES.weapons.cannon.range,
  maxEnemyCoreDistance:COMBAT_RULES.weapons.gunboat.range*3,
  guardRadius:ECONOMY_RULES.harvestRangeCells,
  minGuardOffset:ECONOMY_RULES.harvestRangeCells*.5,
  minStock:20,
  stockWeightCap:100,
  resourceWeight:{iron:1,oil:1.7,alloy:1.9,isotope:.65},
  maxSites:3,maxVessels:3,
} as const;
const dist=(a:Position,b:Position)=>Math.hypot(a.x-b.x,a.y-b.y);
const idOrder=(a:{id:bigint},b:{id:bigint})=>a.id<b.id?-1:a.id>b.id?1:0;
export function resourcePressureWeight(node:PressureResource):number{
  return TERRITORY_RULES.resourceWeight[node.kind??'iron']*
    Math.min(1,node.remaining/TERRITORY_RULES.stockWeightCap);
}
export function threatenedResourceValue(position:Position,resources:readonly PressureResource[]):number{
  let value=0;
  for(const node of resources)if(node.remaining>0&&dist(position,node.position)<=TERRITORY_RULES.guardRadius)
    value=Math.max(value,resourcePressureWeight(node));
  return value;
}
function safeBerth(point:Position,node:PressureResource,enemies:readonly VisibleEnemy[],env:CollisionEnvironment):boolean{
  const d=dist(point,node.position);
  if(d<TERRITORY_RULES.minGuardOffset||d>TERRITORY_RULES.guardRadius||
    !terrainLineOfSight(point,node.position,env.terrain,env.mapCells))return false;
  // A lone picket should not park under a known fixed gun.
  return !enemies.some(e=>e.kind==='cannon'&&dist(point,e.position)<=COMBAT_RULES.weapons.cannon.range&&
    terrainLineOfSight(point,e.position,env.terrain,env.mapCells));
}
/** Keep a single viable gunboat already covering/approaching a useful node.
 * Otherwise choose a healthy idle gunboat and a legal nearby cell. No route
 * precomputation: the authoritative move validates the complete path once.
 */
export function planTerritorialPressure(
  structures:readonly BotStructure[],vessels:readonly PressureVessel[],
  enemies:readonly VisibleEnemy[],resources:readonly PressureResource[],
  env:CollisionEnvironment,epoch:bigint,
):PressurePlan|undefined{
  const core=structures.find(s=>s.kind==='command_core'&&s.complete);
  if(!core||!structures.some(s=>s.kind==='shipyard'&&s.complete&&s.connected)||
    vessels.filter(v=>v.kind==='gunboat'||v.kind==='siege').length<TERRITORY_RULES.minimumCombatHullCount)return;
  const cores=enemies.filter(e=>e.kind==='command_core');
  if(!cores.length)return;
  const guns=vessels.filter(v=>v.kind==='gunboat'&&v.hp>=ECONOMY_RULES.ships.gunboat.hp*TERRITORY_RULES.guardMinHpRatio&&
    !v.hasAttack&&!v.harvesting).sort(idOrder);
  if(!guns.length)return;
  const sites=resources.filter(n=>n.remaining>=TERRITORY_RULES.minStock&&
    dist(core.position,n.position)>TERRITORY_RULES.minBaseDistance&&
    cores.some(e=>dist(e.position,n.position)<=TERRITORY_RULES.maxEnemyCoreDistance))
    .map(node=>{
      const enemyDistance=Math.min(...cores.map(e=>dist(e.position,node.position)));
      const ownDistance=dist(core.position,node.position);
      const contested=1/(1+Math.abs(ownDistance-enemyDistance)/COMBAT_RULES.weapons.gunboat.range);
      return {node,score:resourcePressureWeight(node)*(1+contested)/
        (1+ownDistance/TERRITORY_RULES.maxEnemyCoreDistance)};
    }).sort((a,b)=>b.score-a.score||idOrder(a.node,b.node)||
      (a.node.kind??'iron').localeCompare(b.node.kind??'iron'));
  // Derive a guard from existing stationary positions or actual movement
  // destinations, so a valid position does not get reissued every tick.
  for(const {node} of sites)for(const v of guns){
    const point=v.routeTarget??{x:v.x,y:v.y};
    if((!v.busy||v.routeTarget)&&safeBerth(point,node,enemies,env))
      return {shipId:v.id,nodeId:node.id,kind:node.kind};
  }
  const idle=guns.filter(v=>!v.busy);
  if(!idle.length)return;
  for(const {node} of sites.slice(0,TERRITORY_RULES.maxSites)){
    const candidates=idle.slice().sort((a,b)=>dist(a,node.position)-dist(b,node.position)||idOrder(a,b))
      .slice(0,TERRITORY_RULES.maxVessels);
    for(const v of candidates){
      const points:{point:Position;score:number}[]=[];
      const radius=TERRITORY_RULES.guardRadius;
      for(let y=Math.max(0,Math.floor(node.position.y-radius));y<Math.min(env.mapCells,Math.ceil(node.position.y+radius));y++)
        for(let x=Math.max(0,Math.floor(node.position.x-radius));x<Math.min(env.mapCells,Math.ceil(node.position.x+radius));x++){
          const point={x:x+.5,y:y+.5};
          if(dist(v,point)<.1||!safeBerth(point,node,enemies,env))continue;
          // Prefer the home-facing side of the resource, not enemy core.
          points.push({point,score:dist(v,point)+dist(core.position,point)*.25});
        }
      points.sort((a,b)=>a.score-b.score||a.point.y-b.point.y||a.point.x-b.point.x);
      const berths:Position[]=[];
      for(const {point} of points){
        if(isNavigationCellBlocked(Math.floor(point.x),Math.floor(point.y),v.radiusCells,env,v.id))continue;
        berths.push(point);
        if(berths.length===3)break;
      }
      const destination=berths.length?berths[Number(epoch%BigInt(berths.length))]:undefined;
      if(destination)return {shipId:v.id,nodeId:node.id,kind:node.kind,destination};
    }
  }
  return;
}
/** Public extraction risk proxy: a harvest-capable hostile close to a live
 * deposit. Not a claim that the opponent is actually mining it. */
export function raidResourceValues(enemies:readonly VisibleEnemy[],
  resources:readonly PressureResource[]):ReadonlyMap<string,number>{
  const values=new Map<string,number>();
  for(const enemy of enemies){
    if(enemy.entityType!=='ship'||!enemy.kind||
       !weaponDefinition(enemy.kind)||
       !(enemy.kind==='scout'||enemy.kind==='gunboat'))continue;
    const value=threatenedResourceValue(enemy.position,resources);
    if(value>0)values.set(enemy.entityType+':'+enemy.id.toString(),value);
  }
  return values;
}
