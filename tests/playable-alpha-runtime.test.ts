import {expect,it} from "vitest";
import {writeFileSync} from "node:fs";
import {SpacetimeClient} from "../src/network/spacetime-client";
import {MATCH_RULES} from "../spacetimedb/src/sim/match-outcome";
import {ECONOMY_RULES} from "../spacetimedb/src/sim/economy";
import {CONSTRUCTION_RULES} from "../spacetimedb/src/sim/construction";

// Explicit disposable Standalone run only. Never connect to the user's dev,
// production or cloud database. No fixture-module modifications or fake time.
const report=process.env.SEA_SIEGE_RUNTIME_REPORT_DIR;
const enabled=process.env.SEA_SIEGE_PLAYABLE_RUNTIME==="1"&&!!report;
const host="http://127.0.0.1:33017",database="sea-siege-playable-alpha-ci";
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));

it.skipIf(!enabled)("real SDK: Quick Play, build, harvest, Gunboat combat, result and rematch",async()=>{
  const health=await fetch(host+"/v1/health",{signal:AbortSignal.timeout(5000)});
  expect(health.ok).toBe(true);
  expect(await health.json()).toMatchObject({version:"2.14.0",schedulable:true});
  const player=new SpacetimeClient(host,database,"sea-siege-alpha-player-test");
  const outsider=new SpacetimeClient(host,database,"sea-siege-alpha-outsider-test");
  const state=()=>player.getState();
  const ready=(client:SpacetimeClient)=>client.getState().status==="connected"&&client.getState().subscriptionStatus==="applied";
  const start=performance.now(), milestones:Record<string,number>={};
  const mark=(name:string)=>{milestones[name]=Math.round(performance.now()-start);console.log("ALPHA_RUNTIME_STAGE:",name,milestones[name]);};
  let stage="connect";
  async function until(predicate:()=>boolean,label:string,ms=20000){
    stage=label;const begun=performance.now();
    while(!predicate()){
      if(player.getState().status==="error"||player.getState().subscriptionStatus==="error")throw Error(label+": "+state().error);
      if(performance.now()-begun>ms)throw Error("Timeout: "+label);
      await sleep(100);
    }
    mark(label);
  }
  try{
    player.clearStoredToken();outsider.clearStoredToken();
    player.connect();outsider.connect();
    await until(()=>ready(player)&&ready(outsider),"connected");
    expect(state().identity).not.toBe(outsider.getState().identity);
    expect(state().myMatches).toEqual([]);
    const matchId=await player.quickPlay();
    await until(()=>state().activeMatch?.id===matchId&&state().activeMatch.phase==="active"&&
      state().worldChunks.length>0&&state().battleShips.length>=2&&state().battleStructures.length>=14,"battlefield");
    const first=state();
    const core=first.battleStructures.find(s=>s.ownerSlot===0&&s.kind==="command_core")!;
    const enemy=first.battleStructures.find(s=>s.ownerSlot===1&&s.kind==="command_core")!;
    const scout=first.myShips.find(s=>s.kind==="scout")!;
    expect(core&&enemy&&scout).toBeTruthy();
    expect(first.myMembership?.slot).toBe(0);
    expect(first.battleShips.map(s=>s.ownerSlot).sort()).toEqual([0,1]);
    expect(outsider.getState().myMatches).toEqual([]);
    expect(outsider.getState().battleShips).toEqual([]);
    expect(outsider.getState().worldChunks).toEqual([]);
    stage="build";
    await player.placeStructure("platform",core.gridX+3,core.gridY+1);
    await player.placeStructure("shipyard",core.gridX,core.gridY+3);
    const nodes=[...first.salvageNodes].filter(n=>!n.contested).sort((a,b)=>
      Math.hypot(a.gridX+.5-scout.x,a.gridY+.5-scout.y)-Math.hypot(b.gridX+.5-scout.x,b.gridY+.5-scout.y));
    let deposit:typeof nodes[number]|undefined;
    stage="move to Iron";
    for(const n of nodes.slice(0,2)){
      try{await player.issueShipOrder(scout.id,n.gridX+.5,n.gridY+.5);deposit=n;break;}
      catch(err){if(!String(err).includes("Destination unreachable"))throw err;}
    }
    if(!deposit)throw Error("No reachable local Iron deposit");
    const node=deposit;
    await until(()=>state().battleStructures.some(s=>s.ownerSlot===0&&s.kind==="shipyard"&&s.complete&&s.connected),"shipyard complete");
    const yard=state().battleStructures.find(s=>s.ownerSlot===0&&s.kind==="shipyard")!;
    expect(state().battleStructures.some(s=>s.ownerSlot===0&&s.gridX===core.gridX+3&&s.gridY===core.gridY+1&&s.complete)).toBe(true);
    await player.enqueueShip(yard.id,"gunboat");
    await until(()=>state().myShips.some(s=>s.id===scout.id&&Math.hypot(s.x-node.gridX-.5,s.y-node.gridY-.5)<.3),"scout arrived",30000);
    const gatheredBefore=state().myFaction?.totalSalvageGathered??0n;
    await player.orderHarvest(scout.id,node.id);
    await until(()=>state().salvageNodes.some(n=>n.id===node.id&&n.remaining<node.remaining)&&
      (state().myFaction?.totalSalvageGathered??0n)>gatheredBefore,"Iron harvested");
    await until(()=>state().myShips.some(s=>s.kind==="gunboat"),"Gunboat produced");
    const gunboat=state().myShips.find(s=>s.kind==="gunboat")!;
    await player.issueAttackOrder(gunboat.id,"structure",enemy.id);
    await until(()=>state().myShips.some(s=>s.id===gunboat.id&&s.lastFiredAtUs>=first.activeMatch!.startedAtUs),"Gunboat fired",120000);
    await until(()=>state().activeMatch?.phase==="finished"&&state().finalStandings.length===2,"match result",MATCH_RULES.durationMs+60000);
    const final=state(),saved=final.finalStandings.map(r=>({slot:r.slot,score5:r.score5,coreHp:r.coreHp}));
    expect(final.activeMatch?.id).toBe(matchId);
    expect(final.battleShips).toEqual([]);
    expect(outsider.getState().finalStandings).toEqual([]);
    const rematchId=await player.quickPlay();
    expect(rematchId).not.toBe(matchId);
    await until(()=>state().activeMatch?.id===rematchId&&state().activeMatch.phase==="active"&&
      state().myShips.some(s=>s.matchId===rematchId),"rematch active");
    // Economy may already have delivered passive income on a delayed connection.
    expect(state().myFaction!.salvage).toBeGreaterThanOrEqual(CONSTRUCTION_RULES.startingSalvage);
    expect(state().battleShips.every(s=>s.matchId===rematchId)).toBe(true);
    player.selectMatch(matchId);
    await until(()=>state().activeMatch?.id===matchId&&state().finalStandings.length===2,"previous result retained");
    expect(state().finalStandings.map(r=>({slot:r.slot,score5:r.score5,coreHp:r.coreHp}))).toEqual(saved);
    const evidence={matchId:String(matchId),rematchId:String(rematchId),winnerSlot:final.activeMatch!.winnerSlot,reason:final.activeMatch!.victoryReason,milestones};
    writeFileSync(report+"/playable-journey.json",JSON.stringify(evidence,null,2));
    console.log("REAL_PLAYABLE_ALPHA_JOURNEY:",JSON.stringify(evidence));
  }catch(error){
    writeFileSync(report+"/playable-failure.json",JSON.stringify({stage,milestones,error:String(error)},null,2));
    throw error;
  }finally{
    player.disconnect();outsider.disconnect();
    player.clearStoredToken();outsider.clearStoredToken();
  }
},MATCH_RULES.durationMs+240000);
