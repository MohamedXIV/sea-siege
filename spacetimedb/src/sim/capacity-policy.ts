/** Shared release contract; isolated test builds preserve engine capacity. */
export const MATCH_CAPACITY = {
  minSlots: 2,
  publicMaxSlots: 4,
  engineMaxSlots: 8,
} as const;

export function validMatchCapacity(slots: number, max: number = MATCH_CAPACITY.publicMaxSlots): boolean {
  return Number.isSafeInteger(slots) && slots >= MATCH_CAPACITY.minSlots &&
    slots <= max && slots <= MATCH_CAPACITY.engineMaxSlots;
}

export const publicSlotOptions = Array.from(
  { length: MATCH_CAPACITY.publicMaxSlots - MATCH_CAPACITY.minSlots + 1 },
  (_, i) => MATCH_CAPACITY.minSlots + i,
);
