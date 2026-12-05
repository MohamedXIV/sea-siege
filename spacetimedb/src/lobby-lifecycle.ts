import { ScheduleAt } from "spacetimedb";
import { t, SenderError, type ReducerCtx } from "spacetimedb/server";
import spacetimedb, { lobbyExpiry } from "./schema.ts";
import { lobbyExpiryDeadlineUs } from "./sim/lobby-policy.ts";
import { queueTerminalCompaction } from "./retention-scheduler.ts";
import { releaseCancelledRankedAssignment } from "./ranked-assignment-locks.ts";

type Ctx = ReducerCtx<typeof spacetimedb.schemaType>;

/** A delayed scheduler must not allow an already overdue lobby to start/join.
 * Legacy unscheduled lobbies are left untouched until meaningful activity or
 * explicit cancellation; no implicit destructive backfill. */
export function requireLobbyWithinDeadline(ctx: Ctx, matchId: bigint): void {
  const timer = ctx.db.lobbyExpiry.matchId.find(matchId);
  if (timer && ctx.timestamp.microsSinceUnixEpoch >= timer.deadlineUs)
    throw new SenderError("Lobby expired");
}

export function disarmLobbyExpiry(ctx: Ctx, matchId: bigint): void {
  const timer = ctx.db.lobbyExpiry.matchId.find(matchId);
  if (timer) ctx.db.lobbyExpiry.scheduledId.delete(timer.scheduledId);
}

/** Call only after a successful meaningful lobby mutation in the same reducer.
 * Replacement uses a new scheduledId, so a previously queued invocation cannot
 * consume the new timer or close a renewed lobby. */
export function renewLobbyExpiry(ctx: Ctx, matchId: bigint): void {
  disarmLobbyExpiry(ctx, matchId);
  const deadlineUs = lobbyExpiryDeadlineUs(ctx.timestamp.microsSinceUnixEpoch);
  ctx.db.lobbyExpiry.insert({
    scheduledId: 0n, matchId, deadlineUs, scheduledAt: ScheduleAt.time(deadlineUs),
  });
}

function closeLobby(ctx: Ctx, matchId: bigint, phase: "cancelled" | "expired"): void {
  const match = ctx.db.match.id.find(matchId);
  if (!match || match.phase !== "lobby") return;
  disarmLobbyExpiry(ctx, matchId);
  // Preserve identity and membership. Runtime snapshots remain for the
  // diagnostic grace; this is NOT a completed gameplay result.
  ctx.db.match.id.update({
    ...match, phase, endedAtUs: ctx.timestamp.microsSinceUnixEpoch,
  });
  if (ctx.db.matchOrigin.matchId.find(matchId)?.source === "ranked_matchmaking")
    releaseCancelledRankedAssignment(ctx, matchId);
  queueTerminalCompaction(ctx, matchId);
}

export const cancelLobby = spacetimedb.reducer(
  { matchId: t.u64() },
  (ctx, { matchId }) => {
    const match = ctx.db.match.id.find(matchId);
    if (!match || !match.host.isEqual(ctx.sender)) throw new SenderError("Lobby unavailable");
    if (match.phase === "cancelled" || match.phase === "expired") return;
    if (match.phase !== "lobby") throw new SenderError("Lobby unavailable");
    const timer = ctx.db.lobbyExpiry.matchId.find(matchId);
    closeLobby(ctx, matchId, timer && ctx.timestamp.microsSinceUnixEpoch >= timer.deadlineUs
      ? "expired" : "cancelled");
  },
);

export const expireLobby = spacetimedb.reducer(
  { onSchedule: lobbyExpiry },
  { arg: lobbyExpiry.rowType },
  (ctx, { arg }) => {
    if (!ctx.senderAuth.isInternal) throw new Error("Lobby expiry is internal-only");
    const timer = ctx.db.lobbyExpiry.scheduledId.find(arg.scheduledId);
    if (!timer || timer.matchId !== arg.matchId || timer.deadlineUs !== arg.deadlineUs) return;
    if (ctx.timestamp.microsSinceUnixEpoch < timer.deadlineUs)
      throw new Error("Lobby expiry deadline has not elapsed");
    const match = ctx.db.match.id.find(timer.matchId);
    if (!match || match.phase !== "lobby") {
      disarmLobbyExpiry(ctx, timer.matchId);
      return;
    }
    closeLobby(ctx, timer.matchId, "expired");
  },
);
