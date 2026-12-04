import { expect, it } from "vitest";
import { ConnectionId, TimeDuration } from "spacetimedb";
import { createModuleTestHarness, TestAuth } from "spacetimedb/server/test-utils";
import spacetimedb, * as moduleExports from "./index";
import { registerPlayerProfileWithLimits } from "./player-profiles.ts";
import { ADMISSION_WINDOWS, utcWindowStart } from "./sim/admission-policy.ts";
import {
  hasReachedAccountCapacity,
  normalizePlayerHandle,
  PROFILE_ABUSE_LIMITS,
  PROFILE_RULES,
} from "./sim/profile-policy.ts";

const auth = (subject: string, conn: bigint) => TestAuth.fromJwtPayload(
  JSON.stringify({ iss: "https://profiles.test.invalid", sub: subject }), new ConnectionId(conn));

it("normalizes bounded ASCII handles, rejects controls, lookalikes and reserved names", () => {
  expect(normalizePlayerHandle("Fleet_42")).toBe("fleet_42");
  expect(normalizePlayerHandle("a".repeat(PROFILE_RULES.maxHandleLength))).toBe("a".repeat(PROFILE_RULES.maxHandleLength));
  for (const input of ["", "ab", "a".repeat(PROFILE_RULES.maxHandleLength + 1),
    "  fleet", "fleet ", "fleet\n", "f\u0000leet", "аlpha", "أسطول", "a-b", "1fleet",
    "Admin", "moderator_1", "sea_siege_test", "system", "BOT", "bot_123", "supportteam"])
    expect(normalizePlayerHandle(input), JSON.stringify(input)).toBeNull();
  expect(PROFILE_ABUSE_LIMITS.maxRegisteredAccounts).toBe(10_000);
  expect(hasReachedAccountCapacity(9_999n)).toBe(false);
  expect(hasReachedAccountCapacity(10_000n)).toBe(true);
  expect(hasReachedAccountCapacity(10_001n)).toBe(true);
});

it("registers one durable account per identity, is idempotent across connections and rejects collisions", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 4101n), reload = auth("alice", 4102n), bob = auth("bob", 4103n);
  const register = (who: typeof alice, handle: string) =>
    test.withReducerTx(who, ctx => moduleExports.registerPlayerProfile(ctx, { handle }));
  const mine = (who: typeof alice) => moduleExports.myPlayerAccount(test.viewContext(who));
  expect(mine(alice)).toEqual([]);
  expect(() => register(alice, "Admin")).toThrow("Invalid player handle");
  expect(() => register(TestAuth.internal(), "fleet_one")).toThrow("Player identity required");
  expect(test.db.admissionWindow.count()).toBe(0n);
  register(alice, "Fleet_One");
  const original = mine(alice);
  expect(original).toHaveLength(1);
  expect(original[0]?.handle).toBe("fleet_one");
  expect(test.db.admissionWindow.key.find("global:profile_register:hour")?.accepted).toBe(1);
  expect(test.db.admissionWindow.key.find("global:profile_register:day")?.accepted).toBe(1);
  register(reload, "FLEET_ONE");
  expect(mine(reload)).toEqual(original);
  expect(() => register(alice, "fleet_other")).toThrow("already registered");
  expect(() => register(bob, "fleet_one")).toThrow("unavailable");
  expect(test.db.playerAccount.count()).toBe(1n);
  expect(test.db.playerProfile.count()).toBe(1n);
  expect(test.db.admissionWindow.key.find("global:profile_register:hour")?.accepted).toBe(1);
  expect(test.db.admissionWindow.key.find("global:profile_register:day")?.accepted).toBe(1);
  expect(mine(bob)).toEqual([]);
  register(bob, "fleet_two");
  expect(mine(bob)[0]?.accountId).not.toBe(original[0]?.accountId);
  expect(mine(alice)).toEqual(original);
  expect(test.db.admissionWindow.key.find("global:profile_register:hour")?.accepted).toBe(2);
  expect(test.db.admissionWindow.key.find("global:profile_register:day")?.accepted).toBe(2);
});

it("returns only a bounded public projection for a registered caller", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 4201n), bob = auth("bob", 4202n), guest = auth("guest", 4203n);
  for (const [who, handle] of [[alice, "fleet_one"], [bob, "fleet_two"]] as const)
    test.withReducerTx(who, ctx => moduleExports.registerPlayerProfile(ctx, { handle }));
  const lookup = (who: typeof alice, handle: string) =>
    moduleExports.lookupPlayerProfile(test.procedureContext(who), { handle });
  const aliceAccount = moduleExports.myPlayerAccount(test.viewContext(alice))[0]!;
  expect(lookup(bob, "Fleet_One")).toEqual([{ accountId: aliceAccount.accountId, handle: "fleet_one" }]);
  expect(lookup(guest, "fleet_one")).toEqual([]);
  expect(lookup(TestAuth.internal(), "fleet_one")).toEqual([]);
  expect(lookup(bob, "missing_fleet")).toEqual([]);
  expect(lookup(bob, "fleet*")).toEqual([]);
  expect(moduleExports.myPlayerAccount(test.viewContext(guest))).toEqual([]);
});

it("pauses new account allocation without breaking an existing identity or guest match history", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const alice = auth("alice", 4301n), bob = auth("bob", 4302n), internal = TestAuth.internal();
  test.withReducerTx(alice, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "fleet_one" }));
  test.withReducerTx(bob, ctx => moduleExports.createMatch(ctx, { maxSlots: 2 }));
  const id = [...test.db.match.iter()][0]!.id;
  test.withReducerTx(bob, ctx => moduleExports.addBot(ctx, { matchId: id, difficulty: "normal" }));
  expect(test.db.playerAccount.count()).toBe(1n);
  const windowsBeforePause = [...test.db.admissionWindow.iter()];
  test.withReducerTx(internal, ctx => ctx.db.admissionControl.insert({ id: 0, paused: true }));
  test.withReducerTx(alice, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "fleet_one" }));
  expect(() => test.withReducerTx(bob, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "fleet_two" }))).toThrow("temporarily paused");
  expect(test.db.playerAccount.count()).toBe(1n);
  expect([...test.db.admissionWindow.iter()]).toEqual(windowsBeforePause);
  test.withReducerTx(bob, ctx => moduleExports.cancelLobby(ctx, { matchId: id }));
  expect(test.db.match.id.find(id)?.phase).toBe("cancelled");
  test.withReducerTx(internal, ctx => ctx.db.admissionControl.id.update({ id: 0, paused: false }));
  test.withReducerTx(bob, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "fleet_two" }));
  expect(test.db.playerAccount.count()).toBe(2n);
  expect([...test.db.matchMember.matchId.filter(id)]).toHaveLength(1);
});

it("enforces hourly/daily registration quotas, rolls back partial quota writes, and resets across UTC windows", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const internal = TestAuth.internal();
  const register = (who: ReturnType<typeof auth>, handle: string) =>
    test.withReducerTx(who, ctx => moduleExports.registerPlayerProfile(ctx, { handle }));

  for (let i = 0; i < PROFILE_ABUSE_LIMITS.maxRegistrationsPerUtcHour; i++) {
    register(auth(`reg-hour-${i}`, 4400n + BigInt(i)), `fleet_h${i}`);
  }
  expect(test.db.playerAccount.count()).toBe(BigInt(PROFILE_ABUSE_LIMITS.maxRegistrationsPerUtcHour));
  expect(test.db.admissionWindow.key.find("global:profile_register:hour")?.accepted)
    .toBe(PROFILE_ABUSE_LIMITS.maxRegistrationsPerUtcHour);
  expect(test.db.admissionWindow.key.find("global:profile_register:day")?.accepted)
    .toBe(PROFILE_ABUSE_LIMITS.maxRegistrationsPerUtcHour);

  // Hourly quota denies fresh registration with zero leaked rows, while collision still checks before quota
  // and existing accounts remain idempotent.
  expect(() => register(auth("reg-hour-overflow", 4499n), "fleet_h0")).toThrow("unavailable");
  expect(() => register(auth("reg-hour-overflow", 4499n), "fleet_overflow")).toThrow("Player registration rate limit reached");
  register(auth("reg-hour-0", 4498n), "FLEET_H0");
  expect(test.db.playerAccount.count()).toBe(BigInt(PROFILE_ABUSE_LIMITS.maxRegistrationsPerUtcHour));
  expect(test.db.playerProfile.count()).toBe(BigInt(PROFILE_ABUSE_LIMITS.maxRegistrationsPerUtcHour));
  expect(test.db.admissionWindow.count()).toBe(2n);

  // Next UTC hour resets the hourly window while carrying the daily counter forward.
  test.clock.advance(TimeDuration.fromMillis(60 * 60 * 1000));
  register(auth("reg-next-hour", 4500n), "fleet_next_hr");
  expect(test.db.admissionWindow.key.find("global:profile_register:hour")?.accepted).toBe(1);
  expect(test.db.admissionWindow.key.find("global:profile_register:day")?.accepted)
    .toBe(PROFILE_ABUSE_LIMITS.maxRegistrationsPerUtcHour + 1);

  // Saturate daily window while hourly window has room: daily denial must roll back the hourly increment.
  test.withReducerTx(internal, ctx => {
    const dayStart = utcWindowStart(ctx.timestamp.microsSinceUnixEpoch, ADMISSION_WINDOWS.dayUs);
    ctx.db.admissionWindow.key.update({
      key: "global:profile_register:day",
      windowStartUs: dayStart,
      accepted: PROFILE_ABUSE_LIMITS.maxRegistrationsPerUtcDay,
    });
  });
  const countBeforeDayCap = test.db.playerAccount.count();
  expect(() => register(auth("reg-day-overflow", 4501n), "fleet_day_cap")).toThrow("Player registration rate limit reached");
  expect(test.db.playerAccount.count()).toBe(countBeforeDayCap);
  expect(test.db.playerProfile.count()).toBe(countBeforeDayCap);
  expect(test.db.admissionWindow.key.find("global:profile_register:hour")?.accepted).toBe(1);
  expect(test.db.admissionWindow.key.find("global:profile_register:day")?.accepted)
    .toBe(PROFILE_ABUSE_LIMITS.maxRegistrationsPerUtcDay);
  // Idempotent re-registration still succeeds under exhausted daily quota.
  register(auth("reg-next-hour", 4502n), "FLEET_NEXT_HR");

  // Next UTC day resets both daily and hourly windows.
  test.clock.advance(TimeDuration.fromMillis(24 * 60 * 60 * 1000));
  register(auth("reg-next-day", 4503n), "fleet_next_day");
  expect(test.db.admissionWindow.key.find("global:profile_register:hour")?.accepted).toBe(1);
  expect(test.db.admissionWindow.key.find("global:profile_register:day")?.accepted).toBe(1);
});

it("enforces the global account capacity ceiling without consuming quotas or breaking idempotent re-registration", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const tightLimits = { ...PROFILE_ABUSE_LIMITS, maxRegisteredAccounts: 2 };
  const registerLimited = (who: ReturnType<typeof auth>, handle: string) =>
    test.withReducerTx(who, ctx => registerPlayerProfileWithLimits(ctx, handle, tightLimits));

  const a = auth("cap-a", 4601n), b = auth("cap-b", 4602n), c = auth("cap-c", 4603n);
  registerLimited(a, "cap_one");
  registerLimited(b, "cap_two");
  expect(test.db.playerAccount.count()).toBe(2n);

  // Collision check runs before capacity check and leaves quota untouched.
  expect(() => registerLimited(c, "cap_one")).toThrow("unavailable");
  // Fresh handle hits capacity ceiling before consuming hourly/daily windows.
  expect(() => registerLimited(c, "cap_three")).toThrow("Player registration capacity reached");
  expect(test.db.playerAccount.count()).toBe(2n);
  expect(test.db.playerProfile.count()).toBe(2n);
  expect(test.db.admissionWindow.key.find("global:profile_register:hour")?.accepted).toBe(2);
  expect(test.db.admissionWindow.key.find("global:profile_register:day")?.accepted).toBe(2);

  // Existing account remains idempotent at capacity.
  registerLimited(a, "CAP_ONE");
  expect(test.db.playerAccount.count()).toBe(2n);
});

it("enforces lookup pause, per-account and global hourly lookup quotas with rollback and UTC reset", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const internal = TestAuth.internal();
  const alice = auth("lookup-alice", 4701n), bob = auth("lookup-bob", 4702n);
  test.withReducerTx(alice, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "fleet_alice" }));
  test.withReducerTx(bob, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "fleet_bob" }));
  const aliceId = moduleExports.myPlayerAccount(test.viewContext(alice))[0]!.accountId;
  const bobId = moduleExports.myPlayerAccount(test.viewContext(bob))[0]!.accountId;
  const lookup = (who: typeof alice, handle: string) =>
    moduleExports.lookupPlayerProfile(test.procedureContext(who), { handle });

  // Invalid handles return [] before entering DB transaction / charging quotas.
  expect(lookup(alice, "admin")).toEqual([]);
  expect(lookup(alice, "bad*handle")).toEqual([]);
  expect(test.db.admissionWindow.key.find("global:profile_lookup:hour")).toBeNull();
  expect(test.db.admissionWindow.key.find(`account:profile_lookup:${aliceId}`)).toBeNull();

  // Per-account lookup limit counts both hits and misses.
  for (let i = 0; i < PROFILE_ABUSE_LIMITS.maxAccountLookupsPerUtcHour; i++) {
    const res = lookup(alice, i % 2 === 0 ? "fleet_bob" : "missing_handle");
    expect(res).toEqual(i % 2 === 0 ? [{ accountId: bobId, handle: "fleet_bob" }] : []);
  }
  expect(test.db.admissionWindow.key.find("global:profile_lookup:hour")?.accepted)
    .toBe(PROFILE_ABUSE_LIMITS.maxAccountLookupsPerUtcHour);
  expect(test.db.admissionWindow.key.find(`account:profile_lookup:${aliceId}`)?.accepted)
    .toBe(PROFILE_ABUSE_LIMITS.maxAccountLookupsPerUtcHour);

  // Exceeding per-account quota must abort the transaction and roll back the global increment.
  expect(() => lookup(alice, "fleet_bob")).toThrow("Profile lookup rate limit reached");
  expect(test.db.admissionWindow.key.find("global:profile_lookup:hour")?.accepted)
    .toBe(PROFILE_ABUSE_LIMITS.maxAccountLookupsPerUtcHour);
  expect(test.db.admissionWindow.key.find(`account:profile_lookup:${aliceId}`)?.accepted)
    .toBe(PROFILE_ABUSE_LIMITS.maxAccountLookupsPerUtcHour);

  // Another registered account can still perform lookups while alice is limited.
  expect(lookup(bob, "fleet_alice")).toEqual([{ accountId: aliceId, handle: "fleet_alice" }]);
  expect(test.db.admissionWindow.key.find("global:profile_lookup:hour")?.accepted)
    .toBe(PROFILE_ABUSE_LIMITS.maxAccountLookupsPerUtcHour + 1);
  expect(test.db.admissionWindow.key.find(`account:profile_lookup:${bobId}`)?.accepted).toBe(1);

  // Admission pause denies registered-caller lookup without mutating quota counters.
  const windowsBeforePause = [...test.db.admissionWindow.iter()];
  test.withReducerTx(internal, ctx => ctx.db.admissionControl.insert({ id: 0, paused: true }));
  expect(() => lookup(bob, "fleet_alice")).toThrow("Profile lookup is temporarily paused");
  expect([...test.db.admissionWindow.iter()]).toEqual(windowsBeforePause);
  // Invalid handle still short-circuits to [] without touching DB.
  expect(lookup(bob, "bad*handle")).toEqual([]);
  test.withReducerTx(internal, ctx => ctx.db.admissionControl.id.update({ id: 0, paused: false }));

  // Exhaust global lookup window -> bob is denied without incrementing bob's per-account counter.
  test.withReducerTx(internal, ctx => {
    const hourStart = utcWindowStart(ctx.timestamp.microsSinceUnixEpoch, ADMISSION_WINDOWS.hourUs);
    ctx.db.admissionWindow.key.update({
      key: "global:profile_lookup:hour",
      windowStartUs: hourStart,
      accepted: PROFILE_ABUSE_LIMITS.maxLookupsPerUtcHour,
    });
  });
  expect(() => lookup(bob, "fleet_alice")).toThrow("Profile lookup rate limit reached");
  expect(test.db.admissionWindow.key.find(`account:profile_lookup:${bobId}`)?.accepted).toBe(1);

  // Next UTC hour resets both global and per-account lookup windows.
  test.clock.advance(TimeDuration.fromMillis(60 * 60 * 1000));
  expect(lookup(alice, "fleet_bob")).toEqual([{ accountId: bobId, handle: "fleet_bob" }]);
  expect(test.db.admissionWindow.key.find("global:profile_lookup:hour")?.accepted).toBe(1);
  expect(test.db.admissionWindow.key.find(`account:profile_lookup:${aliceId}`)?.accepted).toBe(1);
});

it("creates zero admissionWindow rows under unregistered-guest lookup spam and protects against clock regression", () => {
  const test = createModuleTestHarness(spacetimedb, moduleExports);
  const internal = TestAuth.internal();
  const alice = auth("spam-alice", 4801n);
  test.withReducerTx(alice, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "fleet_target" }));
  const windowsAfterRegister = [...test.db.admissionWindow.iter()];

  for (let i = 0; i < 50; i++) {
    const guest = auth(`malicious-guest-${i}`, 4900n + BigInt(i));
    expect(moduleExports.lookupPlayerProfile(test.procedureContext(guest), { handle: "fleet_target" })).toEqual([]);
    expect(moduleExports.lookupPlayerProfile(test.procedureContext(guest), { handle: "missing_target" })).toEqual([]);
  }
  expect(moduleExports.lookupPlayerProfile(test.procedureContext(internal), { handle: "fleet_target" })).toEqual([]);
  // Even while paused, unregistered guests get [] with zero DB writes or existence leaks.
  test.withReducerTx(internal, ctx => ctx.db.admissionControl.insert({ id: 0, paused: true }));
  expect(moduleExports.lookupPlayerProfile(test.procedureContext(auth("paused-guest", 4999n)), { handle: "fleet_target" })).toEqual([]);
  expect([...test.db.admissionWindow.iter()]).toEqual(windowsAfterRegister);
  expect(test.db.admissionWindow.key.find("global:profile_lookup:hour")).toBeNull();
  test.withReducerTx(internal, ctx => ctx.db.admissionControl.id.update({ id: 0, paused: false }));

  // Clock-regression guard in shared consumeAdmissionWindow rolls back cleanly.
  test.withReducerTx(internal, ctx => {
    const futureHour = utcWindowStart(ctx.timestamp.microsSinceUnixEpoch, ADMISSION_WINDOWS.hourUs) + ADMISSION_WINDOWS.hourUs;
    ctx.db.admissionWindow.key.update({
      key: "global:profile_register:hour",
      windowStartUs: futureHour,
      accepted: 1,
    });
  });
  expect(() => test.withReducerTx(auth("clock-bob", 4802n), ctx => moduleExports.registerPlayerProfile(ctx, { handle: "fleet_clock" })))
    .toThrow("Admission clock moved backwards");
  expect(test.db.playerAccount.count()).toBe(1n);
});
