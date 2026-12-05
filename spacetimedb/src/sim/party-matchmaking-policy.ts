import {MATCHMAKING_RULES as rules} from "./matchmaking-policy.ts";
export type QueueUnit=Readonly<{id:bigint;createdAtUs:bigint;minSlots:number;maxSlots:number;mode:string;size:number}>;
const fifo=(a:QueueUnit,b:QueueUnit)=>a.createdAtUs<b.createdAtUs?-1:a.createdAtUs>b.createdAtUs?1:a.id<b.id?-1:a.id>b.id?1:0;
/** Whole units only. For each possible final player count, suffix subset-sum
 * DP finds exact reachable seat counts, then reconstructs oldest feasible
 * subset. O(units * maxSlots^2), bounded by 64 total queued player rows.
 * No pair exclusion or skill search here: casual size compatibility only. */
export function selectWholeQueueUnits<T extends QueueUnit>(units:readonly T[],targetId:bigint):T[]|null{
  if(units.length>rules.maxActiveQueuedTickets||new Set(units.map(u=>u.id)).size!==units.length||
     units.some(u=>!Number.isInteger(u.size)||u.size<1||u.size>rules.maxSlots||
       u.minSlots<rules.minSlots||u.maxSlots>rules.maxSlots||u.minSlots>u.maxSlots||u.size>u.maxSlots)||
     units.reduce((s,u)=>s+u.size,0)>rules.maxActiveQueuedTickets)throw Error("Invalid queue units");
  const target=units.find(u=>u.id===targetId);
  if(!target)return null;
  for(let total=target.maxSlots;total>=Math.max(target.minSlots,target.size);total--){
    const others=units.filter(u=>u.id!==target.id&&u.mode===target.mode&&u.minSlots<=total&&total<=u.maxSlots).sort(fifo);
    let remaining=total-target.size;
    const reachable=Array.from({length:others.length+1},()=>Array<boolean>(rules.maxSlots+1).fill(false));
    reachable[others.length]![0]=true;
    for(let i=others.length-1;i>=0;i--)for(let n=0;n<=rules.maxSlots;n++){
      const size=others[i]!.size;
      reachable[i]![n]=reachable[i+1]![n]!||(n>=size&&reachable[i+1]![n-size]!);
    }
    if(!reachable[0]![remaining])continue;
    const group=[target];
    for(let i=0;i<others.length&&remaining>0;i++){
      const u=others[i]!;
      if(remaining>=u.size&&reachable[i+1]![remaining-u.size]){
        group.push(u);remaining-=u.size;
      }
    }
    return group.sort(fifo);
  }
  return null;
}
