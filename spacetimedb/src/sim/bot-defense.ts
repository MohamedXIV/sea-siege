/** Bounded strategic reinforcement, using public enemy positions/kinds
 * and own health/orders. Proximity plus actual terrain LOS is a threat proxy,
 * not a read of an enemy's private attack order.
 */
import { COMBAT_RULES, terrainLineOfSight, weaponDefinition } from './combat.ts';
import { CONSTRUCTION_RULES } from './construction.ts';
import { ECONOMY_RULES } from './economy.ts';
import type { BotDifficulty,BotShip,BotStructure,Position,VisibleEnemy } from './bot-policy.ts';
export const BASE_DEFENSE_RULES={
  alertMargin:1.5,
  criticalCoreRatio:.55,
  minimumCombatHpRatio:.45,
  maxDefenders:{easy:0,normal:1,hard:3},
  maxRecall:{easy:0,normal:1,hard:2},
  cannonCoverageCredit:.65,
  activeRaidPenalty:COMBAT_RULES.weapons.gunboat.range,
  siegePenalty:COMBAT_RULES.weapons.gunboat.range*.75,
  coreThreatWeight:1.35,
  infrastructureThreatWeight:.8,
} as const;
export type DefenseAssignment=Readonly<{shipId:bigint;targetId:bigint}>;
export type DefensePlan=Readonly<{assignments:readonly DefenseAssignment[];critical:boolean;desired:number;committed:number}>;
const distance=(a:Position,b:Position)=>Math.hypot(a.x-b.x,a.y-b.y);
const byId=(a:{id:bigint},b:{id:bigint})=>a.id<b.id?-1:a.id>b.id?1:0;
const gunboatDps=COMBAT_RULES.weapons.gunboat.damage/COMBAT_RULES.weapons.gunboat.cooldownMs;
export function planBaseDefense(
  structures:readonly BotStructure[],ships:readonly BotShip[],enemies:readonly VisibleEnemy[],
  difficulty:BotDifficulty,excluded:ReadonlySet<bigint>,terrain:Uint8Array,mapCells:number,
):DefensePlan|undefined{
  const cap=BASE_DEFENSE_RULES.maxDefenders[difficulty];
  if(!cap)return;
  const core=structures.find(s=>s.kind==='command_core'&&s.complete);
  if(!core)return;
  const assets=structures.filter(s=>s.complete&&
    (s.kind==='command_core'||(s.connected&&['shipyard','salvage_rig','workshop'].includes(s.kind))));
  const critical=core.hp!==undefined&&core.hp<=CONSTRUCTION_RULES.definitions.command_core.hp*
    BASE_DEFENSE_RULES.criticalCoreRatio;
  const threats:{enemy:VisibleEnemy;pressure:number;coreThreat:boolean}[]=[];
  for(const enemy of enemies){
    if(enemy.entityType!=='ship'||!enemy.kind)continue;
    const weapon=weaponDefinition(enemy.kind);
    if(!weapon)continue;
    const range=Math.min(weapon.range,weapon.vision)+BASE_DEFENSE_RULES.alertMargin;
    const nearby=assets.filter(a=>distance(a.position,enemy.position)<=range&&
      terrainLineOfSight(enemy.position,a.position,terrain,mapCells));
    if(!nearby.length)continue;
    const coreThreat=nearby.some(a=>a.kind==='command_core');
    const pressure=weapon.damage/weapon.cooldownMs/gunboatDps*
      (coreThreat?BASE_DEFENSE_RULES.coreThreatWeight:BASE_DEFENSE_RULES.infrastructureThreatWeight);
    threats.push({enemy,pressure,coreThreat});
  }
  if(!threats.length)return;
  // Each working cannon counts at most once, even if several targets overlap.
  const covering=structures.filter(s=>s.kind==='cannon'&&s.complete&&s.connected&&
    threats.some(t=>distance(s.position,t.enemy.position)<=COMBAT_RULES.weapons.cannon.range&&
      terrainLineOfSight(s.position,t.enemy.position,terrain,mapCells))).length;
  const pressure=threats.reduce((sum,t)=>sum+t.pressure,0);
  const emergency=critical&&threats.some(t=>t.coreThreat);
  const desired=Math.min(cap,Math.max(emergency?1:0,
    Math.ceil(pressure-covering*BASE_DEFENSE_RULES.cannonCoverageCredit)));
  const combat=ships.filter(s=>s.kind!=='scout'&&!excluded.has(s.id)&&
    s.hp>=ECONOMY_RULES.ships[s.kind].hp*BASE_DEFENSE_RULES.minimumCombatHpRatio);
  const threatIds=new Set(threats.map(t=>t.enemy.id));
  const assignments:DefenseAssignment[]=[];
  const targetCounts=new Map<bigint,number>();
  let committed=0;
  const candidates=combat.filter(s=>{
    const a=s.attackTarget;
    if(a&&a.targetType==='ship'&&!a.stalled&&threatIds.has(a.targetId)){
      committed++;targetCounts.set(a.targetId,(targetCounts.get(a.targetId)??0)+1);
      return false;
    }
    return true;
  });
  const limit=Math.min(BASE_DEFENSE_RULES.maxRecall[difficulty],Math.max(0,desired-committed));
  for(let count=0;count<limit;count++){
    let best:{ship:BotShip;target:VisibleEnemy;score:number}|undefined;
    for(const ship of candidates){
      if(assignments.some(a=>a.shipId===ship.id))continue;
      for(const t of threats){
        const a=ship.attackTarget;
        // Adapter intentionally rejects repeated same-target orders, even stalled.
        if(a?.targetType==='ship'&&a.targetId===t.enemy.id)continue;
        const score=t.pressure*(emergency&&t.coreThreat?2:1)/
          ((1+(targetCounts.get(t.enemy.id)??0))*
          (1+distance(ship.position,t.enemy.position)+
           (ship.attackTarget&&!ship.attackTarget.stalled&&!emergency?BASE_DEFENSE_RULES.activeRaidPenalty:0)+
           (ship.kind==='siege'?BASE_DEFENSE_RULES.siegePenalty:0)));
        if(!best||score>best.score||(score===best.score&&
          (byId(ship,best.ship)<0||(ship.id===best.ship.id&&byId(t.enemy,best.target)<0))))
          best={ship,target:t.enemy,score};
      }
    }
    if(!best)break;
    assignments.push({shipId:best.ship.id,targetId:best.target.id});
    targetCounts.set(best.target.id,(targetCounts.get(best.target.id)??0)+1);
  }
  return {assignments,critical:emergency,desired,committed};
}
