import { schema, table, t } from "spacetimedb/server";

/** Canonical match metadata is private; discovery and member history use separate views. */
export const match = table(
  { name: "match" },
  {
    id: t.u64().primaryKey().autoInc(),
    host: t.identity(),
    phase: t.string().index("btree"),
    maxSlots: t.u32(),
    winnerSlot: t.i32(), // -1 for draw/unresolved
    victoryReason: t.string(),
    winningScore5: t.u64(), // score units are fifths; 0 for non-timeout outcomes
    startedAtUs: t.i64(),
    endedAtUs: t.i64(),
    createdAt: t.timestamp(),
  },
);

export const matchMember = table(
  { name: "match_member" },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    identity: t.identity().index("btree"),
    slot: t.u32(),
    factionKey: t.string().index("btree"),
  },
);

/** One independent ledger for EVERY faction, human or AI. Never a fake Identity. */
export const factionState = table(
  { name: "faction_state" },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    slot: t.u32(),
    factionKey: t.string().index("btree"),
    controller: t.string(), // human | bot; writable only by server reducers
    salvage: t.u32(),
    totalSalvageGathered: t.u64(),
    eliminated: t.bool(),
  },
);

/** Private server-owned AI seats have NO SpacetimeDB client Identity. */
const botController = table(
  { name: "bot_controller" },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    factionKey: t.string().index("btree"),
    slot: t.u32(),
    difficulty: t.string(),
    seed: t.u32(),
    nextDecisionUs: t.i64(),
  },
);

export const ship = table(
  { name: "ship" },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    ownerSlot: t.u32(),
    factionKey: t.string().index("btree"),
    kind: t.string(),
    hp: t.u32(),
    radiusCells: t.f64(),
    x: t.f64(),
    y: t.f64(),
    velocityX: t.f64(),
    velocityY: t.f64(),
    hullAngleDeg: t.f64(),
    turretAngleDeg: t.f64(),
    lastFiredAtUs: t.i64(),
    targetX: t.f64(),
    targetY: t.f64(),
    revision: t.u64(),
    updatedAt: t.timestamp(),
  },
);


/**
 * Additive upgrade state; the original ship schema is unchanged so already
 * persisted matches do not require a destructive SpacetimeDB migration.
 * Refits are private to the owning human seat; effects remain authoritative.
 */
export const shipRefit = table(
  { name: "ship_refit" },
  {
    shipId: t.u64().primaryKey(),
    matchId: t.u64().index("btree"),
    reinforcedHull: t.bool(),
    highOutputEngine: t.bool(),
  },
);

/** Secret generation parameters: public match rows must NEVER expose the world seed. */
const worldConfig = table(
  { name: "world_config" },
  {
    matchId: t.u64().primaryKey(),
    seed: t.u32(),
    mapCells: t.u32(),
  },
);

/** True starting positions are server-owned; not exposed ahead of discovery. */
const worldSpawn = table(
  { name: "world_spawn" },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    slot: t.u32(),
    gridX: t.u32(),
    gridY: t.u32(),
  },
);

/** Static 16x16 terrain chunks, stored once per match; no per-tile DB rows. */
const worldChunk = table(
  { name: "world_chunk" },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    chunkX: t.u32(),
    chunkY: t.u32(),
    terrain: t.array(t.u8()),
  },
);

/** Mutable salvage deposits are separate from immutable chunk terrain. */
const salvageNode = table(
  { name: "salvage_node" },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    gridX: t.u32(),
    gridY: t.u32(),
    capacity: t.u32(),
    remaining: t.u32(),
    regenPerSec: t.u32(),
    contested: t.bool(),
  },
);


/**
 * Additive resource-economy migration: existing faction_state.salvage and
 * salvage_node remain authoritative for ordinary Iron/legacy Salvage. Older
 * matches continue working unmodified; new matches gain typed advanced nodes.
 * All three tables below are PRIVATE. Publish views, never raw tables.
 */
export const materialNode = table(
  { name: "material_node" },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    kind: t.string(), // oil | alloy | isotope
    gridX: t.u32(),
    gridY: t.u32(),
    capacity: t.u32(),
    remaining: t.u32(),
    regenPerSec: t.u32(),
    contested: t.bool(),
  },
);

export const materialBalance = table(
  { name: "material_balance" },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    ownerSlot: t.u32(),
    materialKey: t.string().unique(), // matchId:slot:kind
    kind: t.string(),
    amount: t.u32(),
    totalGathered: t.u64(),
  },
);

/** One advanced-material target per ship; ordinary Iron harvest stays intact. */
export const materialHarvestOrder = table(
  { name: "material_harvest_order" },
  {
    shipId: t.u64().primaryKey(),
    matchId: t.u64().index("btree"),
    nodeId: t.u64(),
    assignedAtUs: t.i64(),
  },
);

/** Each ship can harvest one server-authorized salvage node at a time. */
const harvestOrder = table(
  { name: "harvest_order" },
  {
    shipId: t.u64().primaryKey(),
    matchId: t.u64().index("btree"),
    nodeId: t.u64(),
    assignedAtUs: t.i64(),
  },
);

/** Per-yard FIFO production. An order is charged exactly once at enqueue. */
const productionOrder = table(
  { name: "production_order" },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    yardId: t.u64().index("btree"),
    ownerSlot: t.u32(),
    shipKind: t.string(),
    remainingUs: t.i64(),
    queuedAtUs: t.i64(),
    startedAtUs: t.i64(),
  },
);

/** One deterministic 1Hz economy timer for every active match. */
export const economySchedule = table(
  { name: "economy_schedule" },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    scheduledAt: t.scheduleAt(),
    lastTickAt: t.timestamp(),
    leftoverUs: t.u64(),
  },
);

/** Server-owned navigation route, not published to unauthorized players. */
const shipRoute = table(
  { name: "ship_route" },
  {
    shipId: t.u64().primaryKey(),
    matchId: t.u64().index("btree"),
    cellPath: t.array(t.u32()),
    cursor: t.u32(),
    revision: t.u64(),
    repathAfterUs: t.i64(), // Rate-limit expensive dynamic rerouting during congestion
  },
);

/**
 * Lazy per-match timer: a scheduled reducer is not an open websocket client.
 * There is no timer while a match is idle, and no timer per ship.
 */
export const motionSchedule = table(
  { name: "motion_schedule" },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    scheduledAt: t.scheduleAt(),
    lastTickAt: t.timestamp(),
  },
);


/** Owned physical structures; the surface and mounted layers may coexist. */
export const structure = table(
  { name: "structure" },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    ownerSlot: t.u32(),
    kind: t.string(),
    channel: t.string(),
    gridX: t.u32(),
    gridY: t.u32(),
    width: t.u32(),
    height: t.u32(),
    hp: t.u32(),
    lastFiredAtUs: t.i64(),
    turretAngleDeg: t.f64(),
    level: t.u32(),                // Workshop tier (other kinds remain level 1)
    upgradeRemainingUs: t.i64(),  // 0 when no upgrade is pending
    upgradeStartedAtUs: t.i64(),  // Server clock, prevents retroactive progress
    complete: t.bool(),
    connected: t.bool(),
    completeAtUs: t.i64(),
  },
);

/** One-shot construction completion; the authoritative deadline is server time. */
export const constructionSchedule = table(
  { name: "construction_schedule" },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    structureId: t.u64().index("btree"),
    scheduledAt: t.scheduleAt(),
  },
);


/** All projectile state stays private until identity-filtered FoW views exist. */
const projectile = table(
  { name: "projectile" },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    sourceFaction: t.u32(),
    sourceId: t.u64(),
    sourceType: t.string(),
    firedAtUs: t.i64(),
    x: t.f64(), y: t.f64(),
    vx: t.f64(), vy: t.f64(),
    damage: t.u32(), splash: t.f64(),
    structureMultiplier: t.f64(),
    remainingRange: t.f64(),
  },
);

/**
 * Short-lived authoritative impact locations for VFX. This is a PRIVATE
 * presentation event ledger; actual damage is still resolved from projectile
 * collision in advanceCombat. Match members see it through a scoped view.
 */
export const combatImpact = table(
  { name: "combat_impact" },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    projectileId: t.u64(),
    kind: t.string(), // "hit" | "splash"
    x: t.f64(),
    y: t.f64(),
    createdAtUs: t.i64(),
  },
);

/** One lazy timer per active combat match, never one per projectile. */
export const combatSchedule = table(
  { name: "combat_schedule" },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    scheduledAt: t.scheduleAt(),
    lastTickAt: t.timestamp(),
  },
);


/**
 * Persistent server-owned Attack Target order. The combat scheduler re-reads
 * the live target every tick, approaches when required, aims, and fires only
 * through the same weapon rules as a manual Fire command. One order per ship;
 * Move, Stop, Harvest or a new Attack replace it atomically.
 */
export const attackOrder = table(
  { name: "attack_order" },
  {
    shipId: t.u64().primaryKey(),
    matchId: t.u64().index("btree"),
    targetType: t.string(),
    targetId: t.u64(),
    issuedAtUs: t.i64(),
    /** Rate limit for chase re-pathing; never a client-controlled timestamp. */
    nextChaseAtUs: t.i64(),
  },
);

/** Ephemeral but persisted rotation intentions. No client-supplied transform updates. */
const turretAim = table(
  { name: "turret_aim" },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    sourceType: t.string(),
    sourceId: t.u64(),
    desiredAngleDeg: t.f64(),
  },
);


/**
 * Final match-only scoreboard snapshot. Private raw rows are projected to
 * authenticated participants, not publicly dumped with match metadata.
 * Additive storage retains compatibility with already completed matches.
 */
export const matchFinalStanding = table(
  { name: "match_final_standing" },
  {
    id: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    slot: t.u32(),
    controller: t.string(),
    eliminated: t.bool(),
    coreHp: t.u32(),
    structures: t.u32(),
    ships: t.u32(),
    ironGathered: t.u64(),
    advancedGathered: t.u64(),
    score5: t.u64(),
  },
);

/** Single one-shot, 12-minute match deadline; never one timer per player. */
export const matchDeadline = table(
  { name: "match_deadline" },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    scheduledAt: t.scheduleAt(),
    deadlineUs: t.i64(),
  },
);

/** One idle-expiry wake per lobby. Its unique match key bounds pending work. */
export const lobbyExpiry = table(
  { name: "lobby_expiry" },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    matchId: t.u64().unique(),
    scheduledAt: t.scheduleAt(),
    deadlineUs: t.i64(),
  },
);

/** Single bounded server-only strategy timer per match, never one per bot. */
export const botSchedule = table(
  { name: "bot_schedule" },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    matchId: t.u64().index("btree"),
    scheduledAt: t.scheduleAt(),
  },
);

/** Private durable maintenance progress; not a game result or player-facing view. */
export const retentionProgress = table(
  { name: "retention_progress" },
  {
    matchId: t.u64().primaryKey(),
    endedAtUs: t.i64(),
    phase: t.string(),
    status: t.string(), // queued | running | blocked | complete
    deletedRows: t.u64(),
    reason: t.string(),
    updatedAtUs: t.i64(),
  },
);

/** One future wake per newly terminal match. No periodic/global sweep. */
export const retentionSchedule = table(
  { name: "retention_schedule" },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    matchId: t.u64().unique(),
    dueAtUs: t.i64(),
    endedAtUs: t.i64(),
    scheduledAt: t.scheduleAt(),
  },
);

/** Private accepted-transition counters. Stable keys, one row per host plus
 * global hourly/daily counters. Never a client-writeable budget meter. */
export const admissionWindow = table(
  { name: "admission_window" },
  {
    key: t.string().primaryKey(),
    windowStartUs: t.i64(),
    accepted: t.u32(),
  },
);

/** Private operator switch. Only database-owner SQL may change it; no
 * client reducer, public view, first-caller bootstrap or shared secret. */
export const admissionControl = table(
  { name: "admission_control" },
  {
    id: t.u32().primaryKey(),
    paused: t.bool(),
  },
);

/** Private identity-to-account mapping. No credentials or provider secrets. */
export const playerAccount = table(
  { name: "player_account" },
  {
    id: t.u64().primaryKey().autoInc(),
    identity: t.identity().unique(),
    createdAt: t.timestamp(),
  },
);

/** Private canonical profile. Only explicit narrow projections expose it. */
export const playerProfile = table(
  { name: "player_profile" },
  {
    accountId: t.u64().primaryKey(),
    handle: t.string().unique(),
  },
);

/** Private immutable per-(match, account) finished match result ledger.
 * Server-only writes on authoritative finish; never deleted by runtime compaction. */
export const playerMatchResult = table(
  { name: "player_match_result" },
  {
    id: t.u64().primaryKey().autoInc(),
    resultKey: t.string().unique(),
    matchId: t.u64().index("btree"),
    accountId: t.u64().index("btree"),
    slot: t.u32(),
    matchKind: t.string(),
    competitiveEligible: t.bool(),
    outcome: t.string(),
    victoryReason: t.string(),
    humanCount: t.u32(),
    botCount: t.u32(),
    coreHp: t.u32(),
    structures: t.u32(),
    ships: t.u32(),
    ironGathered: t.u64(),
    advancedGathered: t.u64(),
    score5: t.u64(),
    endedAtUs: t.i64(),
  },
);

/** Private server-authoritative aggregated statistics per (accountId, bucket).
 * Derived monotonically from deduplicated player_match_result rows. */
export const playerStats = table(
  { name: "player_stats" },
  {
    statsKey: t.string().primaryKey(),
    accountId: t.u64().index("btree"),
    bucket: t.string(),
    matchesPlayed: t.u32(),
    wins: t.u32(),
    losses: t.u32(),
    draws: t.u32(),
    dominationWins: t.u32(),
    timeLimitWins: t.u32(),
    totalIronGathered: t.u64(),
    totalAdvancedGathered: t.u64(),
    bestScore5: t.u64(),
    lastMatchId: t.u64(),
    updatedAtUs: t.i64(),
  },
);

/** Private server-authoritative matchmaking tickets; never exposed globally. */
export const matchmakingTicket = table(
  { name: "matchmaking_ticket" },
  {
    id: t.u64().primaryKey().autoInc(),
    identity: t.identity().index("btree"),
    mode: t.string(),
    minSlots: t.u32(),
    maxSlots: t.u32(),
    status: t.string().index("btree"),
    matchedMatchId: t.u64(),
    createdAtUs: t.i64(),
    expiresAtUs: t.i64(),
  },
);

/** One-shot hard TTL expiry timer per queued ticket. Zero idle polling. */
export const matchmakingTicketExpiry = table(
  { name: "matchmaking_ticket_expiry" },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    ticketId: t.u64().unique(),
    deadlineUs: t.i64(),
    scheduledAt: t.scheduleAt(),
  },
);

/** Bounded recent ID projections, not replacements for canonical history. */
export const recentPlayerResults = table(
  { name: "recent_player_results" },
  { accountId: t.u64().primaryKey(), resultIds: t.array(t.u64()) },
);
export const recentMatchmakingTickets = table(
  { name: "recent_matchmaking_tickets" },
  { identity: t.identity().primaryKey(), ticketIds: t.array(t.u64()) },
);
/** At most one retry wake globally, armed only for compatible blocked work. */
export const matchmakingRetry = table(
  { name: "matchmaking_retry" },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    singleton: t.u32().unique(),
    deadlineUs: t.i64(),
    scheduledAt: t.scheduleAt(),
  },
);
/** Server-owned origin. Missing legacy origin never implies ranked. */
export const matchOrigin = table(
  { name: "match_origin" },
  { matchId: t.u64().primaryKey(), source: t.string() },
);

/** One canonical row per unordered account pair; directed requester is
 * retained after acceptance. Auto-inc generation protects stale actions. */
export const socialRelationship = table(
  { name: "social_relationship" },
  { id: t.u64().primaryKey().autoInc(), pairKey: t.string().unique(),
    requesterId: t.u64().index("btree"), recipientId: t.u64().index("btree"),
    state: t.string(), createdAtUs: t.i64(), updatedAtUs: t.i64() },
);
/** Independent owner-directed block. A reciprocal block is never overwritten
 * or exposed to the other account. No incoming-block scan. */
export const socialBlock = table(
  { name: "social_block" },
  { id: t.u64().primaryKey().autoInc(), directionKey: t.string().unique(),
    ownerId: t.u64().index("btree"), targetId: t.u64(), createdAtUs: t.i64() },
);

/** Explicit opt-in presence leases, one per actual connection. No public
 * session IDs, identity, last-seen times or connection counts. */
export const socialPresenceSession = table(
  { name: "social_presence_session" },
  { connectionKey: t.string().primaryKey(), accountId: t.u64().index("btree"),
    refreshedAtUs: t.i64(), expiresAtUs: t.i64() },
);
export const socialPresenceExpiry = table(
  { name: "social_presence_expiry" },
  { scheduledId: t.u64().primaryKey().autoInc(), connectionKey: t.string().unique(),
    dueAtUs: t.i64(), scheduledAt: t.scheduleAt() },
);

/** Private owner-provisioned pilot switch and moderator ACL. No bootstrap
 * or grant reducer; empty tables mean no chat and no moderator access. */
export const chatControl=table({name:"chat_control"},{id:t.u32().primaryKey(),enabled:t.bool()});
export const moderationOperator=table({name:"moderation_operator"},{identity:t.identity().primaryKey(),role:t.string()});
export const chatMute=table({name:"chat_mute"},{
  id:t.u64().primaryKey().autoInc(),directionKey:t.string().unique(),ownerId:t.u64().index("btree"),targetId:t.u64(),
});
export const chatMessage=table({name:"chat_message"},{
  id:t.u64().primaryKey().autoInc(),matchId:t.u64().index("btree"),accountId:t.u64(),
  nonceKey:t.string().unique(),handle:t.string(),body:t.string(),createdAtUs:t.i64(),expiresAtUs:t.i64(),
});
export const chatExpiry=table({name:"chat_expiry"},{
  scheduledId:t.u64().primaryKey().autoInc(),messageId:t.u64().unique(),dueAtUs:t.i64(),scheduledAt:t.scheduleAt(),
});
/** Evidence survives message pruning. Reports never automatically punish. */
export const chatReport=table({name:"chat_report"},{
  id:t.u64().primaryKey().autoInc(),reportKey:t.string().unique(),reporterId:t.u64().index("btree"),
  targetId:t.u64(),messageId:t.u64(),matchId:t.u64(),body:t.string(),handle:t.string(),
  messageAtUs:t.i64(),reportedAtUs:t.i64(),reason:t.string(),state:t.string().index("btree"),
  decision:t.string(),reviewedBy:t.string(),reviewedAtUs:t.i64(),
  revokedBy:t.string(),revokedAtUs:t.i64(),
});
/** Chat-only send restriction, not a game or authentication ban. Generation
 * is the exact reviewed report; expiration is evaluated at send time. */
export const chatSanction=table({name:"chat_sanction"},{
  accountId:t.u64().primaryKey(),reportId:t.u64(),kind:t.string(),untilUs:t.i64(),
});

/** Bounded recipient-only inbox. Event references, never user-authored text. */
export const socialNotification=table({name:"social_notification"},{
  id:t.u64().primaryKey().autoInc(),eventKey:t.string().unique(),recipientId:t.u64().index("btree"),
  actorId:t.u64(),kind:t.string(),sourceId:t.u64(),createdAtUs:t.i64(),read:t.bool(),
});
export const partyControl=table({name:"party_control"},{id:t.u32().primaryKey(),enabled:t.bool()});
export const socialParty=table({name:"social_party"},{
  id:t.u64().primaryKey().autoInc(),leaderId:t.u64(),revision:t.u32(),expiresAtUs:t.i64(),lastMatchId:t.u64(),
});
export const partyMember=table({name:"party_member"},{
  accountId:t.u64().primaryKey(),partyId:t.u64().index("btree"),joinedAtUs:t.i64(),readyRevision:t.u32(),
});
export const partyInvite=table({name:"party_invite"},{
  id:t.u64().primaryKey().autoInc(),pairKey:t.string().unique(),partyId:t.u64().index("btree"),
  recipientId:t.u64().index("btree"),inviterId:t.u64(),revision:t.u32(),expiresAtUs:t.i64(),
});
export const partyExpiry=table({name:"party_expiry"},{
  scheduledId:t.u64().primaryKey().autoInc(),partyId:t.u64().unique(),dueAtUs:t.i64(),scheduledAt:t.scheduleAt(),
});
export const partyInviteExpiry=table({name:"party_invite_expiry"},{
  scheduledId:t.u64().primaryKey().autoInc(),inviteId:t.u64().unique(),dueAtUs:t.i64(),scheduledAt:t.scheduleAt(),
});

/** Active bundle only. Per-member existing ticket rows are projections of
 * one indivisible party queue unit, never independently selectable. */
export const partyQueueBundle=table({name:"party_queue_bundle"},{
  partyId:t.u64().primaryKey(),revision:t.u32(),ticketIds:t.array(t.u64()),
});
export const partyQueueSeat=table({name:"party_queue_seat"},{
  ticketId:t.u64().primaryKey(),partyId:t.u64().index("btree"),
});

/** First observed elimination per faction, retained as result evidence.
 * Batch ordinal groups eliminations reconciled in the same combat invocation. */
export const factionElimination = table(
  { name: "faction_elimination" },
  {
    factionId: t.u64().primaryKey(),
    matchId: t.u64().index("btree"),
    slot: t.u32(),
    batch: t.u32(),
    observedAtUs: t.i64(),
  },
);

export const placementEntry = t.object("FactionPlacementEntry", {
  slot: t.u32(),
  rank: t.u32(),
});

/** Exactly one durable placement outcome per newly finished match.
 * Incomplete evidence is explicit; never invent legacy elimination order. */
export const matchPlacement = table(
  { name: "match_placement" },
  {
    matchId: t.u64().primaryKey(),
    version: t.string(),
    complete: t.bool(),
    reason: t.string(),
    entries: t.array(placementEntry),
  },
);

/** Immutable start roster; zero IDs represent absent member/account. */
const competitiveRosterEntry = t.object("CompetitiveRosterEntry", {
  factionId: t.u64(), slot: t.u32(), controller: t.string(),
  memberId: t.u64(), accountId: t.u64(),
});
export const competitiveStart = table(
  { name: "competitive_start" },
  {
    matchId: t.u64().primaryKey(), startedAtUs: t.i64(),
    origin: t.string(), policyVersion: t.string(), placementVersion: t.string(),
    seasonId: t.string(), algorithmVersion: t.string(),
    rosterValid: t.bool(), entries: t.array(competitiveRosterEntry),
  },
);
/** Terminal denial evidence, not permission to rate. */
export const competitiveAssessment = table(
  { name: "competitive_assessment" },
  { matchId: t.u64().primaryKey(), policyVersion: t.string(), eligible: t.bool(), reasons: t.array(t.string()) },
);

/** Candidate ledger storage only. No registered writer or enabled policy.
 * Unique match ID prevents re-rating in a different season/version. */
const ratingTransfer = t.object("RatingTransfer", {
  accountId: t.u64(), rank: t.u32(),
  before: t.i32(), delta: t.i32(), after: t.i32(),
  beforeMatches: t.u32(), afterMatches: t.u32(), previousMatchId: t.u64(),
});
export const ratingEvent = table(
  { name: "rating_event" },
  {
    matchId: t.u64().primaryKey(), scopeKey: t.string().index("btree"),
    seasonId: t.string(), algorithmVersion: t.string(),
    startedAtUs: t.i64(), endedAtUs: t.i64(), appliedAtUs: t.i64(),
    transfers: t.array(ratingTransfer),
  },
);
/** Mutable derived snapshot, never a client-submitted score. */
export const playerRating = table(
  { name: "player_rating" },
  {
    snapshotKey: t.string().primaryKey(), scopeKey: t.string().index("btree"),
    seasonId: t.string(), algorithmVersion: t.string(), accountId: t.u64(),
    rating: t.i32(), ratedMatches: t.u32(), lastMatchId: t.u64(),
    leaderboardQualified: t.bool(),
    orderKey: t.string().unique(),
    leaderboardScanKey: t.string().index("btree"),
  },
);

/** Isolated ranked integration storage. No registered writer or default
 * policy/verification rows. Verification fixtures are NOT an auth provider. */
export const rankedPilotPolicy = table(
  { name: "ranked_pilot_policy" },
  { id: t.u32().primaryKey(), seasonId: t.string(), policyVersion: t.string(),
    algorithmVersion: t.string(), phase: t.string(), startsAtUs: t.i64(), endsAtUs: t.i64() },
);
export const rankedVerification = table(
  { name: "ranked_verification" },
  { accountId: t.u64().primaryKey(), identity: t.identity(), verified: t.bool() },
);
/** Only live queue rows; terminal assignment history lives in rankedAssignment. */
export const rankedQueueTicket = table(
  { name: "ranked_queue_ticket" },
  { id: t.u64().primaryKey().autoInc(), accountId: t.u64().unique(), identity: t.identity().unique(),
    scopeKey: t.string(), policyVersion: t.string(), rating: t.i32(),
    minSlots: t.u32(), maxSlots: t.u32(), createdAtUs: t.i64(), expiresAtUs: t.i64() },
);
const rankedAssignmentEntry = t.object("RankedAssignmentEntry", {
  accountId: t.u64(), ticketId: t.u64(), slot: t.u32(), memberId: t.u64(), factionId: t.u64(),
  minSlots: t.u32(), maxSlots: t.u32(), rating: t.i32(),
});
export const rankedAssignment = table(
  { name: "ranked_assignment" },
  { matchId: t.u64().primaryKey(), seasonId: t.string(), scopeKey: t.string(),
    policyVersion: t.string(), algorithmVersion: t.string(), assignedAtUs: t.i64(),
    disposition: t.string(), entries: t.array(rankedAssignmentEntry) },
);
/** Account-wide, not season-specific. No time-based unlock. */
export const rankedAccountLock = table(
  { name: "ranked_account_lock" },
  { accountId: t.u64().primaryKey(), matchId: t.u64().index("btree"), ticketId: t.u64() },
);

/** Separate new-version candidate evidence. Never grants authority to the
 * permanently disabled competitive-evidence-v1 record. */
export const rankedStartCandidate = table(
  { name: "ranked_start_candidate" },
  { matchId: t.u64().primaryKey(), assignedAtUs: t.i64(), startedAtUs: t.i64(),
    seasonId: t.string(), scopeKey: t.string(), policyVersion: t.string(),
    algorithmVersion: t.string(), placementVersion: t.string(),
    entries: t.array(rankedAssignmentEntry) },
);
const rankedOutboxPlacement = t.object("RankedOutboxPlacement", { accountId: t.u64(), rank: t.u32() });
/** Frozen input and mutable delivery metadata. Internal event-driven wakes;
 * no public ranked admission. Terminal rows retain a non-due sentinel. */
export const rankedRatingOutbox = table(
  { name: "ranked_rating_outbox" },
  { matchId: t.u64().primaryKey(), seasonId: t.string(), scopeKey: t.string(),
    policyVersion: t.string(), algorithmVersion: t.string(), assignedAtUs: t.i64(),
    startedAtUs: t.i64(), endedAtUs: t.i64(), placements: t.array(rankedOutboxPlacement),
    state: t.string(), attempts: t.u32(), generation: t.u32(),
    dueAtUs: t.i64().index("btree"), reason: t.string() },
);

/** Event-driven candidate wakes; no periodic sweep or public enrollment. */
export const rankedQueueWake = table(
  { name: "ranked_queue_wake" },
  { scheduledId: t.u64().primaryKey().autoInc(), singleton: t.u32().unique(),
    dueAtUs: t.i64(), scheduledAt: t.scheduleAt() },
);
export const rankedSettlementWake = table(
  { name: "ranked_settlement_wake" },
  { scheduledId: t.u64().primaryKey().autoInc(), matchId: t.u64().unique(),
    dueAtUs: t.i64(), scheduledAt: t.scheduleAt() },
);
export const rankedApplyWake = table(
  { name: "ranked_apply_wake" },
  { scheduledId: t.u64().primaryKey().autoInc(), matchId: t.u64().unique(),
    generation: t.u32(), dueAtUs: t.i64(), scheduledAt: t.scheduleAt() },
);

const spacetimedb = schema({
  match, matchMember, factionState, botController, ship, shipRefit, shipRoute, motionSchedule,
  worldConfig, worldSpawn, worldChunk, salvageNode,
  materialNode, materialBalance, materialHarvestOrder,
  structure, constructionSchedule,
  harvestOrder, productionOrder, economySchedule, projectile, combatImpact, combatSchedule, turretAim,
  attackOrder, matchFinalStanding, matchDeadline, lobbyExpiry, botSchedule,
  retentionProgress, retentionSchedule, admissionWindow, admissionControl,
  playerAccount, playerProfile, playerMatchResult, playerStats,
  matchmakingTicket, matchmakingTicketExpiry, matchmakingRetry,
  recentPlayerResults, recentMatchmakingTickets, matchOrigin,
  socialRelationship, socialBlock, socialPresenceSession, socialPresenceExpiry,
  chatControl, moderationOperator, chatMute, chatMessage, chatExpiry, chatReport, chatSanction,
  socialNotification, partyControl, socialParty, partyMember, partyInvite, partyExpiry, partyInviteExpiry,
  partyQueueBundle, partyQueueSeat,
  factionElimination, matchPlacement, competitiveStart, competitiveAssessment,
  ratingEvent, playerRating,
  rankedPilotPolicy, rankedVerification, rankedQueueTicket, rankedAssignment, rankedAccountLock,
  rankedStartCandidate, rankedRatingOutbox,
  rankedQueueWake, rankedSettlementWake, rankedApplyWake,
});
export default spacetimedb;
