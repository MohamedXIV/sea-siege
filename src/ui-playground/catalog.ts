import { RESOURCE_RECIPES, type ResourceCost } from "../../spacetimedb/src/sim/materials.ts";

export type ArtKind = "scout" | "gunboat" | "siege" | "platform" | "shipyard" | "workshop" | "cannon" | "salvage_rig" | "command_core";
export type CatalogEntry = Readonly<{
  id: string; name: string; category: string; kind: "ship" | "building";
  art: ArtKind; cost: ResourceCost; demo?: boolean;
}>;
export const catalog: readonly CatalogEntry[] = [
  { id: "platform", name: "Floating Platform", category: "Infrastructure", kind: "building", art: "platform", cost: RESOURCE_RECIPES.platform },
  { id: "salvage_rig", name: "Salvage Extractor", category: "Economy", kind: "building", art: "salvage_rig", cost: RESOURCE_RECIPES.salvage_rig },
  { id: "shipyard", name: "Shipyard", category: "Production", kind: "building", art: "shipyard", cost: RESOURCE_RECIPES.shipyard },
  { id: "cannon", name: "Defense Cannon", category: "Defense", kind: "building", art: "cannon", cost: RESOURCE_RECIPES.cannon },
  { id: "workshop", name: "Workshop", category: "Support", kind: "building", art: "workshop", cost: RESOURCE_RECIPES.workshop },
  { id: "scout", name: "Scout", category: "Light", kind: "ship", art: "scout", cost: RESOURCE_RECIPES.scout },
  { id: "gunboat", name: "Gunboat", category: "Combat", kind: "ship", art: "gunboat", cost: RESOURCE_RECIPES.gunboat },
  { id: "siege", name: "Siege Monitor", category: "Heavy", kind: "ship", art: "siege", cost: RESOURCE_RECIPES.siege },
];
export function makeCatalog(stress: boolean): readonly CatalogEntry[] {
  if (!stress) return catalog;
  const extra = (kind: CatalogEntry["kind"], count: number) => {
    const sources = catalog.filter(entry => entry.kind === kind);
    return Array.from({ length: count }, (_, i): CatalogEntry => {
      const source = sources[i % sources.length]!;
      return { ...source, id: "demo-" + kind + "-" + i, name: source.name + " / Concept " + (i + 1), demo: true };
    });
  };
  return [...catalog, ...extra("building", 40), ...extra("ship", 30)];
}
export function categories(entries: readonly CatalogEntry[], kind: CatalogEntry["kind"]): string[] {
  return ["All", ...new Set(entries.filter(e => e.kind === kind).map(e => e.category))];
}
export function filterCatalog(entries: readonly CatalogEntry[], kind: CatalogEntry["kind"], category: string, query: string) {
  const term = query.trim().toLowerCase();
  return entries.filter(e => e.kind === kind && (category === "All" || e.category === category) && e.name.toLowerCase().includes(term));
}
export type Command = Readonly<{ id: string; label: string; icon: "move" | "attack" | "harvest" | "cancel" | "build" | "details"; mode?: boolean }>;
export type Selection = "none" | "scout" | "shipyard" | "fleet";
const move: Command = { id: "move", label: "Move", icon: "move", mode: true };
const attack: Command = { id: "attack", label: "Attack", icon: "attack", mode: true };
const cancel: Command = { id: "cancel", label: "Cancel", icon: "cancel" };
export const capabilities: Readonly<Record<Selection, readonly Command[]>> = {
  none: [{ id: "build", label: "Build", icon: "build" }],
  scout: [move, attack, { id: "harvest", label: "Harvest", icon: "harvest", mode: true }, cancel],
  fleet: [move, attack, cancel],
  shipyard: [{ id: "production", label: "Production", icon: "build" }, { id: "details", label: "Details", icon: "details" }],
};
