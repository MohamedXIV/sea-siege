import { CONSTRUCTION_RULES } from "../../../spacetimedb/src/sim/construction";
import { buildingInfo } from "@/game/buildings/building-info";

export type CommandPane = "build" | "selection" | null;
export type BuildCategory = "all" | "expand" | "fleet" | "defense";
export const BUILD_CATEGORIES = [{id:"all",label:"All"},{id:"expand",label:"Economy"},{id:"fleet",label:"Fleet"},{id:"defense",label:"Defense"}] as const;
const BUILD_KINDS = [
  {kind:"platform",category:"expand"},{kind:"salvage_rig",category:"expand"},
  {kind:"shipyard",category:"fleet"},{kind:"workshop",category:"fleet"},{kind:"cannon",category:"defense"},
] as const;
export type BuildKind = typeof BUILD_KINDS[number]["kind"];
export function constructionCatalog(category:BuildCategory) {
  return BUILD_KINDS.filter(entry=>category==="all"||entry.category===category)
    .map(entry=>({...entry,label:buildingInfo(entry.kind).name,role:buildingInfo(entry.kind).role,cost:CONSTRUCTION_RULES.definitions[entry.kind].cost}));
}
/** Selecting updates the rail, never opens an obstructive sheet.
 * An explicitly opened inspector remains open only for the same selection. */
export function paneAfterSelection(current:CommandPane,previous:string|null,next:string|null):CommandPane {
  if(current==="selection"&&(!next||previous!==next))return null;
  return current;
}
export function placementCountLabel(count:number):string{
  return count+" valid "+(count===1?"structure":"structures");
}
