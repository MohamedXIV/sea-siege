import { ScheduleAt } from "spacetimedb";
import { SenderError, t, type ReducerCtx } from "spacetimedb/server";
import spacetimedb, { matchmakingTicketExpiry } from "./schema.ts";
import { ADMISSION_WINDOWS } from "./sim/admission-policy.ts";
import {
  MATCHMAKING_RULES,
  selectCompatibleMatchGroup,
  selectMyMatchmakingTickets,
  ticketExpiryDeadlineUs,
  validateMatchmakingRequest,
} from "./sim/matchmaking-policy.ts";
import {
  consumeAdmissionWindow,
  requireAdmissionOpen,
  tryAdmitMatchmakingLobby,
} from "./match-admission.ts";
import { createEngineMatch, seatHumanPlayer } from "./match-creation.ts";

type Ctx = ReducerCtx<typeof spacetimedb.schemaType>;

function disarmTicketExpiry(ctx: Ctx, ticketId: bigint): void {
  const timer = ctx.db.matchmakingTicketExpiry.ticketId.find(ticketId);
  if (timer) ctx.db.matchmakingTicketExpiry.scheduledId.delete(timer.scheduledId);
}

function expireTicketRow(
  ctx: Ctx,
  ticket: {
    id: bigint;
    identity: typeof ctx.sender;
    mode: string;
    minSlots: number;
    maxSlots: number;
    status: string;
    matchedMatchId: bigint;
    createdAtUs: bigint;
    expiresAtUs: bigint;
  },
): void {
  disarmTicketExpiry(ctx, ticket.id);
  ctx.db.matchmakingTicket.id.update({ ...ticket, status: "expired" });
}

/**
 * Single-transaction event-driven matching: scans active non-expired queued
 * tickets up to maxScanCandidates, picks a deterministic FIFO mutually
 * compatible group including targetTicketId, checks lobby admission without
 * throwing or leaking counters, and atomically creates a pre-seated lobby +
 * disarms all expiry timers + marks all group tickets matched.
 */
function tryFormMatch(ctx: Ctx, targetTicketId: bigint): void {
  const nowUs = ctx.timestamp.microsSinceUnixEpoch;
  const queuedRows = Array.from(ctx.db.matchmakingTicket.status.filter("queued"));
  const liveCandidates: Array<{
    row: (typeof queuedRows)[number];
    id: bigint;
    identityKey: string;
    mode: string;
    minSlots: number;
    maxSlots: number;
    createdAtUs: bigint;
  }> = [];

  for (const row of queuedRows) {
    if (nowUs >= row.expiresAtUs) {
      expireTicketRow(ctx, row);
      continue;
    }
    liveCandidates.push({
      row,
      id: row.id,
      identityKey: row.identity.toHexString(),
      mode: row.mode,
      minSlots: row.minSlots,
      maxSlots: row.maxSlots,
      createdAtUs: row.createdAtUs,
    });
  }

  const group = selectCompatibleMatchGroup(
    liveCandidates,
    targetTicketId,
    MATCHMAKING_RULES.maxScanCandidates,
  );
  if (!group) return;

  const hostIdentity = group[0]!.row.identity;
  if (!tryAdmitMatchmakingLobby(ctx, hostIdentity)) return;

  const matchId = createEngineMatch(ctx, group.length, hostIdentity);
  for (let slot = 1; slot < group.length; slot++) {
    seatHumanPlayer(ctx, matchId, group[slot]!.row.identity, slot);
  }
  for (const entry of group) {
    disarmTicketExpiry(ctx, entry.row.id);
    ctx.db.matchmakingTicket.id.update({
      ...entry.row,
      status: "matched",
      matchedMatchId: matchId,
    });
  }
}

/** Enqueues one active casual matchmaking ticket per identity with a hard
 * one-shot TTL timer (zero idle polling) and immediate event-driven matching. */
export const enqueueMatchmakingTicket = spacetimedb.reducer(
  { mode: t.string(), minSlots: t.u32(), maxSlots: t.u32() },
  (ctx, { mode, minSlots, maxSlots }) => {
    if (ctx.senderAuth.isInternal) throw new SenderError("Player identity required");
    const validated = validateMatchmakingRequest(mode, minSlots, maxSlots);
    if (!validated.ok) throw new SenderError(validated.reason);

    const nowUs = ctx.timestamp.microsSinceUnixEpoch;
    const callerTickets = Array.from(ctx.db.matchmakingTicket.identity.filter(ctx.sender));
    const overdueCallerTickets: typeof callerTickets = [];
    for (const existing of callerTickets) {
      if (existing.status !== "queued") continue;
      if (nowUs >= existing.expiresAtUs) {
        overdueCallerTickets.push(existing);
        continue;
      }
      if (
        existing.mode === validated.mode &&
        existing.minSlots === validated.minSlots &&
        existing.maxSlots === validated.maxSlots
      ) {
        return; // Idempotent retry bypasses pause and quotas.
      }
      throw new SenderError("You already have an active matchmaking ticket");
    }

    requireAdmissionOpen(ctx, "Matchmaking is temporarily paused; try again later");

    let activeQueued = 0;
    for (const row of ctx.db.matchmakingTicket.status.filter("queued")) {
      if (nowUs >= row.expiresAtUs) continue;
      activeQueued++;
      if (activeQueued >= MATCHMAKING_RULES.maxActiveQueuedTickets) {
        throw new SenderError("Matchmaking queue capacity reached; try again later");
      }
    }

    consumeAdmissionWindow(
      ctx,
      "global:matchmaking_enqueue:hour",
      ADMISSION_WINDOWS.hourUs,
      MATCHMAKING_RULES.maxEnqueuesPerUtcHour,
      "Matchmaking rate limit reached; try again later",
    );
    consumeAdmissionWindow(
      ctx,
      `identity:matchmaking_enqueue:${ctx.sender.toHexString()}`,
      ADMISSION_WINDOWS.hourUs,
      MATCHMAKING_RULES.maxIdentityEnqueuesPerUtcHour,
      "Your matchmaking rate limit is reached",
    );

    // Expire caller's stale overdue tickets only once the new enqueue is admitted.
    for (const stale of overdueCallerTickets) {
      expireTicketRow(ctx, stale);
    }

    const deadlineUs = ticketExpiryDeadlineUs(nowUs);
    const inserted = ctx.db.matchmakingTicket.insert({
      id: 0n,
      identity: ctx.sender,
      mode: validated.mode,
      minSlots: validated.minSlots,
      maxSlots: validated.maxSlots,
      status: "queued",
      matchedMatchId: 0n,
      createdAtUs: nowUs,
      expiresAtUs: deadlineUs,
    });
    ctx.db.matchmakingTicketExpiry.insert({
      scheduledId: 0n,
      ticketId: inserted.id,
      deadlineUs,
      scheduledAt: ScheduleAt.time(deadlineUs),
    });

    tryFormMatch(ctx, inserted.id);
  },
);

/** Owner-only ticket cancellation; idempotent for cancelled/expired tickets,
 * rejects matched tickets, and remains permitted while admission is paused. */
export const cancelMatchmakingTicket = spacetimedb.reducer(
  { ticketId: t.u64() },
  (ctx, { ticketId }) => {
    if (ctx.senderAuth.isInternal) throw new SenderError("Player identity required");
    const ticket = ctx.db.matchmakingTicket.id.find(ticketId);
    if (!ticket || !ticket.identity.isEqual(ctx.sender)) {
      throw new SenderError("Matchmaking ticket unavailable");
    }
    if (ticket.status === "cancelled" || ticket.status === "expired") return;
    if (ticket.status === "matched") throw new SenderError("Matchmaking ticket is already matched");
    disarmTicketExpiry(ctx, ticket.id);
    const status = ctx.timestamp.microsSinceUnixEpoch >= ticket.expiresAtUs ? "expired" : "cancelled";
    ctx.db.matchmakingTicket.id.update({ ...ticket, status });
  },
);

/** Internal one-shot hard TTL expiry reducer. Stale or premature timers no-op/throw. */
export const expireMatchmakingTicket = spacetimedb.reducer(
  { onSchedule: matchmakingTicketExpiry },
  { arg: matchmakingTicketExpiry.rowType },
  (ctx, { arg }) => {
    if (!ctx.senderAuth.isInternal) throw new Error("Matchmaking ticket expiry is internal-only");
    const timer = ctx.db.matchmakingTicketExpiry.scheduledId.find(arg.scheduledId);
    if (!timer || timer.ticketId !== arg.ticketId || timer.deadlineUs !== arg.deadlineUs) return;
    if (ctx.timestamp.microsSinceUnixEpoch < timer.deadlineUs) {
      throw new Error("Matchmaking ticket expiry deadline has not elapsed");
    }
    const ticket = ctx.db.matchmakingTicket.id.find(timer.ticketId);
    if (!ticket || ticket.status !== "queued") {
      disarmTicketExpiry(ctx, timer.ticketId);
      return;
    }
    expireTicketRow(ctx, ticket);
  },
);

const ownMatchmakingTicketRow = t.row("OwnMatchmakingTicket", {
  id: t.u64().primaryKey(),
  mode: t.string(),
  minSlots: t.u32(),
  maxSlots: t.u32(),
  status: t.string(),
  matchedMatchId: t.u64(),
  createdAtUs: t.i64(),
  expiresAtUs: t.i64(),
});

/** Caller-only matchmaking ticket snapshot: active queued ticket plus recent
 * terminal tickets (capped at 10, newest first). Exposes no raw Identity. */
export const myMatchmakingTickets = spacetimedb.view(
  { name: "my_matchmaking_tickets", public: true },
  t.array(ownMatchmakingTicketRow),
  ctx => {
    const mine = Array.from(ctx.db.matchmakingTicket.identity.filter(ctx.sender));
    return selectMyMatchmakingTickets(mine, MATCHMAKING_RULES.recentTicketsViewLimit).map(row => ({
      id: row.id,
      mode: row.mode,
      minSlots: row.minSlots,
      maxSlots: row.maxSlots,
      status: row.status,
      matchedMatchId: row.matchedMatchId,
      createdAtUs: row.createdAtUs,
      expiresAtUs: row.expiresAtUs,
    }));
  },
);
