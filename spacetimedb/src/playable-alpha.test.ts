import {expect,it} from "vitest";
import {ConnectionId,TimeDuration} from "spacetimedb";
import {createModuleTestHarness,TestAuth} from "spacetimedb/server/test-utils";
import {setImmediate as yieldToWorker} from "node:timers/promises";
import spacetimedb,* as mod from "./index";
import {MATCH_RULES} from "./sim/match-outcome.ts";
import {SHIP_MOTION_RULES} from "./sim/ship-motion.ts";
import {ECONOMY_RULES} from "./sim/economy.ts";
import {BOT_RULES} from "./sim/bot-policy.ts";
import {COMBAT_RULES} from "./sim/combat.ts";
import {CONSTRUCTION_RULES} from "./sim/construction.ts";

/** Player journey through real module reducers, not a socket/browser test.
 * Manual clock and scheduler delivery only; no injected resources, damage,
 * units, coordinates or victory. All player actions use public reducers. */
it("playable alpha: human vs normal AI, expansion, harvesting, fleet combat, result and rematch",async()=>{
  const test=createModuleTestHarness(spacetimedb,mod),internal=TestAuth.internal();
  const host=TestAuth.fromJwtPayload(JSON.stringify({iss:"https://alpha-playtest.invalid",sub:"captain"}),new ConnectionId(91001n));
  const outsider=TestAuth.fromJwtPayload(JSON.stringify({iss:"https://alpha-playtest.invalid",sub:"observer"}),new ConnectionId(91002n));
  test.clock.advance(TimeDuration.fromMillis(1000));
  test.withReducerTx(host,ctx=>mod.registerPlayerProfile(ctx,{handle:"alpha_captain"}));
  function launch(){
    const previous=new Set(mod.myMatches(test.viewContext(host)).map(m=>m.id));
    test.withReducerTx(host,ctx=>mod.createMatch(ctx,{maxSlots:2}));
    const id=mod.myMatches(test.viewContext(host)).find(m=>!previous.has(m.id))!.id;
    test.withReducerTx(host,ctx=>mod.addBot(ctx,{matchId:id,difficulty:"normal"}));
    test.withReducerTx(host,ctx=>mod.startMatch(ctx,{matchId:id}));
    expect(test.db.match.id.find(id)?.phase).toBe("active");
    expect([...test.db.matchMember.matchId.filter(id)]).toHaveLength(1);
    expect([...test.db.botController.matchId.filter(id)]).toHaveLength(1);
    return id;
  }
  const matchId=launch(),startUs=test.db.match.id.find(matchId)!.startedAtUs;
  const faction=[...test.db.factionState.matchId.filter(matchId)].find(f=>f.slot===0)!;
  const core=[...test.db.structure.matchId.filter(matchId)].find(s=>s.ownerSlot===0&&s.kind==="command_core")!;
  const scout=[...test.db.ship.matchId.filter(matchId)].find(s=>s.ownerSlot===0)!;
  const enemyCore=[...test.db.structure.matchId.filter(matchId)].find(s=>s.ownerSlot===1&&s.kind==="command_core")!;
  const balance=()=>test.db.factionState.id.find(faction.id)!;
  const active=()=>test.db.match.id.find(matchId)?.phase==="active";
  expect(mod.myGeminiWorldChunks(test.viewContext(host)).length).toBeGreaterThan(0);
  expect(mod.myGeminiShips(test.viewContext(host)).map(s=>s.ownerSlot).sort()).toEqual([0,1]);
  expect(mod.myGeminiStructures(test.viewContext(host)).some(s=>s.id===enemyCore.id)).toBe(true);
  expect(mod.myGeminiShips(test.viewContext(outsider))).toEqual([]);
  expect(mod.myGeminiWorldChunks(test.viewContext(outsider))).toEqual([]);
  const placement={matchId,kind:"platform",gridX:core.gridX+3,gridY:core.gridY+1};
  test.withReducerTx(host,ctx=>mod.placeStructure(ctx,placement));
  test.withReducerTx(host,ctx=>mod.placeStructure(ctx,{matchId,kind:"shipyard",gridX:core.gridX,gridY:core.gridY+3}));
  expect(balance().salvage).toBe(CONSTRUCTION_RULES.startingSalvage-CONSTRUCTION_RULES.definitions.platform.cost-CONSTRUCTION_RULES.definitions.shipyard.cost);
  const platform=[...test.db.structure.matchId.filter(matchId)].find(s=>s.ownerSlot===0&&s.gridX===placement.gridX&&s.gridY===placement.gridY&&s.kind==="platform")!;
  const yard=[...test.db.structure.matchId.filter(matchId)].find(s=>s.ownerSlot===0&&s.kind==="shipyard")!;
  expect(yard.complete).toBe(false);
  const nodes=mod.myGeminiSalvage(test.viewContext(host)).filter(n=>!n.contested).sort((a,b)=>
    Math.hypot(a.gridX+.5-scout.x,a.gridY+.5-scout.y)-Math.hypot(b.gridX+.5-scout.x,b.gridY+.5-scout.y));
  // Choose a navigable local deposit using the real order validation. Failed
  // candidate movement rolls back; any other reducer error fails the test.
  let deposit:typeof nodes[number]|undefined;
  for(const node of nodes.slice(0,2)){
    try{
      test.withReducerTx(host,ctx=>mod.issueShipOrder(ctx,{shipId:scout.id,targetX:node.gridX+.5,targetY:node.gridY+.5}));
      deposit=node;break;
    }catch(error){if(!String(error).includes("Destination unreachable"))throw error;}
  }
  if(!deposit)throw Error("No reachable nearby Iron deposit from the starting scout");
  const nodeId=deposit.id;
  let step=0,botTicks=0,combatTicks=0,harvested=false,produced=false,attacking=false,playerFired=false;
  let gunboatId:bigint|undefined;
  const stepUs=SHIP_MOTION_RULES.tickMicroseconds,stepMs=Number(stepUs/1000n);
  const maxSteps=MATCH_RULES.durationMs/stepMs;
  // Execute a complete match at simulation cadence, including the remaining
  // time after the opening. Observe combat before any transient rows disappear.
  while(active()&&step<maxSteps){
    step++;test.clock.advance(TimeDuration.fromMillis(stepMs));
    const elapsedUs=BigInt(step)*stepUs,now=startUs+elapsedUs;
    if(step===maxSteps){
      const deadline=[...test.db.matchDeadline.matchId.filter(matchId)][0]!;
      test.withReducerTx(internal,ctx=>{
        mod.finishMatchAtDeadline(ctx,{arg:deadline});
        if(ctx.db.matchDeadline.scheduledId.find(deadline.scheduledId))ctx.db.matchDeadline.scheduledId.delete(deadline.scheduledId);
      });
      break;
    }
    for(const timer of [...test.db.constructionSchedule.iter()]){
      const st=test.db.structure.id.find(timer.structureId);
      if(!st||st.matchId!==matchId||st.complete||st.completeAtUs>now)continue;
      test.withReducerTx(internal,ctx=>{
        mod.completeConstruction(ctx,{arg:timer});
        if(ctx.db.constructionSchedule.scheduledId.find(timer.scheduledId))ctx.db.constructionSchedule.scheduledId.delete(timer.scheduledId);
      });
    }
    if(!produced&&test.db.structure.id.find(yard.id)?.complete){
      test.withReducerTx(host,ctx=>mod.enqueueShip(ctx,{shipyardId:yard.id,kind:"gunboat"}));
      produced=true; // queued; separately observe actual produced hull below.
    }
    if(elapsedUs%ECONOMY_RULES.tickMicroseconds===0n){
      const timer=[...test.db.economySchedule.matchId.filter(matchId)][0];
      if(timer)test.withReducerTx(internal,ctx=>mod.advanceEconomy(ctx,{arg:timer}));
      if(test.db.harvestOrder.shipId.find(scout.id)&&test.db.salvageNode.id.find(nodeId)!.remaining<deposit.capacity)
        harvested=true;
      if(gunboatId===undefined)gunboatId=[...test.db.ship.matchId.filter(matchId)].find(s=>s.ownerSlot===0&&s.kind==="gunboat")?.id;
    }
    if(elapsedUs%BOT_RULES.strategicTickUs===0n){
      const timer=[...test.db.botSchedule.matchId.filter(matchId)][0];
      if(timer&&(timer.scheduledAt.tag==="Interval"||timer.scheduledAt.value.microsSinceUnixEpoch<=now)){
        test.withReducerTx(internal,ctx=>mod.advanceBots(ctx,{arg:timer}));botTicks++;
      }
    }
    const motion=[...test.db.motionSchedule.matchId.filter(matchId)][0];
    if(motion)test.withReducerTx(internal,ctx=>mod.advanceMatchSimulation(ctx,{arg:motion}));
    const vessel=test.db.ship.id.find(scout.id);
    if(!harvested&&vessel&&!test.db.harvestOrder.shipId.find(scout.id)&&!test.db.shipRoute.shipId.find(scout.id)&&
      Math.hypot(vessel.x-deposit.gridX-.5,vessel.y-deposit.gridY-.5)<=ECONOMY_RULES.harvestRangeCells){
      test.withReducerTx(host,ctx=>mod.orderHarvest(ctx,{shipId:scout.id,nodeId}));
    }
    if(gunboatId!==undefined&&!attacking&&test.db.ship.id.find(gunboatId)&&test.db.structure.id.find(enemyCore.id)){
      test.withReducerTx(host,ctx=>mod.issueAttackOrder(ctx,{shipId:gunboatId!,targetType:"structure",targetId:enemyCore.id}));
      expect(test.db.attackOrder.shipId.find(gunboatId)?.targetId).toBe(enemyCore.id);
      attacking=true;
    }
    if(elapsedUs%COMBAT_RULES.tickMicroseconds===0n){
      const timer=[...test.db.combatSchedule.matchId.filter(matchId)][0];
      if(timer){
        test.withReducerTx(internal,ctx=>mod.advanceCombat(ctx,{arg:timer}));combatTicks++;
        if(gunboatId!==undefined&&(test.db.ship.id.find(gunboatId)?.lastFiredAtUs??-1n)>=startUs)playerFired=true;
      }
    }
    if(step%100===0)await yieldToWorker();
  }
  const ended=test.db.match.id.find(matchId)!;
  expect(ended.phase).toBe("finished");
  expect(botTicks).toBeGreaterThan(0);
  expect(harvested,"starting scout collected Iron through an actual move and harvest order").toBe(true);
  expect(produced).toBe(true);expect(gunboatId).toBeDefined();
  expect(attacking).toBe(true);expect(combatTicks).toBeGreaterThan(0);
  expect(playerFired,"produced gunboat fired through the real combat scheduler").toBe(true);
  const final=mod.myCompletedStandings(test.viewContext(host));
  expect(final.filter(r=>r.matchId===matchId)).toHaveLength(2);
  expect(mod.myCompletedStandings(test.viewContext(outsider))).toEqual([]);
  expect(test.db.matchPlacement.matchId.find(matchId)?.complete).toBe(true);
  expect(test.db.competitiveAssessment.matchId.find(matchId)?.eligible).toBe(false);
  const result=mod.myRecentMatchResults(test.viewContext(host));
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({matchId,matchKind:"solo_bot",humanCount:1,botCount:1,competitiveEligible:false});
  expect(result[0]!.ironGathered).toBeGreaterThan(0n);
  expect(test.db.ratingEvent.count()).toBe(0n);
  expect([...test.db.motionSchedule.matchId.filter(matchId)]).toHaveLength(0);
  expect([...test.db.combatSchedule.matchId.filter(matchId)]).toHaveLength(0);
  expect([...test.db.botSchedule.matchId.filter(matchId)]).toHaveLength(0);
  expect([...test.db.economySchedule.matchId.filter(matchId)]).toHaveLength(0);
  expect(test.db.structure.id.find(platform.id)?.complete??true).toBe(true);
  expect(mod.myGeminiShips(test.viewContext(host))).toEqual([]);
  const second=launch();
  expect(second).not.toBe(matchId);
  expect(test.db.match.id.find(matchId)).toEqual(ended);
  expect(mod.myCompletedStandings(test.viewContext(host))).toEqual(final);
  expect(mod.myRecentMatchResults(test.viewContext(host))).toEqual(result);
  const secondFaction=[...test.db.factionState.matchId.filter(second)].find(f=>f.slot===0)!;
  expect(secondFaction.salvage).toBe(CONSTRUCTION_RULES.startingSalvage);
  expect(secondFaction.totalSalvageGathered).toBe(0n);
  expect(mod.myGeminiShips(test.viewContext(host)).every(s=>s.matchId===second)).toBe(true);
  console.log("PLAYABLE_ALPHA_JOURNEY:",JSON.stringify({matchId:String(matchId),rematchId:String(second),elapsedMs:step*stepMs,botTicks,combatTicks,harvested,playerFired,gunboatId:String(gunboatId),reason:ended.victoryReason,winnerSlot:ended.winnerSlot,ironGathered:String(result[0]!.ironGathered)}));
},120000);
