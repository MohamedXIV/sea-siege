import {expect,it} from "vitest";
import {selectWholeQueueUnits,type QueueUnit} from "./sim/party-matchmaking-policy.ts";
const unit=(id:number,size:number,minSlots=4,maxSlots=4):QueueUnit=>({id:BigInt(id),size,minSlots,maxSlots,mode:"casual",createdAtUs:BigInt(id)});
it("exact weighted FIFO chooses oldest feasible subset rather than greedy splitting",()=>{
  const rows=[unit(1,1),unit(2,3),unit(3,2),unit(4,2)];
  expect(selectWholeQueueUnits(rows,3n)?.map(x=>x.id)).toEqual([3n,4n]);
  expect(selectWholeQueueUnits(rows,1n)?.map(x=>x.id)).toEqual([1n,2n]);
});
it("64 queued player rows stay bounded and impossible groups return null",()=>{
  const rows=Array.from({length:21},(_,i)=>unit(i+1,3,4,4));
  expect(selectWholeQueueUnits(rows,1n)).toBeNull();
  expect(()=>selectWholeQueueUnits([...rows,unit(22,2)],1n)).toThrow("Invalid queue units");
});
it("weighted selector agrees with exhaustive subset oracle on 120 seeded fixtures",()=>{
  let seed=8123;
  const random=(n:number)=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
  for(let run=0;run<120;run++){
    const rows=Array.from({length:8},(_,i)=>{
      const size=1+random(4),min=2+random(3),max=Math.max(size,min);
      return unit(i+1,size,min,max);
    });
    const target=rows[random(rows.length)]!;
    const possibilities:QueueUnit[][]=[];
    for(let mask=0;mask<(1<<rows.length);mask++){
      const g=rows.filter((_,i)=>mask&(1<<i)),total=g.reduce((n,u)=>n+u.size,0);
      if(g.includes(target)&&total>=2&&total<=4&&g.every(u=>u.minSlots<=total&&total<=u.maxSlots))possibilities.push(g);
    }
    possibilities.sort((a,b)=>{
      const delta=b.reduce((n,u)=>n+u.size,0)-a.reduce((n,u)=>n+u.size,0);
      if(delta)return delta;
      for(let i=0;i<Math.min(a.length,b.length);i++)if(a[i]!.id!==b[i]!.id)return a[i]!.id<b[i]!.id?-1:1;
      return a.length-b.length;
    });
    expect(selectWholeQueueUnits(rows,target.id)?.map(u=>u.id)??null).toEqual(possibilities[0]?.map(u=>u.id)??null);
  }
});
