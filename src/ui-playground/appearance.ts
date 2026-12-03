import type { CSSProperties } from "react";

export const MATERIAL_PRESETS = [
  { id: "mixed", label: "Mixed metals", description: "Gunmetal plates, brushed frames and raw steel accents." },
  { id: "gunmetal", label: "Gunmetal", description: "Dark, dense naval armor." },
  { id: "brushed", label: "Brushed steel", description: "Directional grain and machined highlights." },
  { id: "raw", label: "Raw steel", description: "Neutral worn steel, stronger edge contrast." },
] as const;
export type MaterialPreset = typeof MATERIAL_PRESETS[number]["id"];
export const TYPE_PRESETS = [
  { id: "mixed", label: "Chakra + IBM Plex" },
  { id: "chakra", label: "Chakra-focused" },
  { id: "system", label: "System comparison" },
] as const;
export type TypefacePreset = typeof TYPE_PRESETS[number]["id"];
export const ICON_TREATMENTS = [
  { id: "hybrid", label: "Hybrid", description: "Engraved at rest, muted industrial paint when active." },
  { id: "engraved", label: "Engraved", description: "Recessed, unpainted metal markings." },
  { id: "painted", label: "Painted", description: "Matte stencil pigment applied directly to the steel face." },
] as const;
export type IconTreatment = typeof ICON_TREATMENTS[number]["id"];
export const DEFAULT_APPEARANCE = { material: "mixed", typeface: "mixed", wear: 35, iconTreatment: "painted" } as const;
export function normalizeWear(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : DEFAULT_APPEARANCE.wear;
}
export function appearanceVariables(wear: number): CSSProperties {
  return { "--ss-wear": normalizeWear(wear) / 100 } as CSSProperties;
}
