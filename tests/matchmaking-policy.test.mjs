import test from "node:test";
import assert from "node:assert/strict";
import {
  MATCHMAKING_RULES,
  selectCompatibleMatchGroup,
  selectMyMatchmakingTickets,
  ticketExpiryDeadlineUs,
  validateMatchmakingRequest,
} from "../spacetimedb/src/sim/matchmaking-policy.ts";

const cand = (id, identityKey, minSlots, maxSlots, createdAtUs, mode = "casual") => ({
  id: BigInt(id),
  identityKey,
  mode,
  minSlots,
  maxSlots,
  createdAtUs: BigInt(createdAtUs),
});

test("validates casual-only requests and 2-4 slot bounds; rejects ranked and invalid ranges", () => {
  assert.deepEqual(validateMatchmakingRequest("casual", 2, 2), { ok: true, mode: "casual", minSlots: 2, maxSlots: 2 });
  assert.deepEqual(validateMatchmakingRequest("casual", 2, 4), { ok: true, mode: "casual", minSlots: 2, maxSlots: 4 });
  assert.deepEqual(validateMatchmakingRequest("casual", 3, 4), { ok: true, mode: "casual", minSlots: 3, maxSlots: 4 });
  assert.deepEqual(validateMatchmakingRequest("casual", 4, 4), { ok: true, mode: "casual", minSlots: 4, maxSlots: 4 });

  const ranked = validateMatchmakingRequest("ranked", 2, 2);
  assert.equal(ranked.ok, false);
  assert.match(ranked.reason, /Ranked/i);

  for (const [mode, minSlots, maxSlots] of [
    ["", 2, 2],
    ["custom", 2, 4],
    ["casual", 1, 2],
    ["casual", 2, 5],
    ["casual", 2, 8],
    ["casual", 4, 2],
    ["casual", 2.5, 4],
  ]) {
    assert.equal(validateMatchmakingRequest(mode, minSlots, maxSlots).ok, false, `${mode}:${minSlots}-${maxSlots}`);
  }
});

test("computes bounded hard TTL deadline from server clock", () => {
  assert.equal(ticketExpiryDeadlineUs(0n), BigInt(MATCHMAKING_RULES.ticketTtlMs) * 1000n);
  assert.equal(ticketExpiryDeadlineUs(5_000_000n), 5_000_000n + 300_000_000n);
  assert.throws(() => ticketExpiryDeadlineUs(-1n), RangeError);
});

test("solves mutual compatibility deterministically for 2-2, 2-4, 3-4, and incompatible ranges", () => {
  // 2-2 + 2-2 matches immediately; oldest ticket is index 0 (host).
  const pair = selectCompatibleMatchGroup(
    [cand(2, "bob", 2, 2, 200), cand(1, "alice", 2, 2, 100)],
    2n,
  );
  assert.deepEqual(pair?.map(c => c.identityKey), ["alice", "bob"]);

  // Incompatible ranges: 2-2 and 3-4 must NOT match each other.
  assert.equal(
    selectCompatibleMatchGroup([cand(1, "alice", 2, 2, 100), cand(2, "bob", 3, 4, 200)], 2n),
    null,
  );

  // Two 3-4 tickets wait for a third compatible player (2-4) -> forms 3-player group!
  assert.equal(
    selectCompatibleMatchGroup([cand(1, "alice", 3, 4, 100), cand(2, "bob", 3, 4, 200)], 2n),
    null,
  );
  const trio = selectCompatibleMatchGroup(
    [cand(1, "alice", 3, 4, 100), cand(2, "bob", 3, 4, 200), cand(3, "charlie", 2, 4, 300)],
    3n,
  );
  assert.deepEqual(trio?.map(c => c.identityKey), ["alice", "bob", "charlie"]);

  // Mixed waiting pool: 3-4 (alice) + 2-2 (bob) + 2-4 (charlie) -> matches bob & charlie (2).
  const pairSkipping34 = selectCompatibleMatchGroup(
    [cand(1, "alice", 3, 4, 100), cand(2, "bob", 2, 2, 200), cand(3, "charlie", 2, 4, 300)],
    3n,
  );
  assert.deepEqual(pairSkipping34?.map(c => c.identityKey), ["bob", "charlie"]);

  // Distinct-identity guard: duplicate identity keys can never match themselves.
  assert.equal(
    selectCompatibleMatchGroup([cand(1, "alice", 2, 4, 100), cand(2, "alice", 2, 4, 200)], 2n),
    null,
  );

  // FIFO tie-breaking when timestamps are equal uses id ascending.
  const fifo = selectCompatibleMatchGroup(
    [cand(5, "eve", 2, 2, 100), cand(3, "carl", 2, 2, 100), cand(9, "dan", 2, 2, 100)],
    9n,
  );
  assert.deepEqual(fifo?.map(c => c.identityKey), ["carl", "dan"]);
});

test("prioritizes active queued ticket first and caps caller view at 10 recent tickets", () => {
  const rows = [
    ...Array.from({ length: 12 }, (_, i) => ({
      id: BigInt(i + 1),
      status: i % 2 === 0 ? "cancelled" : "matched",
      createdAtUs: BigInt((i + 1) * 1_000_000),
    })),
    { id: 100n, status: "queued", createdAtUs: 500_000n },
  ];
  const view = selectMyMatchmakingTickets(rows);
  assert.equal(view.length, MATCHMAKING_RULES.recentTicketsViewLimit);
  assert.equal(view[0].id, 100n);
  assert.equal(view[0].status, "queued");
  assert.equal(view[1].id, 12n);
  assert.equal(view[9].id, 4n);
});
