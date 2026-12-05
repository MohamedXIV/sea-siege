import { expect, it } from "vitest";
import { ConnectionId, TimeDuration } from "spacetimedb";
import { createModuleTestHarness, TestAuth } from "spacetimedb/server/test-utils";
import spacetimedb, * as moduleExports from "./index";
import { ADMISSION_RULES, ADMISSION_WINDOWS, utcWindowStart } from "./sim/admission-policy.ts";
import { MATCH_RULES } from "./sim/match-outcome.ts";
import { MATCHMAKING_RULES } from "./sim/matchmaking-policy.ts";

const auth = (subject: string, conn: bigint) => TestAuth.fromJwtPayload(
  JSON.stringify({ iss: "https://matchmaking.test.invalid", sub: subject }), new ConnectionId(conn));

it("rejects ranked, invalid ranges, and internal callers with zero DB writes", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("mm-valid-alice", 6101n);
  expect(() => test.withReducerTx(TestAuth.internal(), ctx =>
    moduleExports.enqueueMatchmakingTicket(ctx, { mode: "casual", minSlots: 2, maxSlots: 2 }),
  )).toThrow("Player identity required");
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.enqueueMatchmakingTicket(ctx, { mode: "ranked", minSlots: 2, maxSlots: 2 }),
  )).toThrow("Ranked matchmaking is not enabled");
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.enqueueMatchmakingTicket(ctx, { mode: "custom", minSlots: 2, maxSlots: 2 }),
  )).toThrow("Unsupported matchmaking mode");
  for (const [minSlots, maxSlots] of [[1, 2], [2, 5], [4, 2]] as const) {
    expect(() => test.withReducerTx(alice, ctx =>
      moduleExports.enqueueMatchmakingTicket(ctx, { mode: "casual", minSlots, maxSlots }),
    )).toThrow("minSlots <= maxSlots");
  }
  expect(test.db.matchmakingTicket.count()).toBe(0n);
  expect(test.db.matchmakingTicketExpiry.count()).toBe(0n);
  expect(test.db.admissionWindow.count()).toBe(0n);
});

it("enforces mutual compatibility (2-2, 2-4, 3-4, incompatible ranges), idempotency, and distinct identities", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("mm-alice", 6201n), bob = auth("mm-bob", 6202n), carl = auth("mm-carl", 6203n);
  const enqueue = (who: typeof alice, minSlots: number, maxSlots: number) =>
    test.withReducerTx(who, ctx => moduleExports.enqueueMatchmakingTicket(ctx, { mode: "casual", minSlots, maxSlots }));
  const tickets = (who: typeof alice) => moduleExports.myMatchmakingTickets(test.viewContext(who));

  // Alice queues 3-4; idempotent retry with identical params creates no duplicate ticket or extra quota.
  enqueue(alice, 3, 4);
  const aliceFirst = tickets(alice);
  expect(aliceFirst).toHaveLength(1);
  expect(aliceFirst[0]?.status).toBe("queued");
  expect(aliceFirst[0]?.matchedMatchId).toBe(0n);
  expect("identity" in aliceFirst[0]!).toBe(false);
  enqueue(alice, 3, 4);
  expect(tickets(alice)).toEqual(aliceFirst);
  expect(test.db.admissionWindow.key.find("global:matchmaking_enqueue:hour")?.accepted).toBe(1);
  // Different params while active ticket exists must reject without mutating state.
  expect(() => enqueue(alice, 2, 2)).toThrow("already have an active matchmaking ticket");
  expect(test.db.admissionWindow.key.find("global:matchmaking_enqueue:hour")?.accepted).toBe(1);

  // Bob queues 2-2 (incompatible with Alice's 3-4) -> both remain queued.
  enqueue(bob, 2, 2);
  expect(tickets(alice)[0]?.status).toBe("queued");
  expect(tickets(bob)[0]?.status).toBe("queued");
  expect(test.db.match.count()).toBe(0n);

  // Carl queues 2-4 -> compatible with Bob (size 2), incompatible with Alice+Carl alone (size 2 < 3).
  enqueue(carl, 2, 4);
  expect(tickets(alice)[0]?.status).toBe("queued");
  expect(tickets(bob)[0]?.status).toBe("matched");
  expect(tickets(carl)[0]?.status).toBe("matched");
  const pairMatchId = tickets(bob)[0]!.matchedMatchId;
  expect(pairMatchId).toBeGreaterThan(0n);
  expect(tickets(carl)[0]!.matchedMatchId).toBe(pairMatchId);
  expect(test.db.match.id.find(pairMatchId)?.maxSlots).toBe(2);
  expect(test.db.match.id.find(pairMatchId)?.host.isEqual(test.viewContext(bob).sender)).toBe(true);
  // Matched tickets disarmed their expiry timers; Alice still has her one-shot timer.
  expect(test.db.matchmakingTicketExpiry.count()).toBe(1n);
  expect(test.db.matchmakingTicketExpiry.ticketId.find(tickets(alice)[0]!.id)).not.toBeNull();

  // Now Dave (3-4) and Eve (2-4) join Alice (3-4) -> forms 3-player pre-seated lobby!
  const dave = auth("mm-dave", 6204n), eve = auth("mm-eve", 6205n);
  enqueue(dave, 3, 4);
  expect(tickets(alice)[0]?.status).toBe("queued");
  expect(tickets(dave)[0]?.status).toBe("queued");
  enqueue(eve, 2, 4);
  const trioMatchId = tickets(alice)[0]!.matchedMatchId;
  expect(trioMatchId).toBeGreaterThan(0n);
  expect(trioMatchId).not.toBe(pairMatchId);
  expect(tickets(alice)[0]?.status).toBe("matched");
  expect(tickets(dave)[0]?.status).toBe("matched");
  expect(tickets(eve)[0]?.status).toBe("matched");
  expect(tickets(dave)[0]?.matchedMatchId).toBe(trioMatchId);
  expect(tickets(eve)[0]?.matchedMatchId).toBe(trioMatchId);
  expect(test.db.match.id.find(trioMatchId)?.maxSlots).toBe(3);
  expect(test.db.match.id.find(trioMatchId)?.host.isEqual(test.viewContext(alice).sender)).toBe(true);
  expect([...test.db.matchMember.matchId.filter(trioMatchId)]).toHaveLength(3);
  expect([...test.db.ship.matchId.filter(trioMatchId)]).toHaveLength(3);
  expect(test.db.matchmakingTicketExpiry.count()).toBe(0n);
  // Pre-seated full matchmade lobbies must not appear in public_lobbies.
  expect(moduleExports.publicLobbies(test.viewContext(auth("outsider", 6299n)))).toEqual([]);
});

it("enforces owner-only cancel, stale-timer expiry guard, and hard TTL expiry", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const internal = TestAuth.internal();
  const alice = auth("mm-cancel-alice", 6301n), bob = auth("mm-cancel-bob", 6302n);

  test.withReducerTx(alice, ctx =>
    moduleExports.enqueueMatchmakingTicket(ctx, { mode: "casual", minSlots: 2, maxSlots: 2 }),
  );
  const ticketId = moduleExports.myMatchmakingTickets(test.viewContext(alice))[0]!.id;
  const timer = test.db.matchmakingTicketExpiry.ticketId.find(ticketId)!;

  // Non-owner cannot cancel; premature expiry throws; non-internal expiry throws.
  expect(() => test.withReducerTx(bob, ctx => moduleExports.cancelMatchmakingTicket(ctx, { ticketId })))
    .toThrow("Matchmaking ticket unavailable");
  expect(() => test.withReducerTx(alice, ctx => moduleExports.expireMatchmakingTicket(ctx, { arg: timer })))
    .toThrow("internal-only");
  expect(() => test.withReducerTx(internal, ctx => moduleExports.expireMatchmakingTicket(ctx, { arg: timer })))
    .toThrow("deadline has not elapsed");

  // Owner cancel works even while admission is paused, disarms timer, and is idempotent.
  test.withReducerTx(internal, ctx => ctx.db.admissionControl.insert({ id: 0, paused: true }));
  test.withReducerTx(alice, ctx => moduleExports.cancelMatchmakingTicket(ctx, { ticketId }));
  expect(moduleExports.myMatchmakingTickets(test.viewContext(alice))[0]?.status).toBe("cancelled");
  expect(test.db.matchmakingTicketExpiry.count()).toBe(0n);
  test.withReducerTx(alice, ctx => moduleExports.cancelMatchmakingTicket(ctx, { ticketId }));
  // Stale timer firing after cancel is a clean no-op.
  test.clock.advance(TimeDuration.fromMillis(MATCHMAKING_RULES.ticketTtlMs));
  test.withReducerTx(internal, ctx => moduleExports.expireMatchmakingTicket(ctx, { arg: timer }));
  expect(moduleExports.myMatchmakingTickets(test.viewContext(alice))[0]?.status).toBe("cancelled");

  // Reopen admission, enqueue fresh ticket, and verify scheduled expiry after TTL.
  test.withReducerTx(internal, ctx => ctx.db.admissionControl.id.update({ id: 0, paused: false }));
  test.withReducerTx(alice, ctx =>
    moduleExports.enqueueMatchmakingTicket(ctx, { mode: "casual", minSlots: 2, maxSlots: 2 }),
  );
  const secondId = moduleExports.myMatchmakingTickets(test.viewContext(alice))[0]!.id;
  const secondTimer = test.db.matchmakingTicketExpiry.ticketId.find(secondId)!;
  test.clock.advance(TimeDuration.fromMillis(MATCHMAKING_RULES.ticketTtlMs));
  test.withReducerTx(internal, ctx => moduleExports.expireMatchmakingTicket(ctx, { arg: secondTimer }));
  expect(moduleExports.myMatchmakingTickets(test.viewContext(alice))[0]?.status).toBe("expired");
  expect(test.db.matchmakingTicketExpiry.count()).toBe(0n);
  // Cancel on expired ticket is idempotent and preserves "expired".
  test.withReducerTx(alice, ctx => moduleExports.cancelMatchmakingTicket(ctx, { ticketId: secondId }));
  expect(moduleExports.myMatchmakingTickets(test.viewContext(alice))[0]?.status).toBe("expired");
});

it("enforces admission pause, enqueue quota rollback, and keeps tickets queued if lobby capacity is full", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const internal = TestAuth.internal();
  const alice = auth("mm-adm-alice", 6401n), bob = auth("mm-adm-bob", 6402n);
  const bobHex = test.viewContext(bob).sender.toHexString();

  // Enqueue alice, then pause admission: alice retry is idempotent, bob enqueue is rejected with zero writes.
  test.withReducerTx(alice, ctx =>
    moduleExports.enqueueMatchmakingTicket(ctx, { mode: "casual", minSlots: 2, maxSlots: 2 }),
  );
  test.withReducerTx(internal, ctx => ctx.db.admissionControl.insert({ id: 0, paused: true }));
  test.withReducerTx(alice, ctx =>
    moduleExports.enqueueMatchmakingTicket(ctx, { mode: "casual", minSlots: 2, maxSlots: 2 }),
  );
  expect(() => test.withReducerTx(bob, ctx =>
    moduleExports.enqueueMatchmakingTicket(ctx, { mode: "casual", minSlots: 2, maxSlots: 2 }),
  )).toThrow("Matchmaking is temporarily paused");
  expect(test.db.matchmakingTicket.count()).toBe(1n);
  test.withReducerTx(internal, ctx => ctx.db.admissionControl.id.update({ id: 0, paused: false }));

  // Per-identity quota exhaustion rolls back global enqueue window cleanly.
  test.withReducerTx(internal, ctx => {
    const hourStart = utcWindowStart(ctx.timestamp.microsSinceUnixEpoch, ADMISSION_WINDOWS.hourUs);
    ctx.db.admissionWindow.insert({
      key: `identity:matchmaking_enqueue:${bobHex}`,
      windowStartUs: hourStart,
      accepted: MATCHMAKING_RULES.maxIdentityEnqueuesPerUtcHour,
    });
  });
  const globalBefore = test.db.admissionWindow.key.find("global:matchmaking_enqueue:hour")!.accepted;
  expect(() => test.withReducerTx(bob, ctx =>
    moduleExports.enqueueMatchmakingTicket(ctx, { mode: "casual", minSlots: 2, maxSlots: 2 }),
  )).toThrow("Your matchmaking rate limit is reached");
  expect(test.db.admissionWindow.key.find("global:matchmaking_enqueue:hour")!.accepted).toBe(globalBefore);
  expect(test.db.matchmakingTicket.count()).toBe(1n);

  // Reset bob's quota, but saturate alice's hosted lobby cap (3 open lobbies):
  // bob's enqueue succeeds cleanly and BOTH tickets remain "queued" without leaking create counters!
  test.withReducerTx(internal, ctx => {
    ctx.db.admissionWindow.key.delete(`identity:matchmaking_enqueue:${bobHex}`);
  });
  for (let i = 0; i < ADMISSION_RULES.maxHostedLobbies; i++) {
    test.withReducerTx(alice, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  }
  const createCountBefore = test.db.admissionWindow.key.find("global:create")!.accepted;
  test.withReducerTx(bob, ctx =>
    moduleExports.enqueueMatchmakingTicket(ctx, { mode: "casual", minSlots: 2, maxSlots: 2 }),
  );
  expect(moduleExports.myMatchmakingTickets(test.viewContext(alice))[0]?.status).toBe("queued");
  expect(moduleExports.myMatchmakingTickets(test.viewContext(bob))[0]?.status).toBe("queued");
  expect(test.db.admissionWindow.key.find("global:create")!.accepted).toBe(createCountBefore);
});

it("plays a matchmade pre-seated lobby end-to-end and records #73 pvp stats for registered participants", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("mm-e2e-alice", 6501n), bob = auth("mm-e2e-bob", 6502n);
  const aliceReload = auth("mm-e2e-alice", 6599n);

  test.withReducerTx(alice, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "mm_alpha" }));
  test.withReducerTx(bob, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "mm_beta" }));

  test.withReducerTx(alice, ctx =>
    moduleExports.enqueueMatchmakingTicket(ctx, { mode: "casual", minSlots: 2, maxSlots: 2 }),
  );
  test.withReducerTx(bob, ctx =>
    moduleExports.enqueueMatchmakingTicket(ctx, { mode: "casual", minSlots: 2, maxSlots: 2 }),
  );

  // Same identity across a new connection sees matched ticket + pre-seated match.
  const aliceTicket = moduleExports.myMatchmakingTickets(test.viewContext(aliceReload))[0]!;
  expect(aliceTicket.status).toBe("matched");
  const matchId = aliceTicket.matchedMatchId;
  expect(matchId).toBeGreaterThan(0n);
  // Matched ticket cannot be cancelled.
  expect(() => test.withReducerTx(alice, ctx =>
    moduleExports.cancelMatchmakingTicket(ctx, { ticketId: aliceTicket.id }),
  )).toThrow("already matched");

  // Host (oldest ticket = alice) starts the pre-seated lobby; finish at deadline -> #73 pvp stats recorded!
  test.withReducerTx(alice, ctx => moduleExports.startMatch(ctx, { matchId }));
  expect(test.db.match.id.find(matchId)?.phase).toBe("active");
  test.clock.advance(TimeDuration.fromMillis(MATCH_RULES.durationMs));
  const deadline = [...test.db.matchDeadline.matchId.filter(matchId)][0]!;
  test.withReducerTx(TestAuth.internal(), ctx => moduleExports.finishMatchAtDeadline(ctx, { arg: deadline }));
  expect(test.db.match.id.find(matchId)?.phase).toBe("finished");

  const aliceStats = moduleExports.myPlayerStats(test.viewContext(alice));
  const bobStats = moduleExports.myPlayerStats(test.viewContext(bob));
  expect(aliceStats).toHaveLength(1);
  expect(aliceStats[0]?.bucket).toBe("pvp");
  expect(aliceStats[0]?.matchesPlayed).toBe(1);
  expect(bobStats).toHaveLength(1);
  expect(bobStats[0]?.bucket).toBe("pvp");
  expect(bobStats[0]?.matchesPlayed).toBe(1);
  expect(moduleExports.myRecentMatchResults(test.viewContext(alice))[0]?.competitiveEligible).toBe(false);
  expect(moduleExports.myRecentMatchResults(test.viewContext(bob))[0]?.competitiveEligible).toBe(false);
});


it("retries compatible blocked tickets without a new arrival, rejects stale/external wake and drains timer",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const internal=TestAuth.internal(), alice=auth("retry-a",6701n), bob=auth("retry-b",6702n);
  const request={mode:"casual",minSlots:2,maxSlots:2};
  const enqueue=(who:typeof alice)=>test.withReducerTx(who,ctx=>moduleExports.enqueueMatchmakingTicket(ctx,request));
  const mine=(who:typeof alice)=>moduleExports.myMatchmakingTickets(test.viewContext(who))[0]!;
  for(let i=0;i<ADMISSION_RULES.maxHostedLobbies;i++)
    test.withReducerTx(alice,ctx=>moduleExports.createMatch(ctx,{maxSlots:2}));
  const old=[...test.db.match.iter()][0]!.id;
  enqueue(alice);
  expect(test.db.matchmakingRetry.count()).toBe(0n);
  enqueue(bob);
  expect(mine(alice).status).toBe("queued");
  const wake=test.db.matchmakingRetry.singleton.find(0)!;
  expect(wake).not.toBeNull();
  expect(()=>test.withReducerTx(alice,ctx=>moduleExports.retryMatchmaking(ctx,{arg:wake}))).toThrow("internal-only");
  expect(()=>test.withReducerTx(internal,ctx=>moduleExports.retryMatchmaking(ctx,{arg:wake}))).toThrow("deadline has not elapsed");
  test.withReducerTx(internal,ctx=>ctx.db.admissionControl.insert({id:0,paused:true}));
  test.clock.advance(TimeDuration.fromMillis(MATCHMAKING_RULES.retryDelayMs));
  test.withReducerTx(internal,ctx=>moduleExports.retryMatchmaking(ctx,{arg:wake}));
  const next=test.db.matchmakingRetry.singleton.find(0)!;
  expect(next.scheduledId).not.toBe(wake.scheduledId);
  expect(mine(alice).status).toBe("queued");
  test.withReducerTx(alice,ctx=>moduleExports.cancelLobby(ctx,{matchId:old}));
  test.withReducerTx(internal,ctx=>ctx.db.admissionControl.id.update({id:0,paused:false}));
  test.withReducerTx(internal,ctx=>moduleExports.retryMatchmaking(ctx,{arg:wake}));
  expect(test.db.matchmakingRetry.singleton.find(0)).toEqual(next);
  test.clock.advance(TimeDuration.fromMillis(MATCHMAKING_RULES.retryDelayMs));
  test.withReducerTx(internal,ctx=>moduleExports.retryMatchmaking(ctx,{arg:next}));
  expect(mine(alice).status).toBe("matched");
  expect(mine(bob).matchedMatchId).toBe(mine(alice).matchedMatchId);
  expect(test.db.matchOrigin.matchId.find(mine(alice).matchedMatchId)?.source).toBe("casual_matchmaking");
  expect(test.db.matchOrigin.matchId.find(old)?.source).toBe("manual");
  expect(test.db.matchmakingRetry.count()).toBe(0n);
  expect(test.db.matchmakingTicketExpiry.count()).toBe(0n);
});

it("deduplicates retries through assigned lobby and active match; releases only after terminal phase",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const internal=TestAuth.internal(), alice=auth("assign-a",6801n), bob=auth("assign-b",6802n), reload=auth("assign-a",6803n);
  const enqueue=(who:typeof alice,maxSlots=2)=>test.withReducerTx(who,ctx=>moduleExports.enqueueMatchmakingTicket(ctx,{mode:"casual",minSlots:2,maxSlots}));
  const mine=(who:typeof alice)=>moduleExports.myMatchmakingTickets(test.viewContext(who))[0]!;
  enqueue(alice);enqueue(bob);
  const first=mine(alice),quota=test.db.admissionWindow.key.find("global:matchmaking_enqueue:hour")!.accepted;
  enqueue(reload);enqueue(bob);
  expect(mine(reload)).toEqual(first);
  expect(()=>enqueue(alice,3)).toThrow("active matchmaking assignment");
  expect(test.db.matchmakingTicket.count()).toBe(2n);
  expect(test.db.admissionWindow.key.find("global:matchmaking_enqueue:hour")?.accepted).toBe(quota);
  test.withReducerTx(alice,ctx=>moduleExports.startMatch(ctx,{matchId:first.matchedMatchId}));
  enqueue(reload);
  expect(mine(alice)).toEqual(first);
  test.clock.advance(TimeDuration.fromMillis(MATCH_RULES.durationMs));
  const deadline=[...test.db.matchDeadline.matchId.filter(first.matchedMatchId)][0]!;
  test.withReducerTx(internal,ctx=>moduleExports.finishMatchAtDeadline(ctx,{arg:deadline}));
  enqueue(alice);enqueue(bob);
  const second=mine(alice);
  expect(second.matchedMatchId).not.toBe(first.matchedMatchId);
  test.withReducerTx(alice,ctx=>moduleExports.cancelLobby(ctx,{matchId:second.matchedMatchId}));
  enqueue(bob);
  expect(mine(bob).status).toBe("queued");
  expect(test.db.matchmakingTicket.count()).toBe(5n);
});

it("keeps recent ticket projection bounded without deleting the original ledger",()=>{
  const test=createModuleTestHarness(spacetimedb,moduleExports);
  const alice=auth("history-a",6901n);
  for(let i=0;i<MATCHMAKING_RULES.recentTicketsViewLimit+3;i++){
    test.withReducerTx(alice,ctx=>moduleExports.enqueueMatchmakingTicket(ctx,{mode:"casual",minSlots:2,maxSlots:2}));
    const id=moduleExports.myMatchmakingTickets(test.viewContext(alice))[0]!.id;
    test.withReducerTx(alice,ctx=>moduleExports.cancelMatchmakingTicket(ctx,{ticketId:id}));
  }
  const identity=test.viewContext(alice).sender;
  const all=[...test.db.matchmakingTicket.identity.filter(identity)];
  const recent=test.db.recentMatchmakingTickets.identity.find(identity)!;
  expect(all).toHaveLength(MATCHMAKING_RULES.recentTicketsViewLimit+3);
  expect(recent.ticketIds).toHaveLength(MATCHMAKING_RULES.recentTicketsViewLimit);
  expect(moduleExports.myMatchmakingTickets(test.viewContext(alice)).map(r=>r.id)).toEqual(recent.ticketIds);
  expect(test.db.matchmakingRetry.count()).toBe(0n);
  expect(test.db.matchmakingTicketExpiry.count()).toBe(0n);
});
