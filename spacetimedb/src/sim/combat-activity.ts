/** Conservative wake gate, not weapon authorization. Actual targeting still
 * uses exact range, LOS, cooldown and ownership in the combat reducer. */
import { COMBAT_RULES } from './combat.ts';
import { SHIP_MOTION_RULES } from './ship-motion.ts';
import { ECONOMY_RULES } from './economy.ts';
import { CONSTRUCTION_RULES } from './construction.ts';
export type WakeShip=Readonly<{ownerSlot:number;hp:number;x:number;y:number}>;
export type WakeStructure=Readonly<{ownerSlot:number;hp:number;kind:string;complete:boolean;connected:boolean;
  gridX:number;gridY:number;width:number;height:number}>;
const range=Math.min(COMBAT_RULES.weapons.cannon.range,COMBAT_RULES.weapons.cannon.vision);
// Two worst-case bounded movement steps, including maximum legal multiplier.
const motionMargin=2*SHIP_MOTION_RULES.speedCellsPerSecond*2*
  Number(SHIP_MOTION_RULES.maxDeltaMicroseconds)/1_000_000;
const yard=CONSTRUCTION_RULES.definitions.shipyard;
const spawnMargin=Math.hypot(yard.width/2+ECONOMY_RULES.shipyardSpawnSearchCells-.5,
  yard.height/2+ECONOMY_RULES.shipyardSpawnSearchCells-.5)+motionMargin;
const buildMargin=CONSTRUCTION_RULES.definitions.command_core.width+motionMargin;
export const COMBAT_WAKE_RULES={range,motionMargin,spawnMargin,buildMargin} as const;
export function operationalCannon(s:WakeStructure):boolean{
  return s.kind==='cannon'&&s.complete&&s.connected&&s.hp>0;
}
export function hasPotentialCannonContact(structures:readonly WakeStructure[],ships:readonly WakeShip[]):boolean{
  for(const cannon of structures){
    if(!operationalCannon(cannon))continue;
    const x=cannon.gridX+cannon.width/2,y=cannon.gridY+cannon.height/2;
    if(ships.some(v=>v.hp>0&&v.ownerSlot!==cannon.ownerSlot&&
      Math.hypot(v.x-x,v.y-y)<=range+motionMargin))return true;
    if(structures.some(s=>s.hp>0&&s.ownerSlot!==cannon.ownerSlot&&
      Math.hypot(s.gridX+s.width/2-x,s.gridY+s.height/2-y)<=
        range+(s.kind==='shipyard'?spawnMargin:buildMargin)))return true;
  }
  return false;
}
