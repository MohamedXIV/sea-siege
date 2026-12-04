import { ScheduleAt } from "spacetimedb";
import spacetimedb, { botSchedule } from "./schema.ts";
import { BOT_RULES, decideBot, type BotDifficulty, type BotObservation,
  type LegalRefitCandidate } from "./sim/bot-policy.ts";
import { detectOpenBattlefieldEnemies } from "./sim/bot-perception.ts";
import { matchStillActive, deadlineMicroseconds } from "./sim/match-outcome.ts";
import { nextBotWakeUs } from "./sim/bot-wake.ts";
import { wakeCannonCombat } from "./combat-wake.ts";
import { decodeTerrainChunks } from "./sim/navigation.ts";
import { isNavigationCellBlocked } from "./sim/collision.ts";
import { prepareStructurePlacement, CONSTRUCTION_RULES, type StructureKind } from "./sim/construction.ts";
import { constructionGoal, createPlacementStrategy } from "./sim/bot-strategy.ts";
import { planMountedFootprint } from "./sim/bot-construction-plan.ts";
import { planTerritorialPressure, TERRITORY_RULES } from "./sim/bot-territory.ts";
import { planCombinedArms } from "./sim/bot-fleet.ts";
import { planBaseDefense } from "./sim/bot-defense.ts";
import { createCannonThreatField, type CellPenalty } from "./sim/bot-threat-navigation.ts";
import { ECONOMY_RULES, type ShipKind } from "./sim/economy.ts";
import { COMBAT_RULES, terrainLineOfSight, weaponDefinition } from "./sim/combat.ts";
import { angularDifference, desiredBearing } from "./sim/turret-aim.ts";
import { SHIP_MOTION_RULES } from "./sim/ship-motion.ts";

import { dispatchHarvest, dispatchProduction } from "./sim/command-dispatch.ts";
import { dispatchMaterialHarvest } from "./sim/material-harvest-command.ts";
import { ADVANCED_RESOURCE_KINDS, canAffordResources, type AdvancedResourceKind,
  type ResourceWallet } from "./sim/materials.ts";
import { purchaseShipRefit, alreadyInstalled, NO_SHIP_REFITS,
  SHIP_REFIT_RULES, refitMaximumShipHp, type ShipRefitState } from "./sim/ship-refits.ts";
import { validateRefitStation } from "./sim/ship-refit-station.ts";
import { chooseServiceBerth, recoveryQuote, BOT_RECOVERY_RULES } from "./sim/bot-service.ts";
import { dispatchWorkshopRepair } from "./sim/workshop-command-dispatch.ts";
import { withinWorkshopRange } from "./sim/workshop.ts";
import { dispatchMovement, dispatchConstruction } from "./sim/world-command-dispatch.ts";
import { dispatchAim, dispatchFire, type WeaponSource } from "./sim/combat-command-dispatch.ts";
import { dispatchAttackOrder, isBotAttackStalled, type AttackableTarget } from "./sim/attack-order.ts";

/**
 * One server-owned strategic scheduler per active match.
 *
 * No fake Identity: the actor is a controller+faction row, not ctx.sender.
 * Every proposed action is checked again against CURRENT authoritative tables
 * using the same pure physical/balance validators as human commands.
 * A rejected intent is a no-op; DB errors are NOT swallowed, so an unexpected
 * mutation failure rolls the whole transaction back rather than partially
 * applying a dangerous command.
 *
 * Source is not a claim of SDK/runtime verification.
 */
export const advanceBots = spacetimedb.reducer(
  { onSchedule: botSchedule },
  { arg: botSchedule.rowType },
  (ctx, { arg }) => {
    if (!ctx.senderAuth.isInternal) throw new Error("Bot scheduler is internal-only");
    const timer = ctx.db.botSchedule.scheduledId.find(arg.scheduledId);
    if (!timer) return;
    const match = ctx.db.match.id.find(timer.matchId);
    const nowUs = ctx.timestamp.microsSinceUnixEpoch;
    if (!match || !matchStillActive(match.phase, match.startedAtUs, nowUs)) {
      ctx.db.botSchedule.scheduledId.delete(timer.scheduledId);
      return;
    }
    const bots = Array.from(ctx.db.botController.matchId.filter(match.id))
      .sort((a, b) => a.slot - b.slot || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (!bots.length) {
      ctx.db.botSchedule.scheduledId.delete(timer.scheduledId);
      return;
    }

    // A one-shot is visible while its reducer runs. Never mutate its ID
    // into a future job: the runtime removes the consumed ID after execution.
    // Keep existing hard-match intervals, including mixed rosters, until
    // no living Hard remains. A replaced interval is explicitly removed.
    if(timer.scheduledAt.tag==="Time"&&
      nowUs<timer.scheduledAt.value.microsSinceUnixEpoch)return;
    const reschedule=()=>{
      const living=new Set(Array.from(ctx.db.factionState.matchId.filter(match.id))
        .filter(row=>row.controller==="bot"&&!row.eliminated).map(row=>row.slot));
      const remaining=Array.from(ctx.db.botController.matchId.filter(match.id))
        .filter(bot=>living.has(bot.slot));
      if(timer.scheduledAt.tag==="Interval"&&remaining.some(bot=>bot.difficulty==="hard"))
        return;
      const wake=nextBotWakeUs(match.startedAtUs,nowUs,deadlineMicroseconds(match.startedAtUs),
        remaining.map(bot=>bot.nextDecisionUs));
      // Explicit delete also makes the isolated manual harness unambiguous.
      // The fresh auto-increment ID cannot be removed by old one-shot cleanup.
      ctx.db.botSchedule.scheduledId.delete(timer.scheduledId);
      if(wake!==null)ctx.db.botSchedule.insert({scheduledId:0n,matchId:match.id,
        scheduledAt:ScheduleAt.time(wake)});
    };
    if(!bots.some(bot=>bot.nextDecisionUs<=nowUs)){reschedule();return;}
    const world = ctx.db.worldConfig.matchId.find(match.id);
    if (!world) throw new Error("Missing authoritative world for bots");
    const terrain = decodeTerrainChunks(
      world.mapCells, Array.from(ctx.db.worldChunk.matchId.filter(match.id)),
    );

    const startMotion = () => {
      if (Array.from(ctx.db.motionSchedule.matchId.filter(match.id)).length) return;
      ctx.db.motionSchedule.insert({
        scheduledId: 0n, matchId: match.id,
        scheduledAt: ScheduleAt.interval(SHIP_MOTION_RULES.tickMicroseconds),
        lastTickAt: ctx.timestamp,
      });
    };
    const startCombat = () => {
      if (Array.from(ctx.db.combatSchedule.matchId.filter(match.id)).length) return;
      ctx.db.combatSchedule.insert({
        scheduledId: 0n, matchId: match.id,
        scheduledAt: ScheduleAt.interval(COMBAT_RULES.tickMicroseconds),
        lastTickAt: ctx.timestamp,
      });
    };
    const currentShapes = () => Array.from(ctx.db.structure.matchId.filter(match.id));
    const currentHulls = () => Array.from(ctx.db.ship.matchId.filter(match.id))
      .map(v => ({ x: v.x, y: v.y, radius: v.radiusCells }));
    const pathEnvironment = () => ({
      mapCells: world.mapCells, terrain,
      vessels: Array.from(ctx.db.ship.matchId.filter(match.id))
        .map(v => ({ id: v.id, x: v.x, y: v.y, radius: v.radiusCells })),
      footprints: currentShapes().filter(row => row.channel === "surface")
        .map(row => ({ x: row.gridX, y: row.gridY, width: row.width, height: row.height })),
    });
    // Deposit coordinates are immutable during a strategic reducer.
    const buildDeposits = [
      ...Array.from(ctx.db.salvageNode.matchId.filter(match.id))
        .map(row => ({ x: row.gridX, y: row.gridY })),
      ...Array.from(ctx.db.materialNode.matchId.filter(match.id))
        .map(row => ({ x: row.gridX, y: row.gridY })),
    ];

    let builtStructure=false;
    // Observe public battlefield locations and bot-owned data only.
    // Opponent wallets, queues, identities and upgrades never enter policy.
    for (const bot of bots) {
      if (bot.nextDecisionUs > nowUs) continue;
      const faction = Array.from(ctx.db.factionState.matchId.filter(match.id))
        .find(row => row.slot === bot.slot && row.factionKey === bot.factionKey &&
          row.controller === "bot" && !row.eliminated);
      if (!faction) {
        ctx.db.botController.id.delete(bot.id);
        continue;
      }
      const difficulty = bot.difficulty as BotDifficulty;
      const difficultyRule = BOT_RULES.difficulties[difficulty];
      if (!difficultyRule) throw new Error("Persisted invalid bot difficulty");
      const allShips = Array.from(ctx.db.ship.matchId.filter(match.id));
      const allStructures = currentShapes();
      const ownShips = allShips
        .filter(row => row.ownerSlot === bot.slot && row.hp > 0)
        .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      const ownStructures = allStructures
        .filter(row => row.ownerSlot === bot.slot && row.hp > 0)
        .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      // The battlefield is OPEN by design: player and Bot know the same
      // live positions of enemies and public resource deposits. No private
      // wallets, orders or hidden opponent state enter the policy.
      const enemyContacts = [
        ...allShips.map(row => ({
          id: row.id, faction: row.ownerSlot, entityType: "ship" as const, kind:row.kind,
          position: { x: row.x, y: row.y }, alive: row.hp > 0,
        })),
        ...allStructures.map(row => ({
          id: row.id, faction: row.ownerSlot, entityType: "structure" as const, kind:row.kind,
          position: {
            x: row.gridX + row.width / 2, y: row.gridY + row.height / 2,
          }, alive: row.hp > 0 && row.complete,
        })),
      ];
      const visibleEnemies = detectOpenBattlefieldEnemies(
        bot.slot, nowUs, enemyContacts,
      );
      const knownDeposits = Array.from(ctx.db.salvageNode.matchId.filter(match.id))
        .filter(node => node.remaining > 0)
        .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
        .map(node => ({
          id: node.id, position: { x: node.gridX + 0.5, y: node.gridY + 0.5 },
          remaining: node.remaining,
        }));
      const knownMaterials = Array.from(ctx.db.materialNode.matchId.filter(match.id))
        .filter(node => node.remaining > 0 &&
          ADVANCED_RESOURCE_KINDS.includes(node.kind as AdvancedResourceKind))
        .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
        .map(node => ({
          id: node.id, kind: node.kind as AdvancedResourceKind,
          position: { x: node.gridX + 0.5, y: node.gridY + 0.5 },
          remaining: node.remaining,
        }));
      const balances = Array.from(ctx.db.materialBalance.matchId.filter(match.id))
        .filter(row => row.ownerSlot === bot.slot);
      const currentWallet: ResourceWallet = {
        iron: faction.salvage,
        oil: balances.find(row => row.kind === "oil")?.amount ?? 0,
        alloy: balances.find(row => row.kind === "alloy")?.amount ?? 0,
        isotope: balances.find(row => row.kind === "isotope")?.amount ?? 0,
      };
      const legalRefits: LegalRefitCandidate[] = [];
      let refitApproach: BotObservation["refitApproach"];
      const affordableRefits=(["high_output_engine","reinforced_hull"] as const)
        .filter(kind=>canAffordResources(currentWallet,SHIP_REFIT_RULES[kind].cost));
      const workshops=ownStructures.filter(row=>row.kind==="workshop"&&row.complete&&
        row.connected&&row.upgradeRemainingUs===0n);
      let recovery: BotObservation["recovery"];
      const recoveringShipIds:bigint[]=[];
      if(workshops.length){
        const candidates: {workshop:typeof workshops[number];vessel:typeof ownShips[number];
          requestedHp:number;cost:number;ratio:number;distance:number;inRange:boolean}[]=[];
        for(const vessel of ownShips){
          const base=ECONOMY_RULES.ships[vessel.kind as ShipKind].hp;
          if(vessel.hp>=base+SHIP_REFIT_RULES.reinforced_hull.bonusHp)continue;
          const maxHp=refitMaximumShipHp(base,ctx.db.shipRefit.shipId.find(vessel.id)??NO_SHIP_REFITS);
          if(vessel.hp/maxHp>=BOT_RECOVERY_RULES.serviceBelow)continue;
          const route=ctx.db.shipRoute.shipId.find(vessel.id);
          const active=ctx.db.attackOrder.shipId.find(vessel.id);
          const inbound=Boolean(route&&!active&&workshops.some(w=>withinWorkshopRange(
            {x:w.gridX+w.width/2,y:w.gridY+w.height/2},
            {x:vessel.targetX,y:vessel.targetY},w.level)));
          if(inbound){recoveringShipIds.push(vessel.id);continue;}
          for(const workshop of workshops){
            const center={x:workshop.gridX+workshop.width/2,y:workshop.gridY+workshop.height/2};
            const inRange=withinWorkshopRange(center,{x:vessel.x,y:vessel.y},workshop.level);
            // Only redirect a non-service route if critically hurt. In-range
            // repair is a stationary action, not a remote heal while moving.
            if(inRange&&(route||Math.hypot(vessel.velocityX,vessel.velocityY)>.01))continue;
            const quote=recoveryQuote({difficulty,hp:vessel.hp,maxHp,level:workshop.level,
              salvage:faction.salvage,inRange});
            if(!quote)continue;
            candidates.push({workshop,vessel,...quote,ratio:vessel.hp/maxHp,
              distance:Math.hypot(vessel.x-center.x,vessel.y-center.y),inRange});
          }
        }
        candidates.sort((a,b)=>a.ratio-b.ratio||Number(b.inRange)-Number(a.inRange)||
          a.distance-b.distance||(a.vessel.id<b.vessel.id?-1:a.vessel.id>b.vessel.id?1:0)||
          (a.workshop.id<b.workshop.id?-1:a.workshop.id>b.workshop.id?1:0));
        for(const candidate of candidates.slice(0,BOT_RECOVERY_RULES.maxRetreatCandidates)){
          const {workshop,vessel,requestedHp,cost,inRange}=candidate;
          if(inRange){recovery={shipId:vessel.id,workshopId:workshop.id,requestedHp,cost};break;}
          if(recoveringShipIds.length)continue;
          const destination=chooseServiceBerth(
            {x:workshop.gridX+workshop.width/2,y:workshop.gridY+workshop.height/2},
            workshop.level,vessel,pathEnvironment(),(nowUs-match.startedAtUs)/difficultyRule.intervalUs);
          if(destination){recovery={shipId:vessel.id,workshopId:workshop.id,requestedHp,cost,destination};break;}
        }
      }
      if(affordableRefits.length&&workshops.length&&!recovery&&!recoveringShipIds.length){
        const approaches: {workshop:typeof workshops[number];vessel:typeof ownShips[number];
          kind:typeof affordableRefits[number];distance:number}[]=[];
        let inbound=false;
        for(const vessel of ownShips){
          if(ctx.db.attackOrder.shipId.find(vessel.id))continue;
          const current=ctx.db.shipRefit.shipId.find(vessel.id)??NO_SHIP_REFITS;
          const missing=affordableRefits.filter(kind=>!alreadyInstalled(current,kind));
          if(!missing.length)continue;
          const route=ctx.db.shipRoute.shipId.find(vessel.id);
          for(const workshop of workshops){
            const center={x:workshop.gridX+workshop.width/2,y:workshop.gridY+workshop.height/2};
            if(route){
              if(withinWorkshopRange(center,{x:vessel.targetX,y:vessel.targetY},workshop.level))inbound=true;
              continue;
            }
            if(validateRefitStation(match.id,bot.slot,workshop,vessel,false)===null){
              for(const kind of missing)legalRefits.push({workshopId:workshop.id,shipId:vessel.id,kind});
            }else if(!withinWorkshopRange(center,{x:vessel.x,y:vessel.y},workshop.level)&&
                Math.hypot(vessel.velocityX,vessel.velocityY)<=0.01){
              approaches.push({workshop,vessel,kind:missing[0]!,
                distance:Math.hypot(vessel.x-center.x,vessel.y-center.y)});
            }
          }
        }
        if(!legalRefits.length&&!inbound&&approaches.length){
          // Prefer a combat hull over the economy scout, then nearest trip.
          approaches.sort((a,b)=>Number(a.vessel.kind==="scout")-Number(b.vessel.kind==="scout")||
            a.distance-b.distance||(a.vessel.id<b.vessel.id?-1:a.vessel.id>b.vessel.id?1:0)||
            (a.workshop.id<b.workshop.id?-1:a.workshop.id>b.workshop.id?1:0));
          const {workshop,vessel,kind}=approaches[0]!;
          const env=pathEnvironment();
          const destination=chooseServiceBerth(
            {x:workshop.gridX+workshop.width/2,y:workshop.gridY+workshop.height/2},
            workshop.level,vessel,env,(nowUs-match.startedAtUs)/difficultyRule.intervalUs);
          if(destination)refitApproach={workshopId:workshop.id,shipId:vessel.id,kind,destination};
        }
      }

      // Candidate locations come only from our own explored connected territory.
      // Each one is validated against the SAME physical construction rules as
      // a human build command. Search is capped per kind per strategic tick.
      const legalBuildCandidates: BotObservation["legalBuildCandidates"][number][] = [];
      // Refresh once per due bot (earlier bots may have built already).
      // Dispatch still checks the latest rows before committing a build.
      const buildShapes = allStructures.map(row => ({ ...row, kind: row.kind as StructureKind }));
      const buildHulls = allShips.map(v=>({x:v.x,y:v.y,radius:v.radiusCells}));
      const validatePlacement = prepareStructurePlacement({
        ownerSlot:bot.slot,salvage:faction.salvage,mapCells:world.mapCells,
        terrain,structures:buildShapes,deposits:buildDeposits,hulls:buildHulls,
      });
      const ownObservedStructures = ownStructures.map(row => ({
        id:row.id,kind:row.kind,
        position:{x:row.gridX+row.width/2,y:row.gridY+row.height/2},
        complete:row.complete,connected:row.connected,hp:row.hp,
        queueLength:row.kind==="shipyard"?Array.from(ctx.db.productionOrder.yardId.filter(row.id)).length:0,
      }));
      const placement = createPlacementStrategy(ownObservedStructures,visibleEnemies,[...knownDeposits,...knownMaterials]);
      const goal=constructionGoal(ownObservedStructures,
        currentWallet.oil>0||currentWallet.alloy>0,difficulty);
      if(goal && faction.salvage>=CONSTRUCTION_RULES.definitions.platform.cost){
        const plan=planMountedFootprint({
          ownerSlot:bot.slot,salvage:faction.salvage,mapCells:world.mapCells,terrain,
          structures:buildShapes,deposits:buildDeposits,hulls:buildHulls,
        },goal,placement);
        if(plan){
          const {x,y}=plan.origin;
          if(!plan.missing.length&&!plan.waiting&&validatePlacement(goal,x,y)===null){
            legalBuildCandidates.push({kind:goal,gridX:x,gridY:y});
          }else if(plan.missing.length){
            // Invest only if the whole footprint and final structure are
            // affordable; waiting accrues normal income, not more decks.
            const cost=CONSTRUCTION_RULES.definitions[goal].cost+
              plan.missing.length*CONSTRUCTION_RULES.definitions.platform.cost;
            if(faction.salvage>=cost)
              for(const point of plan.next)
                if(validatePlacement("platform",point.x,point.y)===null)
                  legalBuildCandidates.push({kind:"platform",gridX:point.x,gridY:point.y,supports:goal});
          }
        }
      }
      // Reuse one live snapshot for preview-only geometry. The dispatcher
      // still re-reads the current environment before any actual move.
      const previewEnvironment={
        mapCells:world.mapCells,terrain,
        vessels:allShips.map(v=>({id:v.id,x:v.x,y:v.y,radius:v.radiusCells})),
        footprints:allStructures.filter(row=>row.channel==="surface")
          .map(row=>({x:row.gridX,y:row.gridY,width:row.width,height:row.height})),
      };
      const territory=difficulty==="hard"&&ownShips.filter(v=>v.kind==="gunboat"||v.kind==="siege").length>=
        TERRITORY_RULES.minimumCombatHullCount?planTerritorialPressure(
        ownObservedStructures,ownShips.map(v=>{
          const route=ctx.db.shipRoute.shipId.find(v.id);
          const hasAttack=Boolean(ctx.db.attackOrder.shipId.find(v.id));
          const harvesting=Boolean(ctx.db.harvestOrder.shipId.find(v.id)||ctx.db.materialHarvestOrder.shipId.find(v.id));
          return {...v,hasAttack,harvesting,busy:Boolean(route||hasAttack||harvesting),
            routeTarget:route?{x:v.targetX,y:v.targetY}:undefined};
        }).filter(v=>!recoveringShipIds.includes(v.id)&&v.id!==recovery?.shipId&&
          v.id!==refitApproach?.shipId),visibleEnemies,[...knownDeposits,...knownMaterials],previewEnvironment,
        (nowUs-match.startedAtUs)/difficultyRule.intervalUs):undefined;
      const frontiers = new Map<string, { x: number; y: number }>();
      for (const ship of ownShips) {
        if (ctx.db.shipRoute.shipId.find(ship.id) ||
            ctx.db.harvestOrder.shipId.find(ship.id) ||
            ctx.db.materialHarvestOrder.shipId.find(ship.id) ||
            ctx.db.attackOrder.shipId.find(ship.id))
          continue;
        const env = previewEnvironment;
        const directions = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]];
        let count = 0;
        for (const [dx, dy] of directions) {
          if (count++ >= BOT_RULES.maxFrontiersPerShip) break;
          const x = Math.floor(ship.x + dx! * 4), y = Math.floor(ship.y + dy! * 4);
          if (x <= 0 || y <= 0 || x >= world.mapCells - 1 || y >= world.mapCells - 1) continue;
          if (isNavigationCellBlocked(x, y, ship.radiusCells, env, ship.id)) continue;
          frontiers.set(x + ":" + y, { x: x + 0.5, y: y + 0.5 });
        }
      }
      const observation: BotObservation = {
        slot: bot.slot, seed: bot.seed, nowUs,
        salvage: faction.salvage,
        ships: ownShips.map(row => ({
          id: row.id, kind: row.kind as ShipKind, hp: row.hp,
          position: { x: row.x, y: row.y }, turretAngleDeg: row.turretAngleDeg,
          busy: Boolean(ctx.db.shipRoute.shipId.find(row.id) ||
            ctx.db.harvestOrder.shipId.find(row.id) ||
            ctx.db.materialHarvestOrder.shipId.find(row.id) ||
            ctx.db.attackOrder.shipId.find(row.id)),
          attackTarget: (() => {
            const order = ctx.db.attackOrder.shipId.find(row.id);
            if (!order || order.matchId !== match.id ||
                (order.targetType !== "ship" && order.targetType !== "structure")) return undefined;
            const target = visibleEnemies.find(e=>e.id===order.targetId && e.entityType===order.targetType);
            const weapon = weaponDefinition(row.kind);
            const hasRoute = Boolean(ctx.db.shipRoute.shipId.find(row.id));
            const canEngage = Boolean(target && weapon &&
              Math.hypot(row.x-target.position.x,row.y-target.position.y)<=Math.min(weapon.range,weapon.vision) &&
              terrainLineOfSight({x:row.x,y:row.y},target.position,terrain,world.mapCells));
            return { targetType: order.targetType, targetId: order.targetId,
              stalled:isBotAttackStalled({nowUs,issuedAtUs:order.issuedAtUs,
                lastFiredAtUs:row.lastFiredAtUs,hasRoute,canEngage}) };
          })(),
          harvestingMaterial: (() => {
            const order = ctx.db.materialHarvestOrder.shipId.find(row.id);
            const node = order ? ctx.db.materialNode.id.find(order.nodeId) : null;
            return node ? node.kind as AdvancedResourceKind : undefined;
          })(),
        })),
        structures: ownObservedStructures,
        visibleEnemies, knownDeposits, knownMaterials,
        wallet: currentWallet, legalRefits, refitApproach, recovery, recoveringShipIds, territory, legalBuildCandidates,
        explorationFrontiers: [...frontiers.values()].sort((a,b) => a.y - b.y || a.x - b.x),
      };
      const excluded=new Set<bigint>(recoveringShipIds);
      for(const id of [recovery?.shipId,refitApproach?.shipId,territory?.shipId])
        if(id!==undefined)excluded.add(id);
      const fleet=difficulty==="hard"&&ownObservedStructures.some(st=>st.kind==="shipyard"&&st.complete&&st.connected)?
        planCombinedArms(observation.ships.map(ship=>{
          const row=ownShips.find(v=>v.id===ship.id)!;
          return {...ship,radiusCells:row.radiusCells,
            routeTarget:ctx.db.shipRoute.shipId.find(row.id)?{x:row.targetX,y:row.targetY}:undefined};
        }),visibleEnemies,excluded,previewEnvironment,nowUs-match.startedAtUs):undefined;
      // Recovery remains first priority; unlike optional fleet/picket work,
      // defense may recall an otherwise healthy ship from a remote raid.
      const defenseExcluded=new Set<bigint>(recoveringShipIds);
      if(recovery)defenseExcluded.add(recovery.shipId);
      const defense=planBaseDefense(ownObservedStructures,observation.ships,visibleEnemies,
        difficulty,defenseExcluded,terrain,world.mapCells);
      const result = decideBot({...observation,fleet,defense}, difficulty);
      let threatField:CellPenalty|undefined;
      let threatPrepared=false;
      if (result.intents.length > difficultyRule.maxOrders)
        throw new Error("Bot exceeded configured strategic action budget");

      for (const intent of result.intents) {
        // These are suggestions, never direct blind database writes.
        if (intent.type === "harvest") {
          const vessel = ctx.db.ship.id.find(intent.shipId);
          const node = ctx.db.salvageNode.id.find(intent.nodeId);
          const result = dispatchHarvest({
            faction: { matchId: match.id, slot: bot.slot, controller: "bot",
              eliminated: faction.eliminated },
            ship: vessel ?? null, node: node ?? null, nowUs,
            observable: Boolean(vessel && node &&
              knownDeposits.some(seen => seen.id === intent.nodeId) &&
              terrainLineOfSight(
                { x: vessel.x, y: vessel.y },
                { x: node.gridX + 0.5, y: node.gridY + 0.5 },
                terrain, world.mapCells,
              )),
          }, {
            clearRoute: id => { ctx.db.shipRoute.shipId.delete(id); },
            upsertOrder: order => {
              const current = ctx.db.harvestOrder.shipId.find(order.shipId);
              if (current) ctx.db.harvestOrder.shipId.update({ ...current, ...order });
              else ctx.db.harvestOrder.insert(order);
            },
            stopForHarvest: (id, revision) => {
              if (!vessel) throw new Error("Harvest ship disappeared in transaction");
              ctx.db.ship.id.update({
                ...vessel, velocityX: 0, velocityY: 0,
                targetX: vessel.x, targetY: vessel.y,
                revision, updatedAt: ctx.timestamp,
              });
            },
          });
          if (!result.ok) continue;
          ctx.db.materialHarvestOrder.shipId.delete(intent.shipId);
          ctx.db.attackOrder.shipId.delete(intent.shipId);
        } else if (intent.type === "release_material") {
          const vessel = ctx.db.ship.id.find(intent.shipId);
          const order = ctx.db.materialHarvestOrder.shipId.find(intent.shipId);
          if (!vessel || vessel.ownerSlot !== bot.slot ||
              vessel.matchId !== match.id || !order ||
              order.matchId !== match.id) continue;
          const node = ctx.db.materialNode.id.find(order.nodeId);
          const balancesNow = Array.from(ctx.db.materialBalance.matchId.filter(match.id))
            .filter(row => row.ownerSlot === bot.slot);
          const required = node?.kind === "oil" ?
            SHIP_REFIT_RULES.high_output_engine.cost.oil :
            node?.kind === "alloy" ?
              SHIP_REFIT_RULES.reinforced_hull.cost.alloy : null;
          const wallet = node
            ? balancesNow.find(row => row.kind === node.kind)?.amount ?? 0 : 0;
          if (required === null || wallet < required) continue;
          ctx.db.materialHarvestOrder.shipId.delete(vessel.id);
        } else if (intent.type === "harvest_material") {
          const vessel = ctx.db.ship.id.find(intent.shipId);
          const node = ctx.db.materialNode.id.find(intent.nodeId);
          // Same exact physical conditions and task replacement as human
          // orderMaterialHarvest; no direct material credit or fabricated node.
          if (!node || node.kind !== intent.kind ||
              !knownMaterials.some(known => known.id === intent.nodeId &&
                known.kind === intent.kind)) continue;
          const result = dispatchMaterialHarvest({
            faction: { matchId: match.id, slot: bot.slot, controller: "bot",
              eliminated: faction.eliminated },
            ship: vessel ?? null, node, nowUs,
            lineOfSight: Boolean(vessel && terrainLineOfSight(
              { x: vessel.x, y: vessel.y },
              { x: node.gridX + 0.5, y: node.gridY + 0.5 },
              terrain, world.mapCells,
            )),
          }, {
            clearRoute: id => { ctx.db.shipRoute.shipId.delete(id); },
            clearIronHarvest: id => { ctx.db.harvestOrder.shipId.delete(id); },
            clearAttack: id => { ctx.db.attackOrder.shipId.delete(id); },
            upsertMaterial: order => {
              const current = ctx.db.materialHarvestOrder.shipId.find(order.shipId);
              if (current) ctx.db.materialHarvestOrder.shipId.update({ ...current, ...order });
              else ctx.db.materialHarvestOrder.insert(order);
            },
            stopShip: (_, revision) => {
              if (!vessel) throw new Error("Material harvest ship disappeared");
              ctx.db.ship.id.update({
                ...vessel, velocityX: 0, velocityY: 0,
                targetX: vessel.x, targetY: vessel.y,
                revision, updatedAt: ctx.timestamp,
              });
            },
          });
          if (!result.ok) continue;
        } else if (intent.type === "repair") {
          if(!recovery||recovery.destination||recovery.shipId!==intent.shipId||
             recovery.workshopId!==intent.workshopId||recovery.requestedHp!==intent.requestedHp)continue;
          const vessel=ctx.db.ship.id.find(intent.shipId);
          const workshop=ctx.db.structure.id.find(intent.workshopId);
          const factionNow=ctx.db.factionState.id.find(faction.id);
          if(!vessel||!workshop||!factionNow||ctx.db.shipRoute.shipId.find(vessel.id)||
             Math.hypot(vessel.velocityX,vessel.velocityY)>.01)continue;
          const base=ECONOMY_RULES.ships[vessel.kind as ShipKind].hp;
          const result=dispatchWorkshopRepair({
            faction:{matchId:match.id,slot:bot.slot,controller:"bot",eliminated:factionNow.eliminated},
            workshop,target:{id:vessel.id,matchId:vessel.matchId,ownerSlot:vessel.ownerSlot,
              type:"ship",kind:vessel.kind,hp:vessel.hp,level:1,complete:true,connected:true,
              x:vessel.x,y:vessel.y,maxHpBonus:refitMaximumShipHp(base,
                ctx.db.shipRefit.shipId.find(vessel.id)??NO_SHIP_REFITS)-base},
            requestedHp:intent.requestedHp,salvage:factionNow.salvage,
          },{
            setBalance:salvage=>ctx.db.factionState.id.update({...factionNow,salvage}),
            setTargetHp:(_,hp)=>ctx.db.ship.id.update({...vessel,hp,updatedAt:ctx.timestamp}),
          });
          if(result.ok)ctx.db.attackOrder.shipId.delete(vessel.id);
        } else if (intent.type === "refit") {
          const vessel = ctx.db.ship.id.find(intent.shipId);
          const workshop = ctx.db.structure.id.find(intent.workshopId);
          const factionNow = ctx.db.factionState.id.find(faction.id);
          if (!factionNow || factionNow.eliminated ||
              !legalRefits.some(row => row.shipId === intent.shipId &&
                row.workshopId === intent.workshopId && row.kind === intent.kind)) continue;
          const error = validateRefitStation(
            match.id, bot.slot, workshop, vessel,
            Boolean(ctx.db.shipRoute.shipId.find(intent.shipId)),
          );
          if (error || !vessel) continue;
          const balancesNow = Array.from(ctx.db.materialBalance.matchId.filter(match.id))
            .filter(row => row.ownerSlot === bot.slot);
          const wallet: ResourceWallet = {
            iron: factionNow.salvage,
            oil: balancesNow.find(row => row.kind === "oil")?.amount ?? 0,
            alloy: balancesNow.find(row => row.kind === "alloy")?.amount ?? 0,
            isotope: balancesNow.find(row => row.kind === "isotope")?.amount ?? 0,
          };
          const current = ctx.db.shipRefit.shipId.find(vessel.id);
          const installed: ShipRefitState = current ?? NO_SHIP_REFITS;
          let purchase: ReturnType<typeof purchaseShipRefit>;
          try {
            purchase = purchaseShipRefit(wallet, installed, intent.kind);
          } catch {
            continue; // Not affordable, already fitted or policy went stale.
          }
          // All three mutations below commit in the same database reducer
          // transaction and share the human refit recipe and HP effect.
          ctx.db.factionState.id.update({
            ...factionNow, salvage: purchase.wallet.iron,
          });
          for (const balance of balancesNow) {
            const kind = balance.kind as AdvancedResourceKind;
            if (purchase.wallet[kind] !== balance.amount)
              ctx.db.materialBalance.id.update({
                ...balance, amount: purchase.wallet[kind],
              });
          }
          if (current) ctx.db.shipRefit.shipId.update({
            ...current, ...purchase.state,
          });
          else ctx.db.shipRefit.insert({
            shipId: vessel.id, matchId: match.id, ...purchase.state,
          });
          if (purchase.hpBonus > 0) ctx.db.ship.id.update({
            ...vessel, hp: vessel.hp + purchase.hpBonus,
            updatedAt: ctx.timestamp,
          });
        } else if (intent.type === "move") {
          const vessel = ctx.db.ship.id.find(intent.shipId);
          const serviceMove=intent.purpose==="refit"&&refitApproach?.shipId===intent.shipId&&
            refitApproach.destination.x===intent.destination.x&&refitApproach.destination.y===intent.destination.y;
          const retreatMove=intent.purpose==="retreat"&&recovery?.shipId===intent.shipId&&
            recovery.destination?.x===intent.destination.x&&recovery.destination?.y===intent.destination.y;
          if(intent.purpose==="rally"&&(fleet?.kind!=="rally"||fleet.escortId!==intent.shipId||
            fleet.destination?.x!==intent.destination.x||fleet.destination?.y!==intent.destination.y))continue;
          if(intent.purpose==="territory"&&(!territory?.destination||territory.shipId!==intent.shipId||
            territory.destination.x!==intent.destination.x||territory.destination.y!==intent.destination.y))continue;
          if (!vessel || (!retreatMove&&ctx.db.shipRoute.shipId.find(vessel.id)) ||
              (!serviceMove&&!retreatMove&&(ctx.db.harvestOrder.shipId.find(vessel.id) ||
                ctx.db.materialHarvestOrder.shipId.find(vessel.id))) ||
              (!retreatMove&&ctx.db.attackOrder.shipId.find(vessel.id))) continue;
          if(difficulty==='hard'&&!threatPrepared){
            threatField=createCannonThreatField(bot.slot,terrain,world.mapCells,allStructures);
            threatPrepared=true;
          }
          const result = dispatchMovement({
            cellPenalty:threatField,
            faction: { matchId: match.id, slot: bot.slot, controller: "bot",
              eliminated: faction.eliminated },
            ship: vessel, destination: intent.destination,
            environment: pathEnvironment(),
            destinationVisible: true, // Open Battlefield, same rules as player
          }, {
            cancelHarvest: id => {
              ctx.db.harvestOrder.shipId.delete(id);
              ctx.db.materialHarvestOrder.shipId.delete(id);
              ctx.db.attackOrder.shipId.delete(id);
            },
            setRoute: order => {
              const existing = ctx.db.shipRoute.shipId.find(vessel.id);
              if (!order) {
                if (existing) ctx.db.shipRoute.shipId.delete(vessel.id);
              } else if (existing) {
                ctx.db.shipRoute.shipId.update({
                  ...existing, cellPath: [...order.cellPath], cursor: 0,
                  revision: order.revision, repathAfterUs: order.repathAfterUs,
                });
              } else {
                ctx.db.shipRoute.insert({
                  ...order, cellPath: [...order.cellPath], cursor: 0,
                });
              }
            },
            updateShip: order => {
              ctx.db.ship.id.update({
                ...vessel, targetX: order.targetX, targetY: order.targetY,
                velocityX: order.stopImmediately ? 0 : vessel.velocityX,
                velocityY: order.stopImmediately ? 0 : vessel.velocityY,
                revision: order.revision, updatedAt: ctx.timestamp,
              });
            },
            ensureMotionTick: startMotion,
          });
          if (!result.ok) continue;
        } else if (intent.type === "attack") {
          const vessel = ctx.db.ship.id.find(intent.shipId);
          const enemyShip = intent.targetType === "ship" ?
            ctx.db.ship.id.find(intent.targetId) : undefined;
          const enemyStructure = intent.targetType === "structure" ?
            ctx.db.structure.id.find(intent.targetId) : undefined;
          const target: AttackableTarget | null = enemyShip
            ? { id: enemyShip.id, matchId: enemyShip.matchId,
                ownerSlot: enemyShip.ownerSlot, type: "ship",
                x: enemyShip.x, y: enemyShip.y, hp: enemyShip.hp }
            : enemyStructure
              ? { id: enemyStructure.id, matchId: enemyStructure.matchId,
                  ownerSlot: enemyStructure.ownerSlot, type: "structure",
                  x: enemyStructure.gridX + enemyStructure.width / 2,
                  y: enemyStructure.gridY + enemyStructure.height / 2,
                  hp: enemyStructure.hp }
              : null;
          const observed = visibleEnemies.some(row =>
            row.id === intent.targetId && row.entityType === intent.targetType);
          const existingOrder = ctx.db.attackOrder.shipId.find(intent.shipId);
          if (existingOrder && existingOrder.targetType === intent.targetType &&
              existingOrder.targetId === intent.targetId) continue;
          const result = dispatchAttackOrder({
            faction: { matchId: match.id, slot: bot.slot, controller: "bot",
              eliminated: faction.eliminated },
            ship: vessel ?? null, target, nowUs, targetObserved: observed,
          }, {
            clearRoute: id => { ctx.db.shipRoute.shipId.delete(id); },
            clearHarvest: id => {
              ctx.db.harvestOrder.shipId.delete(id);
              ctx.db.materialHarvestOrder.shipId.delete(id);
            },
            upsertOrder: order => {
              const existing = ctx.db.attackOrder.shipId.find(order.shipId);
              if (existing) ctx.db.attackOrder.shipId.update({ ...existing, ...order });
              else ctx.db.attackOrder.insert(order);
            },
            stopShip: (id, revision) => {
              if (!vessel) throw new Error("Attack ship disappeared in transaction");
              ctx.db.ship.id.update({
                ...vessel, velocityX: 0, velocityY: 0,
                targetX: vessel.x, targetY: vessel.y,
                revision, updatedAt: ctx.timestamp,
              });
            },
            ensureCombatTick: startCombat,
          });
          if (!result.ok) continue;
        } else if (intent.type === "aim") {
          // The persistent attack order already owns approach, aim and fire.
          if (ctx.db.attackOrder.shipId.find(intent.shipId)) continue;
          const vessel = ctx.db.ship.id.find(intent.shipId);
          const weapon = vessel ? weaponDefinition(vessel.kind) : null;
          if (!vessel || !weapon) continue;
          const allowedBearing = visibleEnemies.some(enemy => {
            const distance = Math.hypot(enemy.position.x - vessel.x,
              enemy.position.y - vessel.y);
            return distance > 0 && distance <= Math.min(weapon.range,weapon.vision) &&
              Math.abs(angularDifference(intent.angleDeg,
                desiredBearing({x:vessel.x,y:vessel.y},enemy.position))) <= 0.001;
          });
          if (!allowedBearing) continue;
          const source: WeaponSource = {
            type: "ship", id: vessel.id, matchId: vessel.matchId,
            ownerSlot: vessel.ownerSlot, kind: vessel.kind, x: vessel.x, y: vessel.y,
            hp: vessel.hp, complete: true, connected: true,
            turretAngleDeg: vessel.turretAngleDeg,
            lastFiredAtUs: vessel.lastFiredAtUs,
          };
          const result = dispatchAim({
            faction: { matchId: match.id, slot: bot.slot, controller: "bot",
              eliminated: faction.eliminated },
            source, desiredAngleDeg: intent.angleDeg,
          }, {
            clearAim: (type,id) => {
              for (const row of Array.from(ctx.db.turretAim.matchId.filter(match.id)))
                if (row.sourceType === type && row.sourceId === id)
                  ctx.db.turretAim.id.delete(row.id);
            },
            upsertAim: (type,id,angle) => {
              const old = Array.from(ctx.db.turretAim.matchId.filter(match.id))
                .find(row => row.sourceType === type && row.sourceId === id);
              if (old) ctx.db.turretAim.id.update({ ...old, desiredAngleDeg: angle });
              else ctx.db.turretAim.insert({
                id: 0n, matchId: match.id, sourceType: type, sourceId: id,
                desiredAngleDeg: angle,
              });
            },
            ensureCombatTick: startCombat,
          });
          if (!result.ok) continue;
        } else if (intent.type === "fire") {
          // An active attack order already fires under the same rules.
          if (ctx.db.attackOrder.shipId.find(intent.shipId)) continue;
          const vessel = ctx.db.ship.id.find(intent.shipId);
          if (!vessel) continue;
          const seen = visibleEnemies.find(row =>
            row.id === intent.targetId && row.entityType === intent.targetType);
          if (!seen) continue;
          const enemyShip = intent.targetType === "ship" ?
            ctx.db.ship.id.find(intent.targetId) : undefined;
          const enemyStructure = intent.targetType === "structure" ?
            ctx.db.structure.id.find(intent.targetId) : undefined;
          const source: WeaponSource = {
            type: "ship", id: vessel.id, matchId: vessel.matchId,
            ownerSlot: vessel.ownerSlot, kind: vessel.kind, x: vessel.x, y: vessel.y,
            hp: vessel.hp, complete: true, connected: true,
            turretAngleDeg: vessel.turretAngleDeg,
            lastFiredAtUs: vessel.lastFiredAtUs,
          };
          const target = enemyShip
            ? { id: enemyShip.id, matchId: enemyShip.matchId,
                ownerSlot: enemyShip.ownerSlot, type: "ship" as const,
                x: enemyShip.x, y: enemyShip.y, hp: enemyShip.hp }
            : enemyStructure
              ? { id: enemyStructure.id, matchId: enemyStructure.matchId,
                  ownerSlot: enemyStructure.ownerSlot, type: "structure" as const,
                  x: enemyStructure.gridX + enemyStructure.width / 2,
                  y: enemyStructure.gridY + enemyStructure.height / 2,
                  hp: enemyStructure.hp }
              : null;
          const result = dispatchFire({
            faction: { matchId: match.id, slot: bot.slot, controller: "bot",
              eliminated: faction.eliminated },
            source, target, nowUs, terrain, mapCells: world.mapCells,
            targetVisible: Boolean(seen && target),
            projectileCount: Array.from(ctx.db.projectile.matchId.filter(match.id)).length,
          }, {
            markFired: (_,atUs) => {
              ctx.db.ship.id.update({
                ...vessel, lastFiredAtUs: atUs, updatedAt: ctx.timestamp,
              });
            },
            insertProjectile: shot => {
              ctx.db.projectile.insert({ id: 0n, ...shot });
            },
            ensureCombatTick: startCombat,
          });
          if (!result.ok) continue;
        } else if (intent.type === "enqueue") {
          const yard = ctx.db.structure.id.find(intent.yardId);
          const factionNow = ctx.db.factionState.id.find(faction.id);
          if (!factionNow) continue;
          const result = dispatchProduction({
            faction: { matchId: match.id, slot: bot.slot, controller: "bot",
              eliminated: factionNow.eliminated },
            yard: yard ?? null, kind: intent.shipKind, salvage: factionNow.salvage,
            queued: Array.from(ctx.db.productionOrder.yardId.filter(intent.yardId)).length,
            queueCap: Math.min(ECONOMY_RULES.shipyardQueueLimit, difficultyRule.queueLimit),
            nowUs,
          }, {
            setBalance: salvage => {
              ctx.db.factionState.id.update({ ...factionNow, salvage });
            },
            enqueue: order => {
              ctx.db.productionOrder.insert({ id: 0n, ...order });
            },
          });
          if (!result.ok) continue;
        } else if (intent.type === "build") {
          const factionNow = ctx.db.factionState.id.find(faction.id);
          if (!factionNow) continue;
          const allowed = legalBuildCandidates.some(row =>
            row.kind === intent.kind && row.gridX === intent.gridX &&
            row.gridY === intent.gridY);
          const result = dispatchConstruction({
            faction: { matchId: match.id, slot: bot.slot, controller: "bot",
              eliminated: factionNow.eliminated },
            request: {
              kind: intent.kind, ownerSlot: bot.slot, gridX: intent.gridX,
              gridY: intent.gridY, salvage: factionNow.salvage,
              mapCells: world.mapCells, terrain,
              structures: currentShapes().map(row => ({
                ...row, kind: row.kind as StructureKind,
              })),
              deposits: [
                ...Array.from(ctx.db.salvageNode.matchId.filter(match.id))
                  .map(row => ({ x: row.gridX, y: row.gridY })),
                ...Array.from(ctx.db.materialNode.matchId.filter(match.id))
                  .map(row => ({ x: row.gridX, y: row.gridY })),
              ],
              hulls: currentHulls(),
            },
            nowUs, locationAllowed: allowed,
          }, {
            setBalance: salvage => {
              ctx.db.factionState.id.update({ ...factionNow, salvage });
            },
            insertStructure: row => {
              const inserted=ctx.db.structure.insert({
                id:0n,...row,lastFiredAtUs:-1n,turretAngleDeg:0,
                level:1,upgradeRemainingUs:0n,upgradeStartedAtUs:0n,complete:false,
              });
              builtStructure=true;return inserted.id;
            },
            scheduleCompletion: (structureId, dueAtUs) => {
              ctx.db.constructionSchedule.insert({
                scheduledId: 0n, structureId,
                scheduledAt: ScheduleAt.time(dueAtUs),
              });
            },
          });
          if (!result.ok) continue;
        }
      }
      // Skip missed strategic decisions; never replay a huge backlog after lag.
      ctx.db.botController.id.update({
        ...bot, nextDecisionUs: result.nextDecisionUs,
      });
    }
    if(builtStructure)wakeCannonCombat(ctx,match.id);
    reschedule();
  },
);
