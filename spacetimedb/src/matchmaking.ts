import { ScheduleAt } from "spacetimedb";
import { SenderError, t, type ReducerCtx } from "spacetimedb/server";
import spacetimedb, { matchmakingTicketExpiry, matchmakingRetry } from "./schema.ts";
import { ADMISSION_WINDOWS } from "./sim/admission-policy.ts";
import {
  MATCHMAKING_RULES,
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
import {selectWholeQueueUnits} from "./sim/party-matchmaking-policy.ts";
import {bundleTickets,endPartyBundle} from "./party-queue-bundle.ts";
import {partyMembers,bumpPartyRevision} from "./party-lifecycle.ts";
import {socialContactAllowed} from "./social-access.ts";
import {rankedMatchmakingBusy} from "./matchmaking-mode-guard.ts";

type Ctx = ReducerCtx<typeof spacetimedb.schemaType>;
const RETRY_SINGLETON = 0;

function disarmRetry(ctx: Ctx): void {
  const timer = ctx.db.matchmakingRetry.singleton.find(RETRY_SINGLETON);
  if (timer) ctx.db.matchmakingRetry.scheduledId.delete(timer.scheduledId);
}
function armRetry(ctx: Ctx): void {
  if (ctx.db.matchmakingRetry.singleton.find(RETRY_SINGLETON)) return;
  const deadlineUs = ctx.timestamp.microsSinceUnixEpoch + BigInt(MATCHMAKING_RULES.retryDelayMs) * 1000n;
  ctx.db.matchmakingRetry.insert({ scheduledId: 0n, singleton: RETRY_SINGLETON, deadlineUs, scheduledAt: ScheduleAt.time(deadlineUs) });
}
function stopRetryIfEmpty(ctx: Ctx): void {
  if (ctx.db.matchmakingTicket.status.filter("queued")[Symbol.iterator]().next().done) disarmRetry(ctx);
}
function rememberTicket(ctx: Ctx, ticketId: bigint): void {
  const old = ctx.db.recentMatchmakingTickets.identity.find(ctx.sender);
  const next = { identity: ctx.sender, ticketIds: [ticketId, ...(old?.ticketIds ?? [])].slice(0, MATCHMAKING_RULES.recentTicketsViewLimit) };
  if (old) ctx.db.recentMatchmakingTickets.identity.update(next);
  else ctx.db.recentMatchmakingTickets.insert(next);
}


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
  const link=ctx.db.partyQueueSeat.ticketId.find(ticket.id);
  if(link){
    endPartyBundle(ctx,link.partyId,"expired");
    if(ctx.db.socialParty.id.find(link.partyId))bumpPartyRevision(ctx,link.partyId);
    return;
  }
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
/** Bounded active player-row scan. Expiry uses a fresh lookup because one
 * bundle termination can invalidate multiple rows of the original snapshot. */
export function sweepQueuedTickets(ctx:Ctx){
  const rows=[];
  for(const row of ctx.db.matchmakingTicket.status.filter("queued")){
    if(rows.length>=MATCHMAKING_RULES.maxActiveQueuedTickets)throw Error("Matchmaking queue bound violated");
    rows.push(row);
  }
  const now=ctx.timestamp.microsSinceUnixEpoch;
  for(const row of rows){
    const current=ctx.db.matchmakingTicket.id.find(row.id);
    if(current?.status==="queued"&&current.expiresAtUs<=now)expireTicketRow(ctx,current);
  }
  return rows.filter(r=>ctx.db.matchmakingTicket.id.find(r.id)?.status==="queued");
}

/** One world per invocation. Whole unit DP preserves solo FIFO ordering;
 * never flatten before selection. */
export function tryFormMatch(ctx:Ctx,targetTicketId?:bigint):void{
  const rows=sweepQueuedTickets(ctx);
  type Row=(typeof rows)[number];
  type Unit={id:bigint;createdAtUs:bigint;minSlots:number;maxSlots:number;mode:string;size:number;partyId:bigint;rows:Row[]};
  const units:Unit[]=[],seenParties=new Set<bigint>(),identities=new Set<string>();
  for(const row of rows){
    if(ctx.db.matchmakingTicket.id.find(row.id)?.status!=="queued")continue;
    const link=ctx.db.partyQueueSeat.ticketId.find(row.id);
    if(!link){
      if(rankedMatchmakingBusy(ctx,row.identity)){
        disarmTicketExpiry(ctx,row.id);
        ctx.db.matchmakingTicket.id.update({...row,status:"cancelled"});continue;
      }
      units.push({...row,size:1,partyId:0n,rows:[row]});continue;
    }
    if(seenParties.has(link.partyId))continue;
    seenParties.add(link.partyId);
    const b=ctx.db.partyQueueBundle.partyId.find(link.partyId),p=ctx.db.socialParty.id.find(link.partyId);
    const tickets=bundleTickets(ctx,link.partyId);
    if(!b||!tickets)throw Error("Missing party bundle");
    const members=partyMembers(ctx,link.partyId);
    const valid=ctx.db.partyControl.id.find(0)?.enabled&&p&&p.revision===b.revision&&p.expiresAtUs>ctx.timestamp.microsSinceUnixEpoch&&
      members.length===tickets.length&&members.some(m=>m.accountId===p.leaderId)&&
      members.every(m=>m.readyRevision===p.revision&&
        !!ctx.db.playerProfile.accountId.find(m.accountId)&&
        tickets.some(t=>ctx.db.playerAccount.id.find(m.accountId)?.identity.isEqual(t.identity))&&
        members.every(n=>socialContactAllowed(ctx,m.accountId,n.accountId)))&&
      tickets.every(t=>!rankedMatchmakingBusy(ctx,t.identity)&&t.mode===row.mode&&t.minSlots===row.minSlots&&t.maxSlots===row.maxSlots&&t.createdAtUs===row.createdAtUs&&t.expiresAtUs===row.expiresAtUs);
    if(!valid){
      endPartyBundle(ctx,link.partyId,"cancelled");if(p)bumpPartyRevision(ctx,p.id);
      continue;
    }
    units.push({id:tickets[0]!.id,createdAtUs:row.createdAtUs,minSlots:row.minSlots,maxSlots:row.maxSlots,mode:row.mode,size:tickets.length,partyId:link.partyId,rows:tickets});
  }
  units.sort((a,b)=>a.createdAtUs<b.createdAtUs?-1:a.createdAtUs>b.createdAtUs?1:a.id<b.id?-1:1);
  // Canonical enqueue/projection should guarantee this; fail closed if corrupt.
  for(const u of units)for(const r of u.rows){
    const key=r.identity.toHexString();
    if(identities.has(key))throw Error("Duplicate active matchmaking identity");
    identities.add(key);
  }
  const targetUnit=units.find(u=>u.rows.some(r=>r.id===targetTicketId));
  const targets=targetTicketId===undefined?units:targetUnit?[targetUnit]:[];
  let group:Unit[]|null=null,blocked=false;
  for(const target of targets){
    const candidate=selectWholeQueueUnits(units,target.id);
    if(!candidate)continue;
    if(!tryAdmitMatchmakingLobby(ctx,candidate[0]!.rows[0]!.identity)){blocked=true;continue;}
    group=candidate;break;
  }
  if(!group){
    if(blocked)armRetry(ctx);else if(targetTicketId===undefined)disarmRetry(ctx);
    stopRetryIfEmpty(ctx);return;
  }
  const seats=group.flatMap(u=>u.rows);
  const matchId=createEngineMatch(ctx,seats.length,seats[0]!.identity,"casual_matchmaking");
  for(let slot=1;slot<seats.length;slot++)seatHumanPlayer(ctx,matchId,seats[slot]!.identity,slot);
  for(const u of group){
    if(u.partyId!==0n){
      const p=ctx.db.socialParty.id.find(u.partyId)!;
      endPartyBundle(ctx,u.partyId,"matched",matchId);
      ctx.db.socialParty.id.update({...p,lastMatchId:matchId});
      bumpPartyRevision(ctx,u.partyId);
    }else{
      const row=u.rows[0]!;
      disarmTicketExpiry(ctx,row.id);
      ctx.db.matchmakingTicket.id.update({...row,status:"matched",matchedMatchId:matchId});
    }
  }
  if(identities.size-seats.length>=MATCHMAKING_RULES.minSlots)armRetry(ctx);else disarmRetry(ctx);
}

/** Internal one-shot retry, exact timer guard; no periodic idle work. */
export const retryMatchmaking = spacetimedb.reducer(
  { onSchedule: matchmakingRetry },
  { arg: matchmakingRetry.rowType },
  (ctx, { arg }) => {
    if (!ctx.senderAuth.isInternal) throw new Error("Matchmaking retry is internal-only");
    const timer = ctx.db.matchmakingRetry.scheduledId.find(arg.scheduledId);
    if (!timer || timer.singleton !== arg.singleton || timer.deadlineUs !== arg.deadlineUs) return;
    if (ctx.timestamp.microsSinceUnixEpoch < timer.deadlineUs) throw new Error("Matchmaking retry deadline has not elapsed");
    disarmRetry(ctx);
    tryFormMatch(ctx);
  },
);

/** Enqueues one active casual matchmaking ticket per identity with a hard
 * one-shot TTL timer (zero idle polling) and immediate event-driven matching. */
export const enqueueMatchmakingTicket = spacetimedb.reducer(
  { mode: t.string(), minSlots: t.u32(), maxSlots: t.u32() },
  (ctx, { mode, minSlots, maxSlots }) => {
    if (ctx.senderAuth.isInternal) throw new SenderError("Player identity required");
    const validated = validateMatchmakingRequest(mode, minSlots, maxSlots);
    if (!validated.ok) throw new SenderError(validated.reason);
    if(rankedMatchmakingBusy(ctx,ctx.sender))throw new SenderError("Ranked matchmaking is outstanding");

    const nowUs = ctx.timestamp.microsSinceUnixEpoch;
    const recent = ctx.db.recentMatchmakingTickets.identity.find(ctx.sender);
    const latestId = recent?.ticketIds[0];
    const latest = latestId === undefined ? null : ctx.db.matchmakingTicket.id.find(latestId);
    if (latest && !latest.identity.isEqual(ctx.sender)) throw new Error("Invalid ticket projection");
    if (recent && !latest) throw new Error("Missing latest matchmaking ticket");
    if (latest) {
      const same = latest.mode === validated.mode && latest.minSlots === validated.minSlots && latest.maxSlots === validated.maxSlots;
      if (latest.status === "queued" && nowUs < latest.expiresAtUs) {
        if(ctx.db.partyQueueSeat.ticketId.find(latest.id))throw new SenderError("You already have an active party matchmaking ticket");
        if (same) return; // No quota charge, existing retry timer handles blocked work.
        throw new SenderError("You already have an active matchmaking ticket");
      }
      if (latest.status === "matched") {
        const assigned = ctx.db.match.id.find(latest.matchedMatchId);
        if (!assigned) throw new Error("Missing assigned match");
        if (assigned.phase === "lobby" || assigned.phase === "active") {
          if (same) return; // Lost response/reconnect during live assignment.
          throw new SenderError("You already have an active matchmaking assignment");
        }
      }
    }

    requireAdmissionOpen(ctx, "Matchmaking is temporarily paused; try again later");

    // Hard bound on canonical queued rows, including overdue rows whose
    // scheduled callback has not run. Never accumulate an unbounded backlog.
    if(sweepQueuedTickets(ctx).length>=MATCHMAKING_RULES.maxActiveQueuedTickets)
      throw new SenderError("Matchmaking queue capacity reached; try again later");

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

    rememberTicket(ctx, inserted.id);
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
    const status = ctx.timestamp.microsSinceUnixEpoch >= ticket.expiresAtUs ? "expired" : "cancelled";
    const link=ctx.db.partyQueueSeat.ticketId.find(ticket.id);
    if(link){endPartyBundle(ctx,link.partyId,status);bumpPartyRevision(ctx,link.partyId);return;}
    disarmTicketExpiry(ctx, ticket.id);
    ctx.db.matchmakingTicket.id.update({ ...ticket, status });
    stopRetryIfEmpty(ctx);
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
    stopRetryIfEmpty(ctx);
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
    const ids = ctx.db.recentMatchmakingTickets.identity.find(ctx.sender)?.ticketIds ?? [];
    const mine = ids.slice(0, MATCHMAKING_RULES.recentTicketsViewLimit).flatMap(id => {
      const row = ctx.db.matchmakingTicket.id.find(id);
      return row && row.identity.isEqual(ctx.sender) ? [row] : [];
    });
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
