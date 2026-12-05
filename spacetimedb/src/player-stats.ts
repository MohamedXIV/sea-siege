import { t, type ReducerCtx } from "spacetimedb/server";
import spacetimedb from "./schema.ts";
import {
  applyResultToStats,
  classifyMatchKind,
  isCompetitiveEligible,
  playerMatchResultKey,
  playerStatsKey,
  resolveParticipantOutcome,
  selectRecentMatchResults,
  STATS_RULES,
  type MatchKind,
} from "./sim/stats-policy.ts";

type Ctx = ReducerCtx<typeof spacetimedb.schemaType>;

/** Keep only the newest result IDs in a private bounded read projection.
 * The canonical immutable result ledger is never truncated. */
export function rememberRecentMatchResult(ctx: Ctx, accountId: bigint, resultId: bigint): void {
  const old = ctx.db.recentPlayerResults.accountId.find(accountId);
  const ids = [...new Set([resultId, ...(old?.resultIds ?? []).slice(0, STATS_RULES.recentMatchResultsLimit)])];
  const rows = ids.flatMap(id => {
    const row = ctx.db.playerMatchResult.id.find(id);
    return row && row.accountId === accountId ? [row] : [];
  });
  const next = { accountId, resultIds: selectRecentMatchResults(rows).map(row=>row.id) };
  if (old) ctx.db.recentPlayerResults.accountId.update(next);
  else ctx.db.recentPlayerResults.insert(next);
}

/**
 * Server-only authoritative stats application invoked immediately after
 * matchFinalStanding persistence on a genuine "finished" transition.
 * Never exported as a client reducer; deduplicates by unique (matchId, accountId),
 * skips bot-only matches, unregistered guests, bots, and cancelled/expired lobbies,
 * and never performs retroactive backfill.
 */
export function recordAuthoritativeMatchResults(ctx: Ctx, matchId: bigint): void {
  if (!ctx.senderAuth.isInternal) throw new Error("Player statistics recording is internal-only");
  const match = ctx.db.match.id.find(matchId);
  if (!match || match.phase !== "finished") return;

  const factions = Array.from(ctx.db.factionState.matchId.filter(matchId));
  const standings = Array.from(ctx.db.matchFinalStanding.matchId.filter(matchId));
  if (standings.length === 0) return;

  const humanCount = factions.filter(row => row.controller === "human").length;
  const botCount = factions.filter(row => row.controller === "bot").length;
  const matchKind = classifyMatchKind(humanCount, botCount);
  if (matchKind === null) return;

  const competitiveEligible = isCompetitiveEligible(matchKind);
  const factionBySlot = new Map(factions.map(row => [row.slot, row]));
  const standingBySlot = new Map(standings.map(row => [row.slot, row]));
  const members = Array.from(ctx.db.matchMember.matchId.filter(matchId))
    .sort((a, b) => a.slot - b.slot);

  for (const member of members) {
    if (factionBySlot.get(member.slot)?.controller !== "human") continue;
    const account = ctx.db.playerAccount.identity.find(member.identity);
    if (!account) continue;
    const standing = standingBySlot.get(member.slot);
    if (!standing) continue;

    const resultKey = playerMatchResultKey(matchId, account.id);
    if (ctx.db.playerMatchResult.resultKey.find(resultKey)) continue;

    const outcome = resolveParticipantOutcome(member.slot, match.winnerSlot, match.victoryReason);
    const recorded = ctx.db.playerMatchResult.insert({
      id: 0n,
      resultKey,
      matchId,
      accountId: account.id,
      slot: member.slot,
      matchKind,
      competitiveEligible,
      outcome,
      victoryReason: match.victoryReason,
      humanCount,
      botCount,
      coreHp: standing.coreHp,
      structures: standing.structures,
      ships: standing.ships,
      ironGathered: standing.ironGathered,
      advancedGathered: standing.advancedGathered,
      score5: standing.score5,
      endedAtUs: match.endedAtUs,
    });

    rememberRecentMatchResult(ctx, account.id, recorded.id);
    const statsKey = playerStatsKey(account.id, matchKind);
    const existing = ctx.db.playerStats.statsKey.find(statsKey);
    const nextStats = applyResultToStats(
      existing ? { ...existing, bucket: existing.bucket as MatchKind } : null,
      {
        accountId: account.id,
        matchId,
        matchKind,
        outcome,
        victoryReason: match.victoryReason,
        ironGathered: standing.ironGathered,
        advancedGathered: standing.advancedGathered,
        score5: standing.score5,
        endedAtUs: match.endedAtUs,
      },
    );
    if (existing) ctx.db.playerStats.statsKey.update(nextStats);
    else ctx.db.playerStats.insert(nextStats);
  }
}

const ownPlayerStatsRow = t.row("OwnPlayerStats", {
  statsKey: t.string().primaryKey(),
  accountId: t.u64(),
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
});

/** Caller-only stats buckets (at most 3 rows: mixed, pvp, solo_bot).
 * Returns [] for unregistered guests; exposes no raw Identity. */
export const myPlayerStats = spacetimedb.view(
  { name: "my_player_stats", public: true },
  t.array(ownPlayerStatsRow),
  ctx => {
    const account = ctx.db.playerAccount.identity.find(ctx.sender);
    if (!account) return [];
    return Array.from(ctx.db.playerStats.accountId.filter(account.id))
      .sort((a, b) => (a.bucket < b.bucket ? -1 : a.bucket > b.bucket ? 1 : 0))
      .map(row => ({
        statsKey: row.statsKey,
        accountId: row.accountId,
        bucket: row.bucket,
        matchesPlayed: row.matchesPlayed,
        wins: row.wins,
        losses: row.losses,
        draws: row.draws,
        dominationWins: row.dominationWins,
        timeLimitWins: row.timeLimitWins,
        totalIronGathered: row.totalIronGathered,
        totalAdvancedGathered: row.totalAdvancedGathered,
        bestScore5: row.bestScore5,
        lastMatchId: row.lastMatchId,
        updatedAtUs: row.updatedAtUs,
      }));
  },
);

const ownMatchResultRow = t.row("OwnPlayerMatchResult", {
  id: t.u64().primaryKey(),
  resultKey: t.string(),
  matchId: t.u64(),
  accountId: t.u64(),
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
});

/** Caller-only recent finished match results, newest-first, capped at 20 rows.
 * Returns [] for unregistered guests; exposes no raw Identity. */
export const myRecentMatchResults = spacetimedb.view(
  { name: "my_recent_match_results", public: true },
  t.array(ownMatchResultRow),
  ctx => {
    const account = ctx.db.playerAccount.identity.find(ctx.sender);
    if (!account) return [];
    const ids = ctx.db.recentPlayerResults.accountId.find(account.id)?.resultIds ?? [];
    return ids.slice(0, STATS_RULES.recentMatchResultsLimit).flatMap(id => {
      const row = ctx.db.playerMatchResult.id.find(id);
      return row && row.accountId === account.id ? [row] : [];
    }).map(row => ({
      id: row.id,
      resultKey: row.resultKey,
      matchId: row.matchId,
      accountId: row.accountId,
      slot: row.slot,
      matchKind: row.matchKind,
      // No ranked mode yet. Older draft rows must not imply ranked eligibility.
      competitiveEligible: isCompetitiveEligible(row.matchKind as MatchKind),
      outcome: row.outcome,
      victoryReason: row.victoryReason,
      humanCount: row.humanCount,
      botCount: row.botCount,
      coreHp: row.coreHp,
      structures: row.structures,
      ships: row.ships,
      ironGathered: row.ironGathered,
      advancedGathered: row.advancedGathered,
      score5: row.score5,
      endedAtUs: row.endedAtUs,
    }));
  },
);
