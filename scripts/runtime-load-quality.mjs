/** Exploratory quality budget for the busy, early-game load profile.
 * Counts are aggregate invocations per active match, not per-match guarantees.
 * Only evaluate motion/combat throughput where the workload is continuously busy.
 * A stress experiment can complete correctly while failing this quality budget.
 */
export const LOAD_QUALITY_BUDGET=Object.freeze({
 minBusyMotionHz:8.5,minBusyCombatHz:8.5,minEconomyHz:.9,
 maxP95DelayMs:100,maxLateFraction:.01,
});
export function assessBusyLoad(histograms,matchCount,durationMs){
 if(!Number.isSafeInteger(matchCount)||matchCount<=0||!Number.isFinite(durationMs)||durationMs<=0)
   throw Error("Invalid load measurement window");
 const seconds=durationMs/1000;
 const issues=[],clocks={};
 const names=[["advance_match_simulation",LOAD_QUALITY_BUDGET.minBusyMotionHz],
  ["advance_combat",LOAD_QUALITY_BUDGET.minBusyCombatHz],
  ["advance_economy",LOAD_QUALITY_BUDGET.minEconomyHz]];
 for(const [name,minHz] of names){
   const row=histograms.find(h=>h.family==="spacetime_scheduled_function_delay_seconds"&&h.name===name);
   if(!row||!Number.isSafeInteger(row.count)||row.count<=0||
      !Number.isFinite(row.meanMs)||!Number.isFinite(row.p95UpperMs)||
      !Number.isSafeInteger(row.over100ms)||row.over100ms<0||row.over100ms>row.count){
     issues.push(name+": missing or unusable scheduler histogram");
     continue;
   }
   const hz=row.count/(matchCount*seconds),lateFraction=row.over100ms/row.count;
   clocks[name]={hz,lateFraction,p95UpperMs:row.p95UpperMs,count:row.count};
   if(hz<minHz)issues.push(name+": low observed busy cadence");
   if(row.p95UpperMs>LOAD_QUALITY_BUDGET.maxP95DelayMs)issues.push(name+": p95 delay budget exceeded");
   if(lateFraction>LOAD_QUALITY_BUDGET.maxLateFraction)issues.push(name+": >100ms delay fraction exceeded");
 }
 return {status:issues.length?"degraded":"within-budget",budget:LOAD_QUALITY_BUDGET,clocks,issues};
}
