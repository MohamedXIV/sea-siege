import {describe,it,expect} from "vitest";
import {constructionCatalog,paneAfterSelection} from "../src/components/hud/command-model";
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
  it("opens a new desktop selection without reopening a manually closed stable selection",()=>{
    expect(paneAfterSelection(null,null,"ship:3",false)).toBe("selection");
    expect(paneAfterSelection(null,"ship:3","ship:3",false)).toBeNull();
  });
  it("does not interrupt build or cover the compact field on a new selection",()=>{
    expect(paneAfterSelection("build",null,"ship:3",false)).toBe("build");
    expect(paneAfterSelection(null,null,"ship:3",true)).toBeNull();
  });
  it("closes unavailable selection while leaving construction access alone",()=>{
    expect(paneAfterSelection("selection","ship:3",null,false)).toBeNull();
    expect(paneAfterSelection("build","ship:3",null,true)).toBe("build");
  });
});
