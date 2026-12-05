import {expect,it} from "vitest";
import {schema,table,t,Range} from "spacetimedb/server";
import {createModuleTestHarness,TestAuth} from "spacetimedb/server/test-utils";

// Minimal reproduction independent of Sea Siege's rating or match schemas.
const probe=table({name:"range_probe"},{id:t.u32().primaryKey(),label:t.string().index("btree"),score:t.u32().index("btree")});
const module=schema({probe});
const internal=TestAuth.internal();
function fixture(){
  const test=createModuleTestHarness(module,{default:module});
  test.withReducerTx(internal,ctx=>{
    for(const row of [{id:3,label:"ccc",score:30},{id:1,label:"aaa",score:10},{id:2,label:"bbb",score:20}])ctx.db.probe.insert(row);
  });
  return test;
}
it("minimal committed string point and range scans",()=>{
  const test=fixture();
  expect([...test.db.probe.label.filter("bbb")].map(r=>r.id)).toEqual([2]);
  const inclusive=new Range<string>({tag:"included",value:"aaa"},{tag:"included",value:"ccc"});
  const exclusive=new Range<string>({tag:"excluded",value:"aaa"},{tag:"excluded",value:"ccc"});
  const observed={inclusive:[...test.db.probe.label.filter(inclusive)].map(r=>r.id),exclusive:[...test.db.probe.label.filter(exclusive)].map(r=>r.id)};
  console.log("RANGE_REPRO_STRING",JSON.stringify(observed));
  expect(observed).toEqual({inclusive:[1,2,3],exclusive:[2]});
});
it("minimal committed numeric range control",()=>{
  const test=fixture();
  expect([...test.db.probe.score.filter(20)].map(r=>r.id)).toEqual([2]);
  const observed=[...test.db.probe.score.filter(new Range<number>({tag:"included",value:10},{tag:"excluded",value:30}))].map(r=>r.id);
  console.log("RANGE_REPRO_NUMBER",JSON.stringify(observed));
  expect(observed).toEqual([1,2]);
});
