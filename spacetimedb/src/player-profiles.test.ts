import { expect, it } from "vitest";
import { ConnectionId } from "spacetimedb";
import { createModuleTestHarness, TestAuth } from "spacetimedb/server/test-utils";
import spacetimedb, * as moduleExports from "./index";
import { normalizePlayerHandle, PROFILE_RULES } from "./sim/profile-policy.ts";

const auth = (subject: string, conn: bigint) => TestAuth.fromJwtPayload(
  JSON.stringify({ iss: "https://profiles.test.invalid", sub: subject }), new ConnectionId(conn));

it("normalizes bounded ASCII handles, rejects controls, lookalikes and reserved names", () => {
  expect(normalizePlayerHandle("Fleet_42")).toBe("fleet_42");
  expect(normalizePlayerHandle("a".repeat(PROFILE_RULES.maxHandleLength))).toBe("a".repeat(PROFILE_RULES.maxHandleLength));
  for (const input of ["", "ab", "a".repeat(PROFILE_RULES.maxHandleLength + 1),
    "  fleet", "fleet ", "fleet\n", "f\u0000leet", "аlpha", "أسطول", "a-b", "1fleet",
    "Admin", "moderator_1", "sea_siege_test", "system", "BOT", "bot_123", "supportteam"])
    expect(normalizePlayerHandle(input), JSON.stringify(input)).toBeNull();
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
  register(alice, "Fleet_One");
  const original = mine(alice);
  expect(original).toHaveLength(1);
  expect(original[0]?.handle).toBe("fleet_one");
  register(reload, "FLEET_ONE");
  expect(mine(reload)).toEqual(original);
  expect(() => register(alice, "fleet_other")).toThrow("already registered");
  expect(() => register(bob, "fleet_one")).toThrow("unavailable");
  expect(test.db.playerAccount.count()).toBe(1n);
  expect(test.db.playerProfile.count()).toBe(1n);
  expect(mine(bob)).toEqual([]);
  register(bob, "fleet_two");
  expect(mine(bob)[0]?.accountId).not.toBe(original[0]?.accountId);
  expect(mine(alice)).toEqual(original);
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
  test.withReducerTx(internal, ctx => ctx.db.admissionControl.insert({ id: 0, paused: true }));
  test.withReducerTx(alice, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "fleet_one" }));
  expect(() => test.withReducerTx(bob, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "fleet_two" }))).toThrow("temporarily paused");
  expect(test.db.playerAccount.count()).toBe(1n);
  test.withReducerTx(bob, ctx => moduleExports.cancelLobby(ctx, { matchId: id }));
  expect(test.db.match.id.find(id)?.phase).toBe("cancelled");
  test.withReducerTx(internal, ctx => ctx.db.admissionControl.id.update({ id: 0, paused: false }));
  test.withReducerTx(bob, ctx => moduleExports.registerPlayerProfile(ctx, { handle: "fleet_two" }));
  expect(test.db.playerAccount.count()).toBe(2n);
  expect([...test.db.matchMember.matchId.filter(id)]).toHaveLength(1);
});
