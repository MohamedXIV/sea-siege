import { describe,expect,it } from "vitest";
import { filterMatches,pageMatches,phaseLabel,resumeLabel,MATCH_PAGE_SIZE } from "../src/components/deployment/deployment-model";
describe("deployment match browser",()=>{
  const matches=[{id:2n,phase:"finished"},{id:15n,phase:"lobby"},{id:9007199254740999n,phase:"lobby"},{id:3n,phase:"active"}];
  it("defaults to open lobby data without sorting bigint IDs through Number",()=>{
    expect(filterMatches(matches,"lobby","").map(m=>m.id)).toEqual([9007199254740999n,15n]);
    expect(matches[0].id).toBe(2n);
  });
  it("keeps history and in-progress matches separately reachable",()=>{
    expect(filterMatches(matches,"finished","")).toEqual([matches[0]]);
    expect(filterMatches(matches,"active","")).toEqual([matches[3]]);
    expect(filterMatches(matches,"lobby","#15")).toEqual([matches[1]]);
  });
  it("clamps stale pages after the subscription shrinks",()=>{
    const rows=Array.from({length:MATCH_PAGE_SIZE+1},(_,i)=>i);
    expect(pageMatches(rows,1).rows).toEqual([MATCH_PAGE_SIZE]);
    expect(pageMatches(rows.slice(0,1),7)).toEqual({rows:[0],page:0,pages:1});
    expect(pageMatches([],5)).toEqual({rows:[],page:0,pages:1});
  });
  it("uses explicit current match actions",()=>{
    expect(resumeLabel("lobby",false)).toBe("Return to lobby");
    expect(resumeLabel("active",false)).toBe("Resume battle");
    expect(resumeLabel("active",true)).toBe("View elimination");
    expect(resumeLabel("finished",true)).toBe("View results");
    expect(phaseLabel("active")).toBe("In progress");
  });
});
