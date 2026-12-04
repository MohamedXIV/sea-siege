import { expect, it } from "vitest";
import { ConnectionId, TimeDuration } from "spacetimedb";
import { createModuleTestHarness, TestAuth } from "spacetimedb/server/test-utils";
import { performance } from "node:perf_hooks";
import { env, stdout } from "node:process";
import { setImmediate as yieldToWorker } from "node:timers/promises";
import spacetimedb, * as moduleExports from "./index";
import { generateDeterministicWorld } from "./sim/worldgen.ts";
import { generateMaterialNodes } from "./sim/material-world.ts";
import { deriveBotSeed } from "./sim/bot-seats.ts";
import { BOT_RULES } from "./sim/bot-policy.ts";
import { STRATEGY_RULES } from "./sim/bot-strategy.ts";
import { SHIP_REFIT_RULES } from "./sim/ship-refits.ts";
import { TERRITORY_RULES } from "./sim/bot-territory.ts";
import { MATCH_RULES } from "./sim/match-outcome.ts";
import { ECONOMY_RULES } from "./sim/economy.ts";
import { COMBAT_RULES } from "./sim/combat.ts";
import { SHIP_MOTION_RULES } from "./sim/ship-motion.ts";
import { CONSTRUCTION_RULES } from "./sim/construction.ts";

const SEED = 0x5ea516e;
const FIXED_START_US = 2_000_000_000_000_000n;
const STEP_US = SHIP_MOTION_RULES.tickMicroseconds;
const STEP_MS = Number(STEP_US / 1000n);
const SMOKE_MS = 15_000;
const fullSoak = env.SEA_SIEGE_BOT_SOAK === "1";
const byId = (a: { id: bigint }, b: { id: bigint }) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const bySlot = (a: { slot: number }, b: { slot: number }) => a.slot - b.slot;

/**
 * Drive the real module's existing reducers using the official datastore
 * harness. No fake gameplay implementation, network clients, or public
 * seed/AI-only match reducer. The fixed cadence is a test scheduler, NOT
 * evidence of the standalone/cloud runtime's scheduling or wall-clock cost.
 */
async function runMatch(slots: 2 | 8, botOnly: boolean, durationMs: number) {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const host = TestAuth.fromJwtPayload(
    JSON.stringify({ iss: "https://test.sea-siege.invalid", sub: "bot-soak-host" }),
    new ConnectionId(1n),
  );
  const internal = TestAuth.internal();
  test.withReducerTx(host, ctx => moduleExports.createMatch(ctx, { maxSlots: slots }));
  const lobby = [...test.db.match.iter()][0]!;
  const matchId = lobby.id;
  const seeded = generateDeterministicWorld(SEED, slots);

  // Seed only the isolated fixture before the match starts. The production
  // createMatch reducer still chooses its own seed. Spawn geometry and Iron
  // deposits are seed-independent today; fail loudly if that contract changes.
  test.withReducerTx(internal, ctx => {
    const config = ctx.db.worldConfig.matchId.find(matchId)!;
    expect(config.mapCells).toBe(seeded.mapCells);
    const spawns = [...ctx.db.worldSpawn.matchId.filter(matchId)].sort(bySlot);
    expect(spawns.map(s => [s.slot, s.gridX, s.gridY])).toEqual(
      seeded.spawns.map(s => [s.slotIndex, s.gridX, s.gridY]),
    );
    const iron = [...ctx.db.salvageNode.matchId.filter(matchId)].sort(byId);
    expect(iron.map(n => [n.gridX, n.gridY, n.capacity, n.regenPerSec])).toEqual(
      seeded.deposits.map(n => [n.gridX, n.gridY, n.capacity, n.regenPerSec]),
    );
    ctx.db.worldConfig.matchId.update({ ...config, seed: SEED });
    for (const chunk of ctx.db.worldChunk.matchId.filter(matchId)) {
      const source = seeded.chunks.find(c =>
        c.chunkX === chunk.chunkX && c.chunkY === chunk.chunkY)!;
      ctx.db.worldChunk.id.update({ ...chunk, terrain: [...source.terrain] });
    }
    const materials = generateMaterialNodes(seeded);
    const old = [...ctx.db.materialNode.matchId.filter(matchId)].sort(byId);
    expect(old).toHaveLength(materials.length);
    for (const [i, row] of old.entries()) {
      const node = materials[i]!;
      ctx.db.materialNode.id.update({ ...row, ...node, remaining: node.capacity });
    }
  });

  // Policy seeds currently include absolute strategic epochs. Anchor fixture
  // time to the same epoch across runs; don't depend on the host wall clock.
  const delta = FIXED_START_US - lobby.createdAt.microsSinceUnixEpoch;
  expect(delta >= 0n).toBe(true);
  test.clock.advance(TimeDuration.fromMillis(Number((delta + 999n) / 1000n)));
  for (let slot = 1; slot < slots; slot++) {
    const difficulty = (["normal", "hard", "easy"] as const)[(slot - 1) % 3]!;
    test.withReducerTx(host, ctx => moduleExports.addBot(ctx, { matchId, difficulty }));
  }
  if (botOnly) {
    // Test-only conversion of the real starting faction: no extra fake seat,
    // resource credits, or identity on any bot. Host auth is setup-only.
    test.withReducerTx(internal, ctx => {
      const member = [...ctx.db.matchMember.matchId.filter(matchId)][0]!;
      const faction = [...ctx.db.factionState.matchId.filter(matchId)]
        .find(row => row.slot === 0)!;
      ctx.db.matchMember.id.delete(member.id);
      ctx.db.factionState.id.update({ ...faction, controller: "bot" });
      ctx.db.botController.insert({
        id: 0n, matchId, factionKey: faction.factionKey, slot: 0,
        difficulty: "normal", seed: deriveBotSeed(SEED, 0), nextDecisionUs: 0n,
      });
    });
  }
  test.withReducerTx(host, ctx => moduleExports.startMatch(ctx, { matchId }));
  const startUs = test.db.match.id.find(matchId)!.startedAtUs;
  expect(startUs >= FIXED_START_US && startUs < FIXED_START_US + 1000n).toBe(true);
  const expectedMembers = botOnly ? 0 : 1;
  const calls = { bots: 0, economy: 0, motion: 0, combat: 0, construction: 0, deadline: 0 };
  const botDurations: number[] = [];
  const observedRefits=new Set<string>();
  let observedRepairActions=0, observedRepairedHp=0;
  let resourcePicketRouteStarts=0;
  let combinedArmsAttackTicks=0;
  let defenseRecallProxy=0;
  const samples = [];
  const begin = performance.now();
  const maxSteps = Math.min(durationMs, MATCH_RULES.durationMs) / STEP_MS;
  expect(Number.isInteger(maxSteps)).toBe(true);

  function sample(elapsedMs: number) {
    const match = test.db.match.id.find(matchId)!;
    const factions = [...test.db.factionState.matchId.filter(matchId)].sort(bySlot);
    const ships = [...test.db.ship.matchId.filter(matchId)].sort(byId);
    const structures = [...test.db.structure.matchId.filter(matchId)].sort(byId);
    const balances = [...test.db.materialBalance.matchId.filter(matchId)];
    expect([...test.db.matchMember.matchId.filter(matchId)]).toHaveLength(expectedMembers);
    expect(factions).toHaveLength(slots);
    for(const faction of factions.filter(f=>f.controller==="bot")){
      expect(structures.filter(s=>s.ownerSlot===faction.slot&&s.kind==="platform").length)
        .toBeLessThanOrEqual(STRATEGY_RULES.maxDefensePlatforms);
    }
    expect(factions.every(f => f.salvage >= 0 && f.salvage <= ECONOMY_RULES.maxSalvage)).toBe(true);
    for (const n of [...test.db.salvageNode.matchId.filter(matchId),
      ...test.db.materialNode.matchId.filter(matchId)]) {
      expect(n.remaining >= 0 && n.remaining <= n.capacity).toBe(true);
    }
    return {
      elapsedMs, phase: match.phase, winnerSlot: match.winnerSlot, reason: match.victoryReason,
      factions: factions.map(f => ({
        slot: f.slot, iron: f.salvage, gathered: f.totalSalvageGathered.toString(),
        eliminated: f.eliminated,
        materials: balances.filter(b => b.ownerSlot === f.slot)
          .sort((a,b) => a.kind.localeCompare(b.kind))
          .map(b => [b.kind, b.amount, b.totalGathered.toString()]),
      })),
      ships: ships.map(s => [s.id.toString(), s.ownerSlot, s.kind, s.hp, s.x, s.y,
        s.hullAngleDeg, s.turretAngleDeg]),
      structures: structures.map(s => [s.id.toString(), s.ownerSlot, s.kind, s.hp,
        s.gridX, s.gridY, s.complete, s.connected]),
      queues: [...test.db.productionOrder.matchId.filter(matchId)].length,
      refits: [...test.db.shipRefit.matchId.filter(matchId)].length,
      observedRefits:[...observedRefits].sort(),observedRepairActions,observedRepairedHp,resourcePicketRouteStarts,combinedArmsAttackTicks,defenseRecallProxy,
    };
  }
  samples.push(sample(0));
  for (let step = 1; step <= maxSteps; step++) {
    if (test.db.match.id.find(matchId)!.phase !== "active") break;
    test.clock.advance(TimeDuration.fromMillis(STEP_MS));
    const elapsedUs = BigInt(step) * STEP_US;
    const nowUs = startUs + elapsedUs;
    if (elapsedUs >= BigInt(MATCH_RULES.durationMs) * 1000n) {
      const timer = [...test.db.matchDeadline.matchId.filter(matchId)][0]!;
      test.withReducerTx(internal, ctx => {
        moduleExports.finishMatchAtDeadline(ctx, { arg: timer });
        // The manual driver emulates the SDK's successful one-shot removal.
        if (ctx.db.matchDeadline.scheduledId.find(timer.scheduledId))
          ctx.db.matchDeadline.scheduledId.delete(timer.scheduledId);
      });
      calls.deadline++;
    } else {
      for (const timer of [...test.db.constructionSchedule.iter()]) {
        const structure = test.db.structure.id.find(timer.structureId);
        if (!structure || structure.matchId !== matchId || structure.complete ||
            structure.completeAtUs > nowUs) continue;
        test.withReducerTx(internal, ctx => {
          moduleExports.completeConstruction(ctx, { arg: timer });
          if (ctx.db.constructionSchedule.scheduledId.find(timer.scheduledId))
            ctx.db.constructionSchedule.scheduledId.delete(timer.scheduledId);
        });
        calls.construction++;
      }
      if (elapsedUs % ECONOMY_RULES.tickMicroseconds === 0n) {
        const timer = [...test.db.economySchedule.matchId.filter(matchId)][0];
        if (timer) {
          test.withReducerTx(internal, ctx => moduleExports.advanceEconomy(ctx, { arg: timer }));
          calls.economy++;
        }
      }
      if (elapsedUs % BOT_RULES.strategicTickUs === 0n) {
        const timer = [...test.db.botSchedule.matchId.filter(matchId)][0];
        if (timer) {
          const before=new Map([...test.db.ship.matchId.filter(matchId)].map(v=>[v.id,{
            hp:v.hp,revision:v.revision,attack:test.db.attackOrder.shipId.find(v.id),
            reinforced:Boolean(test.db.shipRefit.shipId.find(v.id)?.reinforcedHull),
          }]));
          const t = performance.now();
          test.withReducerTx(internal, ctx => moduleExports.advanceBots(ctx, { arg: timer }));
          botDurations.push(performance.now() - t);
          calls.bots++;
          const homeCores=[...test.db.structure.matchId.filter(matchId)].filter(s=>s.kind==="command_core");
          for(const ship of test.db.ship.matchId.filter(matchId)){
            const old=before.get(ship.id)?.attack;
            const next=test.db.attackOrder.shipId.find(ship.id);
            if(!old||old.targetType!=="structure"||!next||next.targetType!=="ship"||ship.kind==="scout")continue;
            const enemy=test.db.ship.id.find(next.targetId);
            const core=homeCores.find(c=>c.ownerSlot===ship.ownerSlot);
            if(enemy&&core&&Math.hypot(enemy.x-core.gridX-core.width/2,
              enemy.y-core.gridY-core.height/2)<=COMBAT_RULES.weapons.siege.vision+1.5)defenseRecallProxy++;
          }
          const hardSlots=new Set([...test.db.botController.matchId.filter(matchId)]
            .filter(b=>b.difficulty==="hard").map(b=>b.slot));
          const resources=[...test.db.salvageNode.matchId.filter(matchId),...test.db.materialNode.matchId.filter(matchId)];
          const workshops=[...test.db.structure.matchId.filter(matchId)].filter(s=>s.kind==="workshop"&&s.complete&&s.connected);
          const combatHulls=[...test.db.ship.matchId.filter(matchId)].filter(v=>hardSlots.has(v.ownerSlot));
          if(combatHulls.some(siege=>{
            if(siege.kind!=="siege")return false;
            const attack=test.db.attackOrder.shipId.find(siege.id);
            if(!attack||attack.targetType!=="structure")return false;
            return combatHulls.some(g=>{
              if(g.kind!=="gunboat"||g.ownerSlot!==siege.ownerSlot||
                Math.hypot(g.x-siege.x,g.y-siege.y)>COMBAT_RULES.weapons.gunboat.range*.75)return false;
              const escort=test.db.attackOrder.shipId.find(g.id);
              return Boolean(escort&&((escort.targetType==="structure"&&escort.targetId===attack.targetId)||
                escort.targetType==="ship"));
            });
          }))combinedArmsAttackTicks++;
          for(const vessel of test.db.ship.matchId.filter(matchId)){
            const old=before.get(vessel.id);
            if(!old||old.revision===vessel.revision||vessel.kind!=="gunboat"||!hardSlots.has(vessel.ownerSlot)||
              !test.db.shipRoute.shipId.find(vessel.id)||test.db.attackOrder.shipId.find(vessel.id))continue;
            if(workshops.some(w=>w.ownerSlot===vessel.ownerSlot&&Math.hypot(
              vessel.targetX-w.gridX-w.width/2,vessel.targetY-w.gridY-w.height/2)<=8))continue;
            if(resources.some(n=>{
              const d=Math.hypot(vessel.targetX-n.gridX-.5,vessel.targetY-n.gridY-.5);
              return n.remaining>=TERRITORY_RULES.minStock&&d>=TERRITORY_RULES.minGuardOffset&&d<=TERRITORY_RULES.guardRadius;
            }))resourcePicketRouteStarts++;
          }
          for(const vessel of test.db.ship.matchId.filter(matchId)){
            const old=before.get(vessel.id);
            if(!old)continue;
            const newHull=!old.reinforced&&test.db.shipRefit.shipId.find(vessel.id)?.reinforcedHull;
            const healed=vessel.hp-old.hp-(newHull?SHIP_REFIT_RULES.reinforced_hull.bonusHp:0);
            if(healed>0){observedRepairActions++;observedRepairedHp+=healed;}
          }
          for(const row of test.db.shipRefit.matchId.filter(matchId)){
            if(row.highOutputEngine)observedRefits.add(row.shipId+':engine');
            if(row.reinforcedHull)observedRefits.add(row.shipId+':hull');
          }
        }
      }
      const motion = [...test.db.motionSchedule.matchId.filter(matchId)][0];
      if (motion) {
        test.withReducerTx(internal, ctx => moduleExports.advanceMatchSimulation(ctx, { arg: motion }));
        calls.motion++;
      }
      if (elapsedUs % COMBAT_RULES.tickMicroseconds === 0n) {
        const combat = [...test.db.combatSchedule.matchId.filter(matchId)][0];
        if (combat) {
          test.withReducerTx(internal, ctx => moduleExports.advanceCombat(ctx, { arg: combat }));
          calls.combat++;
        }
      }
    }
    const finished = test.db.match.id.find(matchId)!.phase === "finished";
    if (finished || step === maxSteps || elapsedUs % 15_000_000n === 0n)
      samples.push(sample(step * STEP_MS));
    if (finished) break;
    // Let Vitest process worker RPC without changing the deterministic clock
    // or yielding inside a reducer transaction.
    if (step % 100 === 0) await yieldToWorker();
  }
  const final = samples[samples.length - 1]!;
  expect(calls.bots).toBeGreaterThan(0);
  expect(calls.economy).toBeGreaterThan(0);
  expect(calls.bots).toBeLessThanOrEqual(durationMs / 1000);
  expect(final.factions.some(f => f.iron !== CONSTRUCTION_RULES.startingSalvage)).toBe(true);
  if (durationMs >= MATCH_RULES.durationMs) {
    expect(final.phase).toBe("finished");
    expect(["domination", "mutual_destruction", "time_limit"]).toContain(final.reason);
    expect([...test.db.matchFinalStanding.matchId.filter(matchId)]).toHaveLength(slots);
    expect([...test.db.botSchedule.matchId.filter(matchId)]).toHaveLength(0);
    expect([...test.db.economySchedule.matchId.filter(matchId)]).toHaveLength(0);
    expect([...test.db.motionSchedule.matchId.filter(matchId)]).toHaveLength(0);
  }
  const sorted = [...botDurations].sort((a,b) => a-b);
  stdout.write("BOT_SOAK " + JSON.stringify({
    seed: SEED, slots, botOnly, simulatedMs: final.elapsedMs, phase: final.phase,
    winner: final.winnerSlot, reason: final.reason, calls,
    wallMs: Math.round(performance.now() - begin),
    botP95Ms: sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0,
    botMaxMs: sorted[sorted.length - 1] ?? 0,
    ships: final.ships.length, structures: final.structures.length,
    refits: final.refits, observedRefitPurchases: final.observedRefits.length,
    observedRepairActions:final.observedRepairActions,observedRepairedHp:final.observedRepairedHp,
    resourcePicketRouteStarts:final.resourcePicketRouteStarts,
    combinedArmsAttackTicks:final.combinedArmsAttackTicks,
    defenseRecallProxy:final.defenseRecallProxy,
    queues: final.queues, factions: final.factions,
    finalStructureKinds: Object.fromEntries([...new Set(final.structures.map(s=>String(s[2])))].sort()
      .map(kind=>[kind,final.structures.filter(s=>s[2]===kind).length])),
    peakStructures: Math.max(...samples.map(s=>s.structures.length)),
    peakShips: Math.max(...samples.map(s=>s.ships.length)),
  }) + "\n");
  return samples; // timings deliberately excluded from deterministic comparison
}

it("drives real eight-seat reducers for 15 simulated seconds with seven bots and one human seat", async () => {
  await runMatch(8, false, SMOKE_MS);
}, 60_000);

it("replays an identity-free two-bot fixed-seed opening", async () => {
  expect(await runMatch(2, true, SMOKE_MS)).toEqual(await runMatch(2, true, SMOKE_MS));
}, 60_000);

it.skipIf(!fullSoak)("finishes and replays a full two-bot match with a bounded outcome", async () => {
  expect(await runMatch(2, true, MATCH_RULES.durationMs))
    .toEqual(await runMatch(2, true, MATCH_RULES.durationMs));
}, 300_000);

it.skipIf(!fullSoak)("finishes a full one-human/seven-bot endurance match", async () => {
  await runMatch(8, false, MATCH_RULES.durationMs);
}, 300_000);
