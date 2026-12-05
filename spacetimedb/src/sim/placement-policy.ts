import { MATCH_CAPACITY } from "./capacity-policy.ts";

/** Descriptive placements, NOT rating eligibility. No slot-based skill tie-break. */
export const PLACEMENT_RULES = { version: "authoritative-placements-v1" } as const;
export type PlacementStanding = Readonly<{ slot: number; eliminated: boolean; coreHp: number; score5: bigint }>;
export type EliminationEvidence = Readonly<{ slot: number; batch: number; observedAtUs: bigint }>;
export type PlacementEntry = Readonly<{ slot: number; rank: number }>;
export type PlacementResult = { complete: boolean; reason: string; entries: PlacementEntry[] };

export function resolvePlacements(
  standings: readonly PlacementStanding[],
  evidence: readonly EliminationEvidence[],
  victoryReason: string,
  winnerSlot: number,
  startedAtUs: bigint,
  endedAtUs: bigint,
): PlacementResult {
  const incomplete = (reason: string): PlacementResult => ({ complete: false, reason, entries: [] });
  if (standings.length < MATCH_CAPACITY.minSlots || standings.length > MATCH_CAPACITY.engineMaxSlots ||
      startedAtUs < 0n || endedAtUs < startedAtUs) return incomplete("invalid-roster-or-time");
  const slots = new Map<number, PlacementStanding>();
  for (const s of standings) {
    if (!Number.isInteger(s.slot) || s.slot < 0 || s.slot >= MATCH_CAPACITY.engineMaxSlots ||
        slots.has(s.slot) || !Number.isSafeInteger(s.coreHp) || s.coreHp < 0 ||
        s.eliminated !== (s.coreHp === 0) || s.score5 < 0n) return incomplete("invalid-standing");
    slots.set(s.slot, s);
  }
  const events = new Map<number, EliminationEvidence>();
  const batchTime = new Map<number,bigint>();
  for (const event of evidence) {
    if (!slots.get(event.slot)?.eliminated || events.has(event.slot) ||
        !Number.isInteger(event.batch) || event.batch < 1 || event.batch > standings.length ||
        event.observedAtUs < startedAtUs || event.observedAtUs > endedAtUs)
      return incomplete("invalid-elimination-evidence");
    const oldTime = batchTime.get(event.batch);
    if (oldTime !== undefined && oldTime !== event.observedAtUs) return incomplete("inconsistent-batch-time");
    batchTime.set(event.batch,event.observedAtUs);
    events.set(event.slot,event);
  }
  if (standings.some(s=>s.eliminated && !events.has(s.slot))) return incomplete("missing-elimination-evidence");
  const orderedBatches=[...batchTime.entries()].sort((a,b)=>a[0]-b[0]);
  for(let i=0;i<orderedBatches.length;i++){
    if(orderedBatches[i]![0]!==i+1 || (i>0 && orderedBatches[i]![1]<orderedBatches[i-1]![1]))
      return incomplete("invalid-batch-order");
  }
  const living = standings.filter(s=>!s.eliminated);
  if (victoryReason === "domination") {
    if (living.length !== 1 || living[0]!.slot !== winnerSlot) return incomplete("inconsistent-domination");
  } else if (victoryReason === "mutual_destruction") {
    if (living.length !== 0 || winnerSlot !== -1) return incomplete("inconsistent-mutual-destruction");
  } else if (victoryReason === "time_limit") {
    const winner=living.find(s=>s.slot===winnerSlot);
    if (living.length < 2 || !winner || living.some(s=>s.score5>winner.score5))
      return incomplete("inconsistent-time-limit");
  } else return incomplete("unsupported-finish-reason");

  // Later elimination batch ranks higher; surviving factions always precede
  // eliminated factions. Survivor score ties share a rank. Within equal rank,
  // slot only determines deterministic display order, never skill placement.
  function compare(a: PlacementStanding,b: PlacementStanding): number {
    if(a.eliminated!==b.eliminated) return a.eliminated?1:-1;
    if(a.eliminated) return events.get(b.slot)!.batch-events.get(a.slot)!.batch;
    return a.score5>b.score5?-1:a.score5<b.score5?1:0;
  }
  const ordered=[...standings].sort((a,b)=>compare(a,b)||a.slot-b.slot);
  let rank=1;
  const entries=ordered.map((s,i)=>{
    if(i>0 && compare(ordered[i-1]!,s)!==0)rank=i+1;
    return {slot:s.slot,rank};
  });
  return {complete:true,reason:"",entries};
}
