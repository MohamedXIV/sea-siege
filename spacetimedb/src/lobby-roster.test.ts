import {expect,it} from "vitest";
import {ConnectionId} from "spacetimedb";
import {createModuleTestHarness,TestAuth} from "spacetimedb/server/test-utils";
import spacetimedb,* as mod from "./index";
const auth=(n:number)=>TestAuth.fromJwtPayload(JSON.stringify({iss:"https://lobby-roster.invalid",sub:"player-"+n}),new ConnectionId(BigInt(n)));

it("member-only lobby roster reflects full human lobby, bots, removal and start without identities",()=>{
  const test=createModuleTestHarness(spacetimedb,mod),host=auth(6701),guest=auth(6702),outsider=auth(6703);
  const roster=(who:typeof host)=>mod.myLobbyRoster(test.viewContext(who)).sort((a,b)=>a.slot-b.slot);
  test.withReducerTx(host,ctx=>mod.createMatch(ctx,{maxSlots:3}));
  const matchId=[...test.db.match.iter()][0]!.id;
  expect(roster(host)).toEqual([{seatKey:matchId+":0",matchId,slot:0,controller:"human",difficulty:"",isHost:true,isYou:true,canManageBots:true}]);
  expect(roster(outsider)).toEqual([]);
  test.withReducerTx(guest,ctx=>mod.joinMatch(ctx,{matchId}));
  test.withReducerTx(host,ctx=>mod.addBot(ctx,{matchId,difficulty:"easy"}));
  expect(roster(host)).toHaveLength(3);
  expect(roster(guest).map(s=>[s.slot,s.controller,s.isYou,s.canManageBots])).toEqual([[0,"human",false,false],[1,"human",true,false],[2,"bot",false,false]]);
  expect(roster(host)[2]).toMatchObject({difficulty:"easy",controller:"bot"});
  expect(roster(outsider)).toEqual([]);
  expect(()=>test.withReducerTx(guest,ctx=>mod.removeBot(ctx,{matchId,slot:2}))).toThrow("Only the host");
  test.withReducerTx(host,ctx=>mod.removeBot(ctx,{matchId,slot:2}));
  expect(roster(guest)).toHaveLength(2);
  test.withReducerTx(host,ctx=>mod.addBot(ctx,{matchId,difficulty:"hard"}));
  expect(roster(guest)[2]?.difficulty).toBe("hard");
  test.withReducerTx(host,ctx=>mod.startMatch(ctx,{matchId}));
  expect(roster(host)).toEqual([]);expect(roster(guest)).toEqual([]);
});
