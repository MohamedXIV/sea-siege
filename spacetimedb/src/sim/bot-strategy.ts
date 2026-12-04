/** Cheap deterministic spatial heuristics, using only public contacts and own assets.
 * Geometry is an approximation of approach corridors, not a pathfinder.
 * Actual placement/movement/combat legality remains in the shared dispatchers.
 */
import { COMBAT_RULES } from './combat.ts';
import { CONSTRUCTION_RULES, type StructureKind } from './construction.ts';
import type { BotDifficulty, BotStructure, KnownDeposit, Position, VisibleEnemy, BotShip } from './bot-policy.ts';

export const STRATEGY_RULES = {
  localResourceRadius: COMBAT_RULES.weapons.cannon.range * 1.5,
  corridorDistance: COMBAT_RULES.weapons.cannon.range * 0.7,
  maxApproaches: 3,
  maxLocalDeposits: 3,
  rearToleranceCells: 0.5,
  maxDefensePlatforms: 24,
  economyScoutMinimum: 1,
  fleetCaps: {easy: 6, normal: 10, hard: 14},
  preferredPlacementChecks: 8,
  defenseCaps: { easy: 2, normal: 3, hard: 4 },
  minimumRaidFleet: 2,
  raidWeights: { harvester: 2.4, shipyard: 2.2, salvage_rig: 2.5,
    workshop: 1.8, command_core: 1.4, cannon: 0.75, platform: 0.35, ship: 1.1 },
  siegeCoreWeight: 3.0,
  distanceFloor: COMBAT_RULES.weapons.gunboat.range,
  raidFocusLimits:{ship:2,structure:3},
  raidOverflowPenalty:0.3,
  raidResourceBonus:.6,
} as const;
/** One strategic construction objective, shared by adapter and policy. */
export function constructionGoal(structures:readonly BotStructure[],
  preparingRefits:boolean,difficulty:BotDifficulty):'shipyard'|'salvage_rig'|'workshop'|'cannon'|null{
  const has=(kind:string)=>structures.some(s=>s.kind===kind&&(!s.complete||s.connected));
  if(!has('shipyard'))return 'shipyard';
  if(!has('salvage_rig'))return 'salvage_rig';
  if(preparingRefits&&!has('workshop'))return 'workshop';
  return structures.filter(s=>s.kind==='cannon'&&(!s.complete||s.connected)).length
    <STRATEGY_RULES.defenseCaps[difficulty]?'cannon':null;
}
const range = COMBAT_RULES.weapons.cannon.range;
const dist = (a: Position, b: Position) => Math.hypot(a.x-b.x,a.y-b.y);
const idOrder = (a: {id: bigint}, b: {id: bigint}) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
type Origin = Readonly<{x:number;y:number}>;
export type PlacementStrategy = Readonly<{
  score: (kind: StructureKind, origin: Origin) => number;
  usefulCannon: (origin: Origin) => boolean;
}>;

export function createPlacementStrategy(
  structures: readonly BotStructure[], enemies: readonly VisibleEnemy[],
  deposits: readonly KnownDeposit[],
): PlacementStrategy | null {
  const core = structures.find(s=>s.kind==='command_core' && s.complete);
  if (!core) return null;
  const origin = core.position;
  const nearest = (a: {id:bigint;position:Position}, b: {id:bigint;position:Position}) =>
    dist(origin,a.position)-dist(origin,b.position) || idOrder(a,b);
  const enemyCores = enemies.filter(e=>e.kind==='command_core').sort(nearest);
  const threats = enemies.filter(e=>e.entityType==='ship' && dist(origin,e.position)<=range*2).sort(nearest);
  const approaches = [...threats.slice(0,1), ...enemyCores].slice(0,STRATEGY_RULES.maxApproaches);
  const local = deposits.filter(d=>d.remaining>0 && dist(origin,d.position)<=STRATEGY_RULES.localResourceRadius)
    .sort(nearest).slice(0,STRATEGY_RULES.maxLocalDeposits);
  const bearings = approaches.map(e=>{
    const d=dist(origin,e.position);
    return d>0 ? {x:(e.position.x-origin.x)/d,y:(e.position.y-origin.y)/d,
      distance:Math.min(d,STRATEGY_RULES.corridorDistance)} : null;
  }).filter(b=>b!==null);
  const guards = structures.filter(s=>s.kind==='cannon' && (!s.complete || s.connected));
  const coverage=(p:Position, target:Position)=>Math.max(0,1-dist(p,target)/range);
  const marginal=(p:Position,target:Position)=>coverage(p,target)*
    (1-Math.max(0,...guards.map(g=>coverage(g.position,target))));
  const direction=(p:Position)=> bearings.length ? Math.max(...bearings.map(b=>
    (p.x-origin.x)*b.x+(p.y-origin.y)*b.y)) : 0;
  const center=(kind:StructureKind,o:Origin):Position=>{
    const def=CONSTRUCTION_RULES.definitions[kind];
    return {x:o.x+def.width/2,y:o.y+def.height/2};
  };
  const usefulCannon=(o:Origin)=>{
    const p=center('cannon',o);
    // A rear site is valid only if it adds actual coverage of a local resource.
    return dist(p,origin)<=STRATEGY_RULES.localResourceRadius &&
      (!bearings.length || direction(p)>=-STRATEGY_RULES.rearToleranceCells ||
       local.some(d=>coverage(p,d.position)>0 &&
         guards.every(g=>coverage(g.position,d.position)===0)));
  };
  const score=(kind:StructureKind,o:Origin)=>{
    const p=center(kind,o);
    if(kind==='salvage_rig'){
      const d=local.length ? Math.min(...local.map(n=>dist(p,n.position))) : dist(p,origin);
      return -d;
    }
    if(kind==='cannon' || kind==='platform'){
      const corridor=bearings.length?Math.max(...bearings.map(b=>marginal(p,{
        x:origin.x+b.x*b.distance,y:origin.y+b.y*b.distance}))) : 0;
      const resource=local.length?Math.max(...local.map(n=>marginal(p,n.position))):0;
      return 3*corridor+2*resource+coverage(p,origin)+
        Math.min(1,direction(p)/range)-0.2*dist(p,origin)/range;
    }
    // Keep production infrastructure close to the core, leaving defense
    // and extraction scoring to the structures which actually benefit.
    return -dist(p,origin);
  };
  return {score,usefulCannon};
}

/** Target only public entities. A ship near a deposit is a raiding heuristic,
 * not a read of its private harvest order. */
export const raidTargetKey=(type:VisibleEnemy['entityType'],id:bigint)=>type+':'+id.toString();
export function chooseRaidTarget(ship:BotShip,enemies:readonly VisibleEnemy[],
  deposits:readonly KnownDeposit[],assignments:ReadonlyMap<string,number>=new Map(),
  resourceValues?:ReadonlyMap<string,number>):VisibleEnemy|undefined{
  const w=STRATEGY_RULES.raidWeights;
  let best:VisibleEnemy|undefined, bestScore=-Infinity;
  for(const e of enemies){
    const d=dist(ship.position,e.position);
    if(d<=0)continue;
    let value:number;
    if(e.entityType==='ship'){
      if(resourceValues){
        const resource=resourceValues.get(raidTargetKey(e.entityType,e.id));
        value=resource===undefined?w.ship:w.harvester+resource*STRATEGY_RULES.raidResourceBonus;
      }else{
        value=deposits.some(n=>n.remaining>0 && dist(n.position,e.position)<=
          COMBAT_RULES.weapons.scout.range) ? w.harvester : w.ship;
      }
    }else if(e.kind==='command_core' && ship.kind==='siege'){
      value=STRATEGY_RULES.siegeCoreWeight;
    }else{
      value=w[e.kind as keyof typeof w] ?? w.platform;
    }
    const assigned=assignments.get(raidTargetKey(e.entityType,e.id))??0;
    // Concentrate a few attackers, then prefer another economic objective.
    // Soft penalty, not a prohibition when there is only one opponent left.
    const overflow=Math.max(0,assigned-STRATEGY_RULES.raidFocusLimits[e.entityType]+1);
    const score=value/(STRATEGY_RULES.distanceFloor+d)*
      Math.pow(STRATEGY_RULES.raidOverflowPenalty,overflow);
    if(score>bestScore || (score===bestScore && best &&
      (idOrder(e,best)<0 || (e.id===best.id && e.entityType<best.entityType)))){
      best=e;bestScore=score;
    }
  }
  return best;
}
