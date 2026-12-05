import type { ReducerCtx } from "spacetimedb/server";
import type spacetimedb from "./schema.ts";
import { createEngineMatch, seatHumanPlayer } from "./match-creation.ts";
import { consumeAdmissionWindow, isAdmissionPaused, tryAdmitMatchmakingLobby } from "./match-admission.ts";
import { ADMISSION_WINDOWS } from "./sim/admission-policy.ts";
import { MATCHMAKING_RULES } from "./sim/matchmaking-policy.ts";
import { ratingSnapshotKey } from "./sim/rating-ledger-policy.ts";
import { planRankedAdmissionCandidate, RANKED_INTEGRATION_CANDIDATE, selectRankedQueueCandidate, type RankedAdmissionFacts, type RankedRequest } from "./sim/ranked-integration-candidate.ts";
import type { ExcludedPair } from "./sim/skill-matchmaking-candidate.ts";
import {casualMatchmakingBusy} from "./matchmaking-mode-guard.ts";

type Ctx = ReducerCtx<typeof spacetimedb.schemaType>;
const POLICY_SINGLETON = 0;

/** Unregistered candidate. No live entrypoint, scheduler or verification
 * writer. Callers must never expose fixture policy/verification to clients. */
function policy(ctx: Ctx): RankedAdmissionFacts["season"] {
  const row = ctx.db.rankedPilotPolicy.id.find(POLICY_SINGLETON);
  if (!row || (row.phase !== "open" && row.phase !== "draining" && row.phase !== "closed")) return null;
  return { id: row.seasonId, policyVersion: row.policyVersion, algorithmVersion: row.algorithmVersion,
    phase: row.phase, startsAtUs: row.startsAtUs, endsAtUs: row.endsAtUs === 0n ? null : row.endsAtUs };
}
function canonicalQueue(ctx: Ctx) {
  const rows = [];
  for (const row of ctx.db.rankedQueueTicket.iter()) {
    if (rows.length >= RANKED_INTEGRATION_CANDIDATE.maxQueuedTickets)
      throw new Error("Ranked queue capacity invariant violated");
    rows.push(row);
  }
  return rows;
}
function expireQueue(ctx: Ctx) {
  const now = ctx.timestamp.microsSinceUnixEpoch;
  return canonicalQueue(ctx).filter(row => {
    if (row.expiresAtUs > now) return true;
    ctx.db.rankedQueueTicket.id.delete(row.id);
    return false;
  });
}
function serverPlan(ctx: Ctx, request: RankedRequest, accountId: bigint, queuedCount: number) {
  const account = ctx.db.playerAccount.id.find(accountId);
  const verification = ctx.db.rankedVerification.accountId.find(accountId);
  const season = policy(ctx);
  return planRankedAdmissionCandidate(request, {
    nowUs: ctx.timestamp.microsSinceUnixEpoch, callerIdentityKey: account?.identity.toHexString() ?? "",
    // Only the adapter may call this; it binds the external sender on enqueue
    // and uses canonical account identities for internal revalidation.
    internalCaller: false, admissionOpen: !isAdmissionPaused(ctx), season,
    account: account ? { id: account.id, identityKey: account.identity.toHexString(),
      profileExists: !!ctx.db.playerProfile.accountId.find(accountId),
      verification: verification && verification.identity.isEqual(account.identity) ?
        (verification.verified ? "verified" : "unverified") : "unknown" } : null,
    outstandingMatchId: ctx.db.rankedAccountLock.accountId.find(accountId)?.matchId ?? null,
    hasQueuedTicket: false, queuedCount,
    ratingSnapshot: season && account ? ctx.db.playerRating.snapshotKey.find(ratingSnapshotKey(season.id, accountId)) ?? null : null,
  });
}

export function enqueueRankedCandidate(ctx: Ctx, request: RankedRequest) {
  const deny = (reason: string) => ({ kind: "denied" as const, reason });
  if (ctx.senderAuth.isInternal) return deny("player-identity-required");
  const account = ctx.db.playerAccount.identity.find(ctx.sender);
  if (!account) return deny("verified-account-required");
  if(casualMatchmakingBusy(ctx,account.identity))return deny("outstanding-casual-matchmaking");
  const rows = expireQueue(ctx);
  const lock = ctx.db.rankedAccountLock.accountId.find(account.id);
  if (lock) {
    const assignment = ctx.db.rankedAssignment.matchId.find(lock.matchId);
    const entry = assignment?.entries.find(e => e.accountId === account.id && e.ticketId === lock.ticketId);
    if (!assignment || !entry || assignment.disposition !== "outstanding") throw new Error("Invalid ranked lock");
    return entry.minSlots === request.minSlots && entry.maxSlots === request.maxSlots ?
      { kind: "assigned" as const, matchId: lock.matchId } : deny("outstanding-ranked-assignment");
  }
  const existing = ctx.db.rankedQueueTicket.accountId.find(account.id);
  if (existing) {
    if (!existing.identity.isEqual(ctx.sender)) throw new Error("Ranked ticket identity mismatch");
    return existing.minSlots === request.minSlots && existing.maxSlots === request.maxSlots ?
      { kind: "queued" as const, ticketId: existing.id } : deny("existing-ranked-ticket");
  }
  const plan = serverPlan(ctx, request, account.id, rows.length);
  if (!plan.ok) return deny(plan.reason);
  // Share existing accepted-enqueue quotas across modes, no double allowance.
  consumeAdmissionWindow(ctx, "global:matchmaking_enqueue:hour", ADMISSION_WINDOWS.hourUs,
    MATCHMAKING_RULES.maxEnqueuesPerUtcHour, "Matchmaking rate limit reached");
  consumeAdmissionWindow(ctx, "identity:matchmaking_enqueue:" + ctx.sender.toHexString(), ADMISSION_WINDOWS.hourUs,
    MATCHMAKING_RULES.maxIdentityEnqueuesPerUtcHour, "Your matchmaking rate limit is reached");
  const { scopeKey, rating, minSlots, maxSlots, createdAtUs, expiresAtUs } = plan.ticket;
  const row = ctx.db.rankedQueueTicket.insert({ id: 0n, accountId: account.id, identity: ctx.sender,
    policyVersion: plan.policyVersion, scopeKey, rating, minSlots, maxSlots, createdAtUs, expiresAtUs });
  return { kind: "queued" as const, ticketId: row.id };
}

/** Owner-scoped cancellation; stale ticket IDs cannot cancel a newer ticket.
 * Active assignments cannot be cancelled via a queue operation. */
export function cancelRankedCandidate(ctx: Ctx, ticketId: bigint): boolean {
  if (ctx.senderAuth.isInternal) return false;
  const account = ctx.db.playerAccount.identity.find(ctx.sender);
  const row = account && ctx.db.rankedQueueTicket.accountId.find(account.id);
  if (!row || row.id !== ticketId || !row.identity.isEqual(ctx.sender)) return false;
  ctx.db.rankedQueueTicket.id.delete(row.id);
  return true;
}

/** One exact complete search/assignment transaction. Exclusions are internal
 * fixture facts; real social/abuse derivation remains unimplemented. No
 * caller-provided ratings or assignment IDs. */
export function assignRankedCandidate(ctx: Ctx, excluded: readonly ExcludedPair[] = []) {
  if (!ctx.senderAuth.isInternal) throw new Error("Ranked assignment is internal-only");
  const rows = expireQueue(ctx);
  const season = policy(ctx);
  const now = ctx.timestamp.microsSinceUnixEpoch;
  if (!season || season.phase !== "open" || isAdmissionPaused(ctx))
    return { kind: "paused" as const };
  if (now < season.startsAtUs || (season.endsAtUs !== null && now >= season.endsAtUs))
    return { kind: "paused" as const };
  const candidates = rows.flatMap(row => {
    const account = ctx.db.playerAccount.id.find(row.accountId);
    const plan = serverPlan(ctx, row, row.accountId, 0);
    // A revoked/moved account, stale MMR, locked account or obsolete scope
    // must requeue under current facts; never silently match a stale ticket.
    if (!account || !account.identity.isEqual(row.identity) || casualMatchmakingBusy(ctx,row.identity) || !plan.ok ||
        plan.ticket.scopeKey !== row.scopeKey || plan.policyVersion !== row.policyVersion ||
        plan.ticket.rating !== row.rating) {
      ctx.db.rankedQueueTicket.id.delete(row.id);
      return [];
    }
    return [{ ...row, identityKey: row.identity.toHexString(), busy: false }];
  });
  const selected = selectRankedQueueCandidate(candidates, season.id, now, excluded);
  if (selected.kind === "waiting") return selected;
  const group = selected.group;
  const host = group[0]!.identity;
  if (!tryAdmitMatchmakingLobby(ctx, host)) return { kind: "capacity-blocked" as const };
  // Any failure from here must roll back world, quotas, tickets and locks.
  const matchId = createEngineMatch(ctx, group.length, host, "ranked_matchmaking");
  for (let slot = 1; slot < group.length; slot++) seatHumanPlayer(ctx, matchId, group[slot]!.identity, slot);
  const members = [...ctx.db.matchMember.matchId.filter(matchId)];
  const factions = [...ctx.db.factionState.matchId.filter(matchId)];
  const entries = group.map((row, slot) => {
    const member = members.find(m => m.slot === slot && m.identity.isEqual(row.identity));
    const faction = factions.find(f => f.slot === slot && f.controller === "human" && f.factionKey === member?.factionKey);
    if (!member || !faction) throw new Error("Invalid ranked seating");
    return { accountId: row.accountId, ticketId: row.id, slot, memberId: member.id, factionId: faction.id,
      minSlots: row.minSlots, maxSlots: row.maxSlots, rating: row.rating };
  });
  if (members.length !== group.length || factions.length !== group.length) throw new Error("Invalid ranked roster size");
  ctx.db.rankedAssignment.insert({ matchId, seasonId: season.id, scopeKey: group[0]!.scopeKey,
    policyVersion: season.policyVersion, algorithmVersion: season.algorithmVersion,
    assignedAtUs: now, disposition: "outstanding", entries });
  for (const entry of entries) {
    ctx.db.rankedAccountLock.insert({ accountId: entry.accountId, matchId, ticketId: entry.ticketId });
    ctx.db.rankedQueueTicket.id.delete(entry.ticketId);
  }
  return { kind: "assigned" as const, matchId, entries };
}
