/**
 * Pure strategic policy for server-owned Sea Siege factions.
 * The observation is an explicit public-world plus own-faction capability:
 * no direct DB tables, other-match rows, enemy wallets or secret orders.
 * An authoritative adapter must revalidate EVERY returned intent before use.
 */
import { ECONOMY_RULES, type ShipKind } from './economy.ts';
import { CONSTRUCTION_RULES } from './construction.ts';
import { COMBAT_RULES, type WeaponKind } from './combat.ts';
import { desiredBearing, turretAligned } from './turret-aim.ts';
import { type ResourceWallet, type AdvancedResourceKind, canAffordResources } from './materials.ts';
import { SHIP_REFIT_RULES, type ShipRefitKind } from './ship-refits.ts';
import { constructionGoal, createPlacementStrategy, chooseRaidTarget, raidTargetKey, STRATEGY_RULES } from './bot-strategy.ts';
import { raidResourceValues, type PressurePlan } from './bot-territory.ts';
import type { FleetPlan } from './bot-fleet.ts';
import type { DefensePlan } from './bot-defense.ts';

export const BOT_RULES = {
  strategicTickUs: 1_000_000n,
  maxPlacementChecksPerKind: 16,
  maxFrontiersPerShip: 8,
  coreSensorRadius: 6,
  maxIntelAgeUs: 2_000_000n,
  difficulties: {
    easy:   { intervalUs: 4_000_000n, maxOrders: 1, defenseRangeScale: 0.8, queueLimit: 1, aggression: 0 },
    normal: { intervalUs: 2_000_000n, maxOrders: 2, defenseRangeScale: 1.0, queueLimit: 2, aggression: 1 },
    hard:   { intervalUs: 1_000_000n, maxOrders: 3, defenseRangeScale: 1.0, queueLimit: 3, aggression: 2 },
  },
} as const;
export type BotDifficulty = keyof typeof BOT_RULES.difficulties;
export type Position = Readonly<{ x: number; y: number }>;
export type BotShip = Readonly<{ id: bigint; kind: ShipKind; position: Position;
  hp: number; turretAngleDeg: number; busy: boolean;
  harvestingMaterial?: AdvancedResourceKind;
  /** Own persistent attack order, never an opponent's private command. */
  attackTarget?: Readonly<{ targetType: 'ship' | 'structure'; targetId: bigint; stalled?: boolean }> }>;
export type BotStructure = Readonly<{ id: bigint; kind: string; position: Position;
  complete: boolean; connected: boolean; queueLength: number; hp?:number }>;
export type VisibleEnemy = Readonly<{ id: bigint; entityType: 'ship' | 'structure';
  position: Position; observedAtUs: bigint; kind?: string }>;
export type KnownDeposit = Readonly<{ id: bigint; position: Position; remaining: number }>;
export type KnownAdvancedDeposit = Readonly<{ id: bigint; kind: AdvancedResourceKind;
  position: Position; remaining: number }>;
export type LegalRefitCandidate = Readonly<{ workshopId: bigint; shipId: bigint;
  kind: ShipRefitKind }>;
export type LegalBuildCandidate = Readonly<{ kind: 'platform' | 'shipyard' | 'salvage_rig' | 'cannon' | 'workshop';
  gridX: number; gridY: number;
  /** Platform is only offered for this specific mounted footprint. */
  supports?: Exclude<LegalBuildCandidate['kind'],'platform'> }>;
export type BotObservation = Readonly<{
  slot: number;
  seed: number;
  nowUs: bigint;
  salvage: number;
  ships: readonly BotShip[];
  structures: readonly BotStructure[];
  /** Public enemy locations on our No-Fog open battlefield. */
  visibleEnemies: readonly VisibleEnemy[];
  /** Public Iron deposits in this match, never another match's rows. */
  knownDeposits: readonly KnownDeposit[];
  /** Physical nodes publicly visible on the approved open battlefield. */
  knownMaterials?: readonly KnownAdvancedDeposit[];
  /** Actual faction balances. Iron is mirrored from salvage, not duplicated. */
  wallet?: ResourceWallet;
  /** Verified potential Workshop operations; the adapter must recheck them. */
  legalRefits?: readonly LegalRefitCandidate[];
  /** One affordable own-ship service approach, with physically valid berth. */
  refitApproach?: Readonly<LegalRefitCandidate & {destination:Position}>;
  /** A current own-workshop quote, or a retreat to an actual service berth. */
  recovery?: Readonly<{shipId:bigint;workshopId:bigint;requestedHp:number;cost:number;destination?:Position}>;
  /** Damaged hulls already moving toward an operational workshop. */
  recoveringShipIds?: readonly bigint[];
  /** One hard-mode picket, inferred from real position or route. */
  territory?: PressurePlan;
  fleet?: FleetPlan;
  defense?: DefensePlan;
  /** ONLY legal candidates generated from server-authorized local knowledge. */
  legalBuildCandidates: readonly LegalBuildCandidate[];
  /** Explorable frontier centers, never secret enemy positions. */
  explorationFrontiers: readonly Position[];
}>;
export type BotIntent =
  | Readonly<{ type: 'aim'; shipId: bigint; angleDeg: number }>
  | Readonly<{ type: 'fire'; shipId: bigint; targetType: 'ship' | 'structure'; targetId: bigint }>
  | Readonly<{ type: 'attack'; shipId: bigint; targetType: 'ship' | 'structure'; targetId: bigint }>
  | Readonly<{ type: 'harvest'; shipId: bigint; nodeId: bigint }>
  | Readonly<{ type: 'harvest_material'; shipId: bigint; nodeId: bigint; kind: AdvancedResourceKind }>
  | Readonly<{ type: 'release_material'; shipId: bigint }>
  | Readonly<{ type: 'refit'; workshopId: bigint; shipId: bigint; kind: ShipRefitKind }>
  | Readonly<{ type: 'repair'; shipId:bigint;workshopId:bigint;requestedHp:number }>
  | Readonly<{ type: 'move'; shipId: bigint; destination: Position; purpose?: 'refit'|'retreat'|'territory'|'rally' }>
  | Readonly<{ type: 'build'; kind: LegalBuildCandidate['kind']; gridX: number; gridY: number }>
  | Readonly<{ type: 'enqueue'; yardId: bigint; shipKind: ShipKind }>;
export type BotDecision = Readonly<{ intents: readonly BotIntent[]; nextDecisionUs: bigint }>;

const sortBigint = (a: bigint, b: bigint): number => a < b ? -1 : a > b ? 1 : 0;
const distance = (a: Position, b: Position): number => Math.hypot(a.x - b.x, a.y - b.y);
const validPosition = (p: Position): boolean => Number.isFinite(p.x) && Number.isFinite(p.y);
function stablePick(seed: number, slot: number, epoch: bigint, count: number): number {
  // FNV-1a over deterministic, low-bandwidth input; no nondeterministic clock/RNG.
  let h = 2166136261 >>> 0;
  const input = String(seed) + ':' + String(slot) + ':' + epoch.toString();
  for (let i = 0; i < input.length; i++) h = Math.imul(h ^ input.charCodeAt(i), 16777619) >>> 0;
  return h % count;
}
function validateObservation(obs: BotObservation): void {
  if (!Number.isInteger(obs.slot) || obs.slot < 0 || !Number.isInteger(obs.seed) ||
      obs.seed < 0 || obs.seed > 0xffffffff || obs.nowUs < 0n ||
      !Number.isSafeInteger(obs.salvage) || obs.salvage < 0 ||
      !obs.ships.every(s => s.hp > 0 && Number.isFinite(s.turretAngleDeg) &&
        validPosition(s.position) &&
        (s.harvestingMaterial === undefined ||
          s.harvestingMaterial === 'oil' || s.harvestingMaterial === 'alloy' ||
          s.harvestingMaterial === 'isotope')) ||
      !obs.structures.every(s => validPosition(s.position) && Number.isSafeInteger(s.queueLength) && s.queueLength >= 0) ||
      !obs.visibleEnemies.every(e => validPosition(e.position) && e.observedAtUs <= obs.nowUs) ||
      !obs.knownDeposits.every(n => validPosition(n.position) && Number.isSafeInteger(n.remaining) && n.remaining >= 0) ||
      !(obs.knownMaterials ?? []).every(n =>
        validPosition(n.position) && Number.isSafeInteger(n.remaining) && n.remaining >= 0 &&
        (n.kind === 'oil' || n.kind === 'alloy' || n.kind === 'isotope')) ||
      (obs.wallet !== undefined && (
        Object.values(obs.wallet).some(n => !Number.isSafeInteger(n) || n < 0) ||
        obs.wallet.iron !== obs.salvage
      )) ||
      !(obs.legalRefits ?? []).every(r => r.workshopId >= 0n && r.shipId >= 0n &&
        (r.kind === 'reinforced_hull' || r.kind === 'high_output_engine')) ||
      (obs.refitApproach !== undefined && (!validPosition(obs.refitApproach.destination) ||
        obs.refitApproach.shipId < 0n || obs.refitApproach.workshopId < 0n ||
        !Object.prototype.hasOwnProperty.call(SHIP_REFIT_RULES,obs.refitApproach.kind))) ||
      !obs.explorationFrontiers.every(validPosition)) {
    throw new RangeError('Invalid bot observation');
  }
}

/**
 * At most difficulty.maxOrders per strategic interval; no hidden-state reads,
 * extra sockets, client commands or grants of resources. This policy can
 * propose an intent, but ONLY the server's existing rule validators may apply it.
 */
export function decideBot(obs: BotObservation, difficulty: BotDifficulty): BotDecision {
  const rule = BOT_RULES.difficulties[difficulty];
  if (!rule) throw new RangeError('Invalid bot difficulty');
  validateObservation(obs);
  const epoch = obs.nowUs / rule.intervalUs;
  const intents: BotIntent[] = [];
  let reservedSalvage = 0;
  const usedShips = new Set<bigint>(obs.recoveringShipIds??[]);
  const occupiedTargets = new Set<string>();
  const reservedMaterialNodes = new Set<bigint>();
  const ships = [...obs.ships].sort((a, b) => sortBigint(a.id, b.id));
  const liveEnemies = obs.visibleEnemies.filter(e =>
    obs.nowUs - e.observedAtUs <= BOT_RULES.maxIntelAgeUs,
  ).sort((a, b) => sortBigint(a.id, b.id) || a.entityType.localeCompare(b.entityType));
  const deposits = obs.knownDeposits.filter(n => n.remaining > 0)
    .sort((a, b) => sortBigint(a.id, b.id));
  const wallet = obs.wallet ?? { iron: obs.salvage, oil: 0, alloy: 0, isotope: 0 };
  const materials = (obs.knownMaterials ?? []).filter(n => n.remaining > 0)
    .sort((a, b) => sortBigint(a.id, b.id));
  // A first optional engine/hull is a meaningful goal, not a mandatory tech
  // gate. Other ship production may continue entirely on Iron.
  const wantedMaterial = {
    oil: wallet.oil < SHIP_REFIT_RULES.high_output_engine.cost.oil,
    alloy: wallet.alloy < SHIP_REFIT_RULES.reinforced_hull.cost.alloy,
  };
  const yards = obs.structures.filter(s => s.kind === 'shipyard' && s.complete && s.connected)
    .sort((a, b) => sortBigint(a.id, b.id));
  const placement = createPlacementStrategy(obs.structures, liveEnemies, [...deposits, ...materials]);
  const economyScout = ships.find(s=>s.kind==='scout');
  const preparingRefits = wallet.oil > 0 || wallet.alloy > 0;
  const goal = constructionGoal(obs.structures,preparingRefits,difficulty);
  let queued = yards.reduce((n,y)=>n+y.queueLength,0);
  const canAdd = (): boolean => intents.length < rule.maxOrders;
  const emit = (intent: BotIntent, shipId?: bigint): void => {
    if (!canAdd()) return;
    intents.push(intent);
    if (shipId !== undefined) usedShips.add(shipId);
  };

  // Recover one valuable hull before optional combat. Inbound damaged
  // vessels are not reassigned by local pursuit or economic orders.
  const recovery=obs.recovery;
  if(recovery && canAdd() && !usedShips.has(recovery.shipId) &&
     ships.some(s=>s.id===recovery.shipId) &&
     Number.isSafeInteger(recovery.requestedHp)&&recovery.requestedHp>0&&
     Number.isSafeInteger(recovery.cost)&&recovery.cost>0&&recovery.cost<=wallet.iron){
    if(recovery.destination && validPosition(recovery.destination))
      emit({type:'move',shipId:recovery.shipId,destination:recovery.destination,purpose:'retreat'},recovery.shipId);
    else if(!recovery.destination)
      emit({type:'repair',shipId:recovery.shipId,workshopId:recovery.workshopId,
        requestedHp:recovery.requestedHp},recovery.shipId);
    reservedSalvage+=recovery.cost;
  }

  // Bounded reinforcement can replace a remote raid, but never a recovery
  // action or already committed defense. All commands use the same attack
  // dispatcher as a human right-click.
  if(difficulty!=='easy')for(const assignment of obs.defense?.assignments??[]){
    if(!canAdd())break;
    if(usedShips.has(assignment.shipId))continue;
    const ship=ships.find(s=>s.id===assignment.shipId&&s.kind!=='scout');
    const target=liveEnemies.find(e=>e.entityType==='ship'&&e.id===assignment.targetId);
    if(ship&&target&&!(ship.attackTarget?.targetType==='ship'&&ship.attackTarget.targetId===target.id))
      emit({type:'attack',shipId:ship.id,targetType:'ship',targetId:target.id},ship.id);
  }

  // Defense/attack actions: only living public hostiles from this match.
  for (const ship of ships) {
    if (!canAdd()) break;
    if (usedShips.has(ship.id)) continue;
    const weapon = COMBAT_RULES.weapons[ship.kind as WeaponKind];
    if (!weapon) continue;
    // Persistent combat owns chase, aim and fire. Do not spend a strategic
    // slot on an intent the authoritative adapter would discard.
    const active = ship.attackTarget;
    if (active && !active.stalled && liveEnemies.some(e =>
      e.id === active.targetId && e.entityType === active.targetType)) continue;
    // Do not immediately select the same unreachable target again.
    const alternatives = active?.stalled ? liveEnemies.filter(e =>
      e.id !== active.targetId || e.entityType !== active.targetType) : liveEnemies;
    const target = alternatives.filter(e => distance(ship.position, e.position) > 0 &&
      distance(ship.position, e.position) <=
      Math.min(weapon.range, weapon.vision) * rule.defenseRangeScale)
      .sort((a, b) => distance(ship.position, a.position) - distance(ship.position, b.position) ||
        sortBigint(a.id, b.id))[0];
    if (!target) {
      // Hard raids are assigned below to combat hulls, preserving the first
      // economy scout. All difficulties still respond to immediate threats.
      // Never send the economy scout on optional local pursuit.
      if (placement && (ship.id===economyScout?.id || difficulty==='hard')) continue;
      // A visible but out-of-range hostile is pursued through the same
      // persistent attack order as a human right-click (approach + engage).
      const approach = alternatives.filter(e => {
        const d = distance(ship.position, e.position);
        return d > Math.min(weapon.range, weapon.vision) * rule.defenseRangeScale &&
          d <= weapon.range * 3;
      }).sort((a, b) => distance(ship.position, a.position) - distance(ship.position, b.position) ||
        sortBigint(a.id, b.id))[0];
      if (approach) emit({
        type: 'attack', shipId: ship.id,
        targetType: approach.entityType, targetId: approach.id,
      }, ship.id);
      continue;
    }
    if (active) {
      emit({ type: 'attack', shipId: ship.id,
        targetType: target.entityType, targetId: target.id }, ship.id);
      continue;
    }
    const targetKey = target.entityType + ':' + target.id.toString();
    const desired = desiredBearing(ship.position, target.position);
    if (!turretAligned(ship.turretAngleDeg, desired)) {
      emit({ type: 'aim', shipId: ship.id, angleDeg: desired }, ship.id);
    } else if (!occupiedTargets.has(targetKey)) {
      emit({ type: 'fire', shipId: ship.id, targetType: target.entityType, targetId: target.id }, ship.id);
      occupiedTargets.add(targetKey);
    }
  }

  // Buy an affordable optional specialization before spending its Iron on
  // expansion. Candidates are built from the current owned, idle and
  // in-range Workshop snapshot and validated AGAIN by the server adapter.
  for (const candidate of [...(obs.legalRefits ?? [])].sort((a, b) =>
    sortBigint(a.shipId, b.shipId) || sortBigint(a.workshopId, b.workshopId) ||
    a.kind.localeCompare(b.kind))) {
    if (!canAdd()) break;
    if (usedShips.has(candidate.shipId)) continue;
    const recipe = SHIP_REFIT_RULES[candidate.kind].cost;
    if (!canAffordResources({ ...wallet, iron: wallet.iron - reservedSalvage }, recipe))
      continue;
    emit({ type: 'refit', ...candidate }, candidate.shipId);
    reservedSalvage += recipe.iron;
    break; // one refit per decision: no double spending on advanced stock
  }

  // Complete a refit before optional raids; otherwise dispatch one service
  // approach and retain enough Iron for its actual purchase.
  const approach = obs.refitApproach;
  if (canAdd() && approach && !usedShips.has(approach.shipId) &&
      !intents.some(i=>i.type==='refit')) {
    const ship=ships.find(s=>s.id===approach.shipId);
    const cost=SHIP_REFIT_RULES[approach.kind].cost;
    if(ship && !ship.attackTarget &&
      canAffordResources({...wallet,iron:wallet.iron-reservedSalvage},cost)){
      emit({type:'move',shipId:ship.id,destination:approach.destination,purpose:'refit'},ship.id);
      reservedSalvage+=cost.iron;
    }
  }

  // A hard picket can fight nearby contacts above, but remains at its
  // useful deposit instead of being reassigned to distant targets/harvest.
  const territory=obs.territory;
  if(difficulty==='hard'&&territory&&!usedShips.has(territory.shipId)){
    const ship=ships.find(s=>s.id===territory.shipId&&s.kind==='gunboat'&&!s.attackTarget);
    if(ship){
      if(!territory.destination)usedShips.add(ship.id);
      else if(!ship.busy&&canAdd()&&validPosition(territory.destination))
        emit({type:'move',shipId:ship.id,destination:territory.destination,purpose:'territory'},ship.id);
    }
  }

  // Combined-arms work uses the same per-faction order budget. Local
  // combat, recovery, service and the picket retain higher priority.
  const fleet=obs.fleet;
  if(difficulty==='hard'&&fleet&&yards.length&&
      !usedShips.has(fleet.escortId)&&!usedShips.has(fleet.siegeId)){
    const siege=ships.find(s=>s.id===fleet.siegeId&&s.kind==='siege');
    const escort=ships.find(s=>s.id===fleet.escortId&&s.kind==='gunboat');
    if(siege&&escort){
      if(fleet.kind==='rally'&&!siege.busy&&!siege.attackTarget){
        if(!fleet.destination&&escort.busy&&!escort.attackTarget){
          usedShips.add(siege.id);usedShips.add(escort.id);
        }else if(fleet.destination&&!escort.busy&&canAdd()&&validPosition(fleet.destination)){
          emit({type:'move',shipId:escort.id,destination:fleet.destination,purpose:'rally'},escort.id);
          usedShips.add(siege.id);
        }
      }else if(fleet.kind==='assault'&&!escort.busy&&!escort.attackTarget){
        const objective=liveEnemies.find(e=>e.entityType==='structure'&&e.id===fleet.objectiveId);
        const screen=liveEnemies.find(e=>e.entityType==='ship'&&e.id===fleet.screenTargetId);
        const siegeReady=fleet.siegeAlreadyAttacking?
          siege.attackTarget?.targetType==='structure'&&siege.attackTarget.targetId===fleet.objectiveId&&
          !siege.attackTarget.stalled:!siege.busy&&!siege.attackTarget;
        const needed=fleet.siegeAlreadyAttacking?1:2;
        if(objective&&siegeReady&&intents.length+needed<=rule.maxOrders){
          if(!fleet.siegeAlreadyAttacking)
            emit({type:'attack',shipId:siege.id,targetType:'structure',targetId:objective.id},siege.id);
          emit({type:'attack',shipId:escort.id,targetType:screen?'ship':'structure',
            targetId:screen?.id??objective.id},escort.id);
        }
      }
    }
  }

  // Hard: use persistent offensive orders beyond local weapon range. Raid
  // economic assets and exposed ships; keep at least the first scout working.
  if (difficulty === 'hard' && placement && yards.length &&
      ships.length >= STRATEGY_RULES.minimumRaidFleet) {
    const assignments=new Map<string,number>();
    const resourceValues=raidResourceValues(liveEnemies,[...deposits,...materials]);
    for(const ship of ships){
      const active=ship.attackTarget;
      if(active&&!active.stalled){
        const key=raidTargetKey(active.targetType,active.targetId);
        assignments.set(key,(assignments.get(key)??0)+1);
      }
    }
    for(const intent of intents)if(intent.type==='attack'){
      const key=raidTargetKey(intent.targetType,intent.targetId);
      assignments.set(key,(assignments.get(key)??0)+1);
    }
    for (const ship of ships) {
      if (!canAdd()) break;
      if (usedShips.has(ship.id) || (ship.busy && !ship.attackTarget?.stalled) ||
          ship.kind === 'scout') continue;
      const active = ship.attackTarget;
      const alternatives = active?.stalled ? liveEnemies.filter(e=>
        e.id!==active.targetId || e.entityType!==active.targetType) : liveEnemies;
      const target = chooseRaidTarget(ship, alternatives, [...deposits, ...materials],assignments,resourceValues);
      if (target) {
        emit({type:'attack',shipId:ship.id,targetType:target.entityType,targetId:target.id},ship.id);
        const key=raidTargetKey(target.entityType,target.id);
        assignments.set(key,(assignments.get(key)??0)+1);
      }
    }
  }

  // Finished the amount needed for a refit? Release a stale material task
  // instead of camping on Oil forever while Alloys go uncontested. This
  // consumes a normal strategic order; no free instantaneous reassignment.
  for (const ship of ships) {
    if (!canAdd()) break;
    if (usedShips.has(ship.id)) continue;
    if ((ship.harvestingMaterial === 'oil' && !wantedMaterial.oil) ||
        (ship.harvestingMaterial === 'alloy' && !wantedMaterial.alloy)) {
      emit({ type: 'release_material', shipId: ship.id }, ship.id);
    }
  }

  // Hybrid harvesting is deliberately a choice between Oil/Alloy and Iron.
  // When Iron is scarce, return to the original salvage economy so advanced
  // chasing cannot bankrupt every hull or prevent shipyards being built.
  for (const ship of ships) {
    if (!canAdd()) break;
    if (usedShips.has(ship.id) || ship.busy || ECONOMY_RULES.ships[ship.kind].harvestPerSecond === 0)
      continue;
    if (obs.salvage < CONSTRUCTION_RULES.definitions.shipyard.cost || materials.length === 0) continue;
    const goals = materials.filter(n =>
      (n.kind === 'oil' && wantedMaterial.oil) ||
      (n.kind === 'alloy' && wantedMaterial.alloy));
    if (!goals.length) continue;
    const targeted = goals.filter(n => !reservedMaterialNodes.has(n.id))
      .sort((a, b) => distance(ship.position, a.position) -
        distance(ship.position, b.position) || sortBigint(a.id, b.id))[0];
    if (!targeted) continue;
    reservedMaterialNodes.add(targeted.id);
    if (distance(ship.position, targeted.position) <= ECONOMY_RULES.harvestRangeCells) {
      emit({ type: 'harvest_material', shipId: ship.id,
        nodeId: targeted.id, kind: targeted.kind }, ship.id);
    } else {
      emit({ type: 'move', shipId: ship.id, destination: targeted.position }, ship.id);
    }
  }

  // Iron collection remains fully viable, and ships keep their weapons.
  for (const ship of ships) {
    if (!canAdd()) break;
    if (usedShips.has(ship.id) || ship.busy || ECONOMY_RULES.ships[ship.kind].harvestPerSecond === 0) continue;
    const nearest = deposits.slice().sort((a, b) =>
      distance(ship.position, a.position) - distance(ship.position, b.position) || sortBigint(a.id, b.id))[0];
    if (!nearest) continue;
    if (distance(ship.position, nearest.position) <= ECONOMY_RULES.harvestRangeCells) {
      emit({ type: 'harvest', shipId: ship.id, nodeId: nearest.id }, ship.id);
    } else {
      emit({ type: 'move', shipId: ship.id, destination: nearest.position }, ship.id);
    }
  }

  // Server-validated construction candidates only: no free-build AI cheats.
  // Count incomplete buildings toward expansion goals so a bot does not
  // queue duplicate shipyards/rigs while its first project is still building.
  const platformCount = obs.structures.filter(s=>s.kind==='platform').length;
  const preference: LegalBuildCandidate['kind'][] = goal ?
    (platformCount<STRATEGY_RULES.maxDefensePlatforms?[goal,'platform']:[goal]):[];
  for (const kind of preference) {
    if (!canAdd()) break;
    const cost = CONSTRUCTION_RULES.definitions[kind].cost;
    if (obs.salvage - reservedSalvage < cost) continue;
    // After essential infrastructure, leave enough iron for a combat hull.
    if (placement && goal==='cannon' && yards.length &&
        obs.salvage-reservedSalvage-cost<ECONOMY_RULES.ships.gunboat.cost) continue;
    const candidates = obs.legalBuildCandidates.filter(c => c.kind === kind &&
      (kind !== 'platform' || c.supports===goal) &&
      (kind !== 'cannon' || !placement || placement.usefulCannon({x:c.gridX,y:c.gridY})))
      .sort((a, b) => (placement ? placement.score(kind,{x:b.gridX,y:b.gridY}) -
        placement.score(kind,{x:a.gridX,y:a.gridY}) : 0) || a.gridY-b.gridY || a.gridX-b.gridX);
    if (candidates.length) {
      const candidate = placement ? candidates[0]! :
        candidates[stablePick(obs.seed, obs.slot, epoch, candidates.length)]!;
      emit({ type: 'build', kind, gridX: candidate.gridX, gridY: candidate.gridY });
      reservedSalvage += cost;
      break;
    }
  }

  // Queue only existing operational shipyards; pricing must be rechecked by DB.
  for (const yard of yards) {
    if (!canAdd()) break;
    if (yard.queueLength >= rule.queueLimit ||
        ships.length+queued>=STRATEGY_RULES.fleetCaps[difficulty]) continue;
    const siegeCount = ships.filter(s=>s.kind==='siege').length;
    const scoutCount=ships.filter(s=>s.kind==='scout').length;
    // Recover an economy ship first after losses. Pending work is counted
    // against fleet cap; only one replacement is queued while no scout lives.
    if (scoutCount<STRATEGY_RULES.economyScoutMinimum && queued>0) continue;
    const kind: ShipKind = scoutCount<STRATEGY_RULES.economyScoutMinimum ? 'scout' :
      rule.aggression >= 2 && ships.length >= 3 && siegeCount * 3 < ships.length ? 'siege' :
      rule.aggression >= 1 ? 'gunboat' : 'scout';
    if (obs.salvage - reservedSalvage < ECONOMY_RULES.ships[kind].cost) continue;
    emit({ type: 'enqueue', yardId: yard.id, shipKind: kind });
    reservedSalvage += ECONOMY_RULES.ships[kind].cost;
    queued++; // Pending orders emitted in this decision also count toward cap.
  }

  // Controlled exploration from authorized frontiers, never a hidden spawn.
  if (canAdd() && obs.explorationFrontiers.length) {
    const idle = ships.find(s => !s.busy && !usedShips.has(s.id));
    if (idle) {
      const options = [...obs.explorationFrontiers].sort((a,b) => a.y-b.y || a.x-b.x);
      const goal = options[stablePick(obs.seed, obs.slot, epoch, options.length)]!;
      emit({ type: 'move', shipId: idle.id, destination: goal }, idle.id);
    }
  }
  return { intents, nextDecisionUs: obs.nowUs + rule.intervalUs };
}
