import {describe,it,expect} from "vitest";
import {constructionCatalog,paneAfterSelection,placementCountLabel} from "../src/components/hud/command-model";
import {CONSTRUCTION_RULES} from "../spacetimedb/src/sim/construction";
describe("live command catalog",()=>{
  it("includes the real buildable structures once and excludes the command core",()=>{
    const all=constructionCatalog("all");
    expect(all.map(row=>row.kind).sort()).toEqual(["cannon","platform","salvage_rig","shipyard","workshop"]);
    for(const entry of all)expect(entry.cost).toBe(CONSTRUCTION_RULES.definitions[entry.kind].cost);
  });
  it("partitions the catalog into the three useful player categories",()=>{
    const all=["expand","fleet","defense"].flatMap(category=>constructionCatalog(category as "expand"|"fleet"|"defense"));
    expect(all.map(row=>row.kind).sort()).toEqual(constructionCatalog("all").map(row=>row.kind).sort());
  });
});
describe("contextual panel transitions",()=>{
  it("never auto-opens a sheet on selection",()=>{
    expect(paneAfterSelection(null,null,"ship:3")).toBeNull();
    expect(paneAfterSelection(null,"ship:3","ship:4")).toBeNull();
  });
  it("keeps an explicitly open inspector for the same selection only",()=>{
    expect(paneAfterSelection("selection","ship:3","ship:3")).toBe("selection");
    expect(paneAfterSelection("selection","ship:3","ship:4")).toBeNull();
    expect(paneAfterSelection("selection","ship:3",null)).toBeNull();
  });
  it("does not interrupt construction or reopen a closed inspector",()=>{
    expect(paneAfterSelection("build",null,"ship:3")).toBe("build");
    expect(paneAfterSelection(null,"ship:3","ship:3")).toBeNull();
    expect(paneAfterSelection("build","ship:3",null)).toBe("build");
  });
  it("uses singular and plural placement copy",()=>{
    expect(placementCountLabel(1)).toBe("1 valid structure");
    expect(placementCountLabel(2)).toBe("2 valid structures");
  });
});
