/** Bounded, stateless footprint planning. A deck is a means to a specific
 * mounted building, never a default sink for spare Iron. Preview only:
 * every actual deck/mounted placement still passes the shared validator.
 */
import { CONSTRUCTION_RULES, occupancyIndex, connectedSurfaceCells,
  type BuildRequest, type StructureKind } from './construction.ts';
import { TERRAIN } from './worldgen.ts';
import { STRATEGY_RULES, type PlacementStrategy } from './bot-strategy.ts';
import type { Cell } from './bot-observation.ts';

export type MountedGoal = Exclude<StructureKind,'command_core'|'platform'>;
export type FootprintPlan = Readonly<{origin:Cell; missing:readonly Cell[];
  next:readonly Cell[]; waiting:boolean}>;
const cardinal=[[1,0],[-1,0],[0,1],[0,-1]] as const;
const order=(a:Cell,b:Cell)=>a.y-b.y||a.x-b.x;

/** Enumerate only footprints touching existing connected surfaces. Within
 * each footprint prefer completing existing pads over opening new ones.
 * Incomplete pads count as committed work but cannot conduct connectivity.
 */
export function planMountedFootprint(
  req:Omit<BuildRequest,'kind'|'gridX'|'gridY'>,
  goal:MountedGoal,
  strategy:PlacementStrategy|null,
):FootprintPlan|null{
  const {mapCells:size,structures,ownerSlot,terrain}=req;
  const def=CONSTRUCTION_RULES.definitions[goal];
  const occupied=occupancyIndex(size,structures);
  const connected=connectedSurfaceCells(size,structures,ownerSlot);
  const deposits=new Set(req.deposits.map(p=>p.y*size+p.x));
  const origins=new Map<number,Cell>();
  const inside=(x:number,y:number)=>x>=1&&y>=1&&x<size-1&&y<size-1;
  const water=(x:number,y:number)=>inside(x,y)&&
    (terrain[y*size+x]===TERRAIN.DEEP_WATER||terrain[y*size+x]===TERRAIN.SHALLOW_WATER);
  const add=(x:number,y:number)=>{
    if(inside(x,y)&&inside(x+def.width-1,y+def.height-1))
      origins.set(y*size+x,{x,y});
  };
  for(const n of connected){
    const x=n%size,y=Math.floor(n/size);
    for(const [dx,dy] of [[0,0],...cardinal] as const)
      for(let oy=0;oy<def.height;oy++)for(let ox=0;ox<def.width;ox++)
        add(x+dx-ox,y+dy-oy);
  }
  const plans: {plan:FootprintPlan;score:number;cost:number}[]=[];
  for(const origin of origins.values()){
    if(goal==='cannon'&&strategy&&!strategy.usefulCannon(origin))continue;
    const missing:Cell[]=[], next:Cell[]=[];
    let waiting=false,invalid=false;
    const footprint=new Set<number>();
    for(let dy=0;dy<def.height;dy++)for(let dx=0;dx<def.width;dx++){
      const x=origin.x+dx,y=origin.y+dy,k=y*size+x;
      footprint.add(k);
      const deck=occupied.surface.get(k);
      if(!water(x,y)||deposits.has(k)||occupied.mounted.has(k)||
        (deck&&(deck.ownerSlot!==ownerSlot||deck.kind!=='platform'||
          (deck.complete&&!connected.has(k))))){invalid=true;continue;}
      if(deck){if(!deck.complete)waiting=true;continue;}
      const point={x,y};
      missing.push(point);
      if(cardinal.some(([dx,dy])=>connected.has((y+dy)*size+x+dx)))next.push(point);
    }
    if(invalid||(!next.length&&missing.length&&!waiting))continue;
    if(goal==='shipyard'){
      // A fully enclosed berth cannot become a usable shipyard merely by
      // completing its deck; do not spend on such a footprint.
      let berth=false;
      for(const k of footprint){
        const x=k%size,y=Math.floor(k/size);
        for(const [dx,dy] of cardinal){
          const nx=x+dx,ny=y+dy,n=ny*size+nx;
          if(water(nx,ny)&&!footprint.has(n)&&!occupied.surface.has(n))berth=true;
        }
      }
      if(!berth)continue;
    }
    const platformCount=structures.filter(st=>st.ownerSlot===ownerSlot&&st.kind==='platform').length;
    if(platformCount+missing.length>STRATEGY_RULES.maxDefensePlatforms)continue;
    plans.push({plan:{origin,missing:missing.sort(order),next:next.sort(order),waiting},
      cost:missing.length,score:strategy?.score(goal,origin)??0});
  }
  plans.sort((a,b)=>a.cost-b.cost||Number(b.plan.waiting)-Number(a.plan.waiting)||
    b.score-a.score||order(a.plan.origin,b.plan.origin));
  return plans[0]?.plan??null;
}
