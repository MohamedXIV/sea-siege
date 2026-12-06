import { ECONOMY_RULES, type ShipKind } from "../../../spacetimedb/src/sim/economy.ts";
import { CONSTRUCTION_RULES, type StructureKind } from "../../../spacetimedb/src/sim/construction.ts";
import { COMBAT_RULES } from "../../../spacetimedb/src/sim/combat.ts";
import { RESOURCE_RECIPES } from "../../../spacetimedb/src/sim/materials.ts";
import { SHIP_MOTION_RULES } from "../../../spacetimedb/src/sim/ship-motion.ts";
import { TURRET_RULES } from "../../../spacetimedb/src/sim/turret-aim.ts";
import { SHIP_REFIT_RULES } from "../../../spacetimedb/src/sim/ship-refits.ts";
import { WORKSHOP_RULES } from "../../../spacetimedb/src/sim/workshop.ts";
import { BUILDING_INFO } from "../buildings/building-info.ts";
import { weaponPresentation } from "../vfx/weapon-presentation.ts";

/** Read-only design inventory; server definitions are the sole gameplay authority.
 * Current procedural art measurements are source declarations, not accepted assets. */
export const CATALOG_SCHEMA_VERSION = 1;
const LEGACY_LOGICAL_TILE_PX = 40;
export const ART_REVIEW_STATES = ["legacy", "draft", "candidate", "rework", "blocked", "accepted", "superseded"] as const;
export type ArtReviewState = typeof ART_REVIEW_STATES[number];

const SHIP_INFO = {
  scout: { name: "Scout", role: "Light scouting and salvage", description: "Light armed vessel with the highest base mobile harvest rate.", bodyPx: { w: 24, h: 14 } },
  gunboat: { name: "Gunboat", role: "Fleet combat and salvage", description: "General combat vessel that can also gather materials.", bodyPx: { w: 32, h: 20 } },
  siege: { name: "Siege Monitor", role: "Heavy siege combat", description: "Long-range heavy vessel with splash damage and no harvesting.", bodyPx: { w: 42, h: 26 } },
} as const satisfies Record<ShipKind, { name: string; role: string; description: string; bodyPx: { w: number; h: number } }>;

type ArmedKind = ShipKind | "cannon";
function weaponStats(kind: ArmedKind) {
  const rule = COMBAT_RULES.weapons[kind];
  return {
    ...rule,
    turretTurnDegreesPerSecond: TURRET_RULES.turnDegreesPerSecond[kind],
    fireToleranceDegrees: TURRET_RULES.fireToleranceDegrees,
    nominalDps: rule.damage * 1000 / rule.cooldownMs,
  } as const;
}

export function shipCatalogEntry(kind: ShipKind) {
  const def = ECONOMY_RULES.ships[kind];
  const { bodyPx, ...metadata } = SHIP_INFO[kind];
  return {
    id: `ship:${kind}` as const, kind: "ship" as const, runtimeId: kind,
    metadata,
    stats: {
      ...def,
      recipe: { ...RESOURCE_RECIPES[kind] },
      speedCellsPerSecond: SHIP_MOTION_RULES.speedCellsPerSecond,
      hullTurnDegreesPerSecond: SHIP_MOTION_RULES.turnDegreesPerSecond,
      weapon: weaponStats(kind),
    },
    capabilities: { move: true, attack: true, harvest: def.harvestPerSecond > 0,
      producer: "structure:shipyard", refits: Object.keys(SHIP_REFIT_RULES) },
    geometry: { collisionRadiusCells: def.radius, footprintCells: null },
    art: {
      id: `visual:ship:${kind}`, status: "legacy" as const,
      source: "src/game/SeaScene.ts#drawVessel",
      declaredBodyPx: { ...bodyPx }, declaredCanvasPx: null,
      facing: "+X", pivot: "center", parts: ["hull", "turret", "barrel"],
      weaponPresentation: { ...weaponPresentation(kind) },
      nativeSourcePath: null, assetRevision: null,
    },
  } as const;
}
export function structureCatalogEntry(kind: StructureKind) {
  const def = CONSTRUCTION_RULES.definitions[kind];
  const recipe = kind === "command_core" ? null : { ...RESOURCE_RECIPES[kind] };
  return {
    id: `structure:${kind}` as const, kind: "structure" as const, runtimeId: kind,
    metadata: { ...BUILDING_INFO[kind] },
    stats: {
      ...def, recipe,
      armor: COMBAT_RULES.structureArmor[kind],
      weapon: kind === "cannon" ? weaponStats(kind) : null,
      economy: kind === "command_core" ? { incomePerSecond: ECONOMY_RULES.coreIncomePerSecond }
        : kind === "salvage_rig" ? { incomePerSecond: ECONOMY_RULES.rigIncomePerSecond,
          depositBonusPerSecond: ECONOMY_RULES.rigDepositBonusPerSecond,
          rangeCells: ECONOMY_RULES.rigRangeCells } : null,
      production: kind === "shipyard" ? { queueLimit: ECONOMY_RULES.shipyardQueueLimit,
        spawnSearchCells: ECONOMY_RULES.shipyardSpawnSearchCells } : null,
      workshop: kind === "workshop" ? WORKSHOP_RULES : null,
    },
    capabilities: {
      initialRoot: kind === "command_core",
      playerBuildable: kind !== "command_core",
      requiresConnectedPlatform: def.channel === "superstructure",
      produces: kind === "shipyard" ? Object.keys(ECONOMY_RULES.ships).map(id => `ship:${id}`) : [],
      repairsAndRefits: kind === "workshop",
      automaticDefense: kind === "cannon",
    },
    geometry: { footprintCells: { w: def.width, h: def.height }, channel: def.channel },
    art: {
      id: `visual:structure:${kind}`, status: "legacy" as const,
      source: "src/game/art/GeminiPixelArt.ts#geminiStructureTexture",
      // Current procedural texture declares 40px per cell; not a new source-density rule.
      declaredCanvasPx: { w: def.width * LEGACY_LOGICAL_TILE_PX, h: def.height * LEGACY_LOGICAL_TILE_PX },
      declaredBodyPx: null, pivot: "top-left",
      parts: kind === "cannon" ? ["base", "turret", "barrel"] : ["base"],
      weaponPresentation: kind === "cannon" ? { ...weaponPresentation(kind) } : null,
      nativeSourcePath: null, assetRevision: null,
    },
  } as const;
}
export type CatalogObject = ReturnType<typeof shipCatalogEntry> | ReturnType<typeof structureCatalogEntry>;
export function buildObjectCatalog(): readonly CatalogObject[] {
  return [
    ...(Object.keys(ECONOMY_RULES.ships) as ShipKind[]).map(shipCatalogEntry),
    ...(Object.keys(CONSTRUCTION_RULES.definitions) as StructureKind[]).map(structureCatalogEntry),
  ];
}
