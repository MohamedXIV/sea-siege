# Matchmaking & Ticket Lifecycle — #72

Stacked directly on verified `#73` branch `feat/player-stats-match-results` (`ea8f2b5d2c211ba9fe59e066d15344de059ed274`, dependent draft PR #83; which stacks on `#71` `ce7bdedb3dfee89e1ee49d40e0a512f8b564fae0`, draft PR #82; which stacks on frozen `#69` `6a5f1d26a447a6022e1b9d6a0832bbdf865dca09`). This backend slice is casual human-only matchmaking (`2–4` public cap, no automatic bot fill, no ranked queue pending `#74`), not authorization to merge or deploy to Maincloud.

## Reference audit & Apache-2.0 provenance (Nakama v3.42.0, `69e3120d760e30f418a51f96a748bfdc7d8a794e`)

Clean-room behavioral and invariant summary derived from inspecting Heroic Labs Nakama `v3.42.0` at exact commit `69e3120d760e30f418a51f96a748bfdc7d8a794e` ([LICENSE](https://github.com/heroiclabs/nakama/blob/69e3120d760e30f418a51f96a748bfdc7d8a794e/LICENSE), Apache License 2.0). No Go source code was copied or translated; all code and tests below are native SpacetimeDB TypeScript.

- Inspected upstream files (`69e3120d760e30f418a51f96a748bfdc7d8a794e`):
  - [`server/matchmaker.go`](https://github.com/heroiclabs/nakama/blob/69e3120d760e30f418a51f96a748bfdc7d8a794e/server/matchmaker.go) (`NewLocalMatchmaker`, `Process`, `Add`, `RemoveSession`, `RemoveSessionAll`, `validateMatch`) — Note: `server/matchmaker_index.go` does not exist at `69e3120d760e30f418a51f96a748bfdc7d8a794e`; index types live in `server/matchmaker.go`.
  - [`server/matchmaker_process.go`](https://github.com/heroiclabs/nakama/blob/69e3120d760e30f418a51f96a748bfdc7d8a794e/server/matchmaker_process.go) (`processDefault`, `processOverride`, mutual min/max count validation, distinct-session guards)
  - [`server/pipeline_matchmaker.go`](https://github.com/heroiclabs/nakama/blob/69e3120d760e30f418a51f96a748bfdc7d8a794e/server/pipeline_matchmaker.go) (`matchmakerAdd`, `matchmakerRemove`, owner-only solo ticket removal, count bounds validation)
  - [`server/matchmaker_test.go`](https://github.com/heroiclabs/nakama/blob/69e3120d760e30f418a51f96a748bfdc7d8a794e/server/matchmaker_test.go) (`TestMatchmakerAddOnly`, `TestMatchmakerAddAndRemove`, `TestMatchmakerAddRemoveRepeated`, `TestMatchmakerAddRemoveNotMatch`, `TestMatchmakerRequireMutualMatch`, `TestMatchmakerAddAndMatchAuthoritative`)
- **Critical SpacetimeDB-native improvements over upstream edge cases**:
  1. **Eliminates Nakama's two-phase Bluge delete split-brain window**: In Nakama, `processDefault`/`processOverride` delete matched ticket IDs from Bluge *before* `Process()` re-acquires `m.Lock()` to verify no concurrent disconnect invalidated the match. In Sea Siege's SpacetimeDB reducer, candidate validation, non-throwing lobby admission check (`tryAdmitMatchmakingLobby`), pre-seated lobby creation (`createEngineMatch` + `seatHumanPlayer`), expiry timer disarming, and ticket `"matched"` transitions all execute in a **single atomic transaction** — eliminating split-brain cancellation/match races entirely.
  2. **Explicit bounded hard TTL via one-shot scheduling (zero idle polling)**: Nakama removes tickets from `activeIndexes` after `MaxIntervals` without evicting them from the passive pool. Sea Siege attaches one one-shot `matchmaking_ticket_expiry` timer (`ticketTtlMs = 5 * 60 * 1000`) per queued ticket, enforces hard deadline guards on enqueue/matching/expiry, and disarms the timer immediately on match or cancel so zero idle polling runs when the queue is empty.

## Contract

- **Private tables (`spacetimedb/src/schema.ts`)**:
  - `matchmaking_ticket`: `id` autoInc PK, `identity` btree, `mode`, `minSlots` (`u32`), `maxSlots` (`u32`), `status` btree (`"queued" | "matched" | "cancelled" | "expired"`), `matchedMatchId` (`u64`, `0n` unless matched), `createdAtUs` (`i64`), `expiresAtUs` (`i64`).
  - `matchmaking_ticket_expiry`: `scheduledId` autoInc PK, `ticketId` unique, `deadlineUs` (`i64`), `scheduledAt` (`t.scheduleAt()`).
- **Policy & mutual compatibility (`spacetimedb/src/sim/matchmaking-policy.ts`)**:
  - `MATCHMAKING_RULES`: `allowedModes: ["casual"]` (`"ranked"` explicitly rejected pending `#74`), `minSlots: 2`, `maxSlots: 4` (aligned with `MATCH_CAPACITY`), `ticketTtlMs: 300_000` (5 min), `maxActiveQueuedTickets: 64`, `maxScanCandidates: 64`, `maxEnqueuesPerUtcHour: 120`, `maxIdentityEnqueuesPerUtcHour: 20`, `recentTicketsViewLimit: 10`.
  - `selectCompatibleMatchGroup(candidates, targetTicketId)`: deterministic FIFO solver (`(createdAtUs, id)` ascending) selecting a mutually compatible group of `N` distinct-identity tickets including `targetTicketId` where every ticket satisfies `t.minSlots <= N <= t.maxSlots` and `t.mode === target.mode`. Oldest ticket in the group becomes host (`slot 0`).
- **Reducers & shared authoritative seating (`spacetimedb/src/matchmaking.ts`, `match-creation.ts`, `match-admission.ts`)**:
  - `enqueueMatchmakingTicket({ mode, minSlots, maxSlots })`: rejects internal callers and invalid/ranked requests with zero DB writes; idempotent retry for an active identical ticket bypasses pause/quotas; rejects differing params while already queued; enforces `requireAdmissionOpen`, `maxActiveQueuedTickets`, and global + per-identity hourly windows (`global:matchmaking_enqueue:hour`, `identity:matchmaking_enqueue:<hex>`) via `consumeAdmissionWindow`; schedules one-shot expiry and immediately runs bounded event-driven matching (`tryFormMatch`).
  - `tryAdmitMatchmakingLobby(ctx, hostIdentity)`: non-throwing pre-check of admission pause, global/host lobby caps, and global/host create windows BEFORE mutating any counters. If lobby capacity/quota is saturated, tickets remain cleanly `"queued"` without aborting enqueue or leaking counters.
  - When a compatible group forms and admission succeeds, atomically creates a pre-seated lobby (`maxSlots = N`) via shared `createEngineMatch(ctx, N, hostIdentity)` and `seatHumanPlayer(ctx, matchId, identity, slot)` (same path used by `joinMatch`), disarms all `N` expiry timers, and marks all `N` tickets `"matched"` with `matchedMatchId`. Full pre-seated lobbies do not appear in `public_lobbies`; playing and finishing the match records `#73` `pvp` stats for registered participants.
  - `cancelMatchmakingTicket({ ticketId })`: owner-only, idempotent for `"cancelled"`/`"expired"`, rejects `"matched"`, disarms expiry timer, allowed even when `admission_control.paused`.
  - `expireMatchmakingTicket`: internal-only scheduled reducer on `matchmaking_ticket_expiry` with stale-timer and deadline guards.
- **Caller-scoped view (`my_matchmaking_tickets`)**:
  - Returns caller's active `"queued"` ticket plus bounded recent terminal tickets (capped at 10, newest first) with `matchedMatchId`; exposes no raw `Identity`. No production client subscription or UI changes in this slice.
- **Honest cost boundary**: Quota windows bound accepted queue entries and durable ticket rows, not raw compute/network cost of rejected requests.

## Verification (2026-12-05, `feat/matchmaking-tickets` stacked on `ea8f2b5d2c211ba9fe59e066d15344de059ed274`)

- `npm run db:typecheck`: passed
- `npm run test:unit`: **237 passed**, 0 failed, 0 skipped (includes 4 new tests in `tests/matchmaking-policy.test.mjs`)
- `npm run db:test`: **9 test files passed; 102 passed | 8 skipped (110)** (includes 5 new tests in `spacetimedb/src/matchmaking.test.ts`)
- Locked SpacetimeDB `2.14.0` CLI bindings + `npm run typecheck && npm run build`: passed
- `npm run test:client -- --maxWorkers=1 --no-file-parallelism` (isolated Standalone `2.14.0` on `127.0.0.1:3000` / `sea-siege-dev`): **8 passed | 2 skipped (10 files); 45 passed | 6 skipped (51 tests)**
- `SEA_SIEGE_BOT_SOAK=1 npm --prefix spacetimedb test -- src/bot-endurance.test.ts --reporter=verbose`: **4 passed | 6 skipped (10)**
- Fresh isolated Standalone `2.14.0` `smoke` (`127.0.0.1:33017`): **5/5 passed** — `LOBBY_LIFECYCLE_SMOKE`, `REAL_ADMISSION_PAUSE`, `REAL_RETENTION_CANARY` (96+43->0), `REAL_PLAYER_PROFILES`, `REAL_PLAYER_STATS`, and `REAL_MATCHMAKING: atomic enqueue/match, pre-seated lobby, reload persistence, owner-only cancel, private SQL denial passed`.

## Remaining policy/follow-on gates (do not close #72 or enable ranked yet)

- Ranked matchmaking queue requires `#74` competitive rating/leaderboards and explicit owner policy approval.
- Optional casual bot-fill opt-in, party tickets (`#78`), and matchmaking UI remain separate deferred slices.

## Morning integration hardening (candidate; supersedes conflicting earlier statements)
One private global matchmaking_retry singleton one-shot (15s provisional delay) only after a compatible group is admission-blocked or another group may remain after successful allocation. Exact internal timer guard, at most one world allocation/wake; bounded FIFO scan of at most 64 queued rows under normal reducer invariants. Cancel/expire last queued ticket disarms retry; if no compatible group remains, next wake drains. No polling empty queue. A latest-ticket indexed projection (recent_matchmaking_tickets, <=10 IDs) replaces full identity history scans; matching retry while lobby/active preserves same ticket/assignment for identical request, rejects differing request; terminal cancelled/expired/finished releases on next enqueue. Manual multi-match behavior unchanged. This is live-assignment idempotency, not arbitrary network request deduplication after terminal completion. Hard cap includes overdue canonical queue rows, expire before admitting more. Server-owned match_origin records manual/casual_matchmaking; no ranked mode. New tests cover pause, quota, capacity release without arrivals, stale timers, duplicate assignment, history projection; actual retry smoke authored but not yet independently run.
Canonical ticket rows and identity quota rows remain durable, not lifetime storage-bounded. Need reviewed terminal ticket retention and quota-row lifecycle before public access. Additive recent projections require fresh unpublished schema or explicit non-destructive backfill/validation; **do not publish over any database with existing ticket/result rows until migration is reviewed**. No silent fallback full history scans, no deletion. Existing manual matches without origin are unclassified, never ranked. No cloud publish.
