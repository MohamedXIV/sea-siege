/** Exact cumulative histogram deltas for the locked Standalone runtime.
 * Upper bounds, not interpolated latency estimates. Missing/reset series fail.
 */
const FAMILIES=[
 {name:"spacetime_scheduled_function_delay_seconds",label:"function"},
 {name:"spacetime_reducer_wait_time_sec",label:"reducer"},
 {name:"spacetime_reducer_plus_query_duration_sec",label:"reducer"},
];
function parse(text){
 const series=new Map();
 for(const line of text.split(/\r?\n/)){
   if(!line||line.startsWith("#"))continue;
   const m=line.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{(.*)\})?\s+(\S+)(?:\s+\d+)?$/);
   if(!m)continue;
   const family=FAMILIES.find(f=>["_bucket","_count","_sum"].some(s=>m[1]===f.name+s));
   if(!family)continue;
   const labels=Object.fromEntries([...String(m[2]??"").matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)="((?:\\.|[^"\\])*)"/g)].map(a=>[a[1],a[2]]));
   const value=Number(m[3]);
   if(!Number.isFinite(value)||value<0)throw Error("Invalid histogram value "+line);
   const suffix=m[1].slice(family.name.length);
   const le=labels.le;delete labels.le;
   const key=JSON.stringify([m[1],Object.entries(labels).sort(),le??null]);
   if(series.has(key))throw Error("Duplicate histogram sample "+line);
   series.set(key,{family:family.name,name:labels[family.label]??"unknown",suffix,le,value});
 }
 return series;
}
export function summarizeRuntimeHistograms(before,after){
 const a=parse(before),b=parse(after),groups=new Map();
 for(const key of a.keys())if(!b.has(key))throw Error("Histogram series disappeared");
 for(const [key,row] of b){
   const delta=row.value-(a.get(key)?.value??0);
   if(delta< -1e-8)throw Error("Histogram reset: "+row.family+"/"+row.name);
   const id=JSON.stringify([row.family,row.name]);
   const group=groups.get(id)??{family:row.family,name:row.name,count:0,sum:0,buckets:new Map()};
   if(row.suffix==="_count")group.count+=delta;
   else if(row.suffix==="_sum")group.sum+=delta;
   else {
     const bound=row.le==="+Inf"?Infinity:Number(row.le);
     if(Number.isNaN(bound))throw Error("Invalid bucket boundary");
     group.buckets.set(bound,(group.buckets.get(bound)??0)+delta);
   }
   groups.set(id,group);
 }
 const results=[];
 for(const g of groups.values()){
   if(!g.count)continue;
   const buckets=[...g.buckets].sort((x,y)=>x[0]-y[0]);
   if(g.buckets.get(Infinity)!==g.count||buckets.some((r,i)=>i>0&&r[1]<buckets[i-1][1]))throw Error("Inconsistent histogram "+g.family+"/"+g.name);
   const quantile=q=>{const hit=buckets.find(r=>r[1]>=Math.ceil(g.count*q));return hit&&Number.isFinite(hit[0])?hit[0]*1000:null};
   results.push({family:g.family,name:g.name,count:g.count,meanMs:g.sum*1000/g.count,p95UpperMs:quantile(.95),p99UpperMs:quantile(.99),over100ms:g.buckets.has(.1)?g.count-g.buckets.get(.1):null});
 }
 return results.sort((a,b)=>a.family.localeCompare(b.family)||a.name.localeCompare(b.name));
}
