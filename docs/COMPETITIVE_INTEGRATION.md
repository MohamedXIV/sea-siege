# #74 Competitive integration — policy and isolated admission/search candidate

2026-12-05. Starting exact #85 head a820d5b273296759bd3d1d027896fd7cc1c5d323; Gameplay 47519247964 green (272 unit / 118 DB, bindings/build, selected endurance, GitGuardian; optional benchmark skipped). Parent chain #69 -> #82 -> #83 -> #84 -> #85 checked via GitHub compare (all ahead, zero behind). All remain drafts. Actual previous Standalone smoke 6/6 on e793990c, not positive ranked evidence.

## Policy review — proposed, not approved

| Topic | Recommended pilot policy / owner decision needed |
| --- | --- |
| Rating | Retain normalized pairwise Elo v0, initial 1500, K32, scale400, centipoints, zero-sum, no clamp. Reassess calibration after real data. |
| Placement | Full authoritative competition ranks; simultaneous eliminations and equal deadline scores tie, mutual destruction follows elimination batches. No slot-ID rating tie-break. Incomplete evidence denied. |
| Provisional | 10 settled ranked matches before public eligibility; own rating private; no fabricated rating record before first settlement. |
| Season | One explicit long pilot season, no automatic reset. Freeze season, algorithm and policy at assignment/start. Drain old assignments before closing; settle under frozen scope even after admissions close. No backfill. |
| Formats | 2–4 humans only; one shared rating pool for initial low population, explicitly experimental and subject to size/seat bias review. No bots, guests or manual promotion. |
| Account | Require verified, recoverable identity-bound account and profile; existing profile alone is NOT verification. Exact provider/linking/deletion policy still open. Unknown verification denies; no fake verification flag from client. |
| AFK/disconnect | Reconnect is not abandonment; authoritative outcome remains the default candidate. No automatic no-rating on disconnect (would permit dodging losses). Explicit abandonment, AFK grace, no-show and invalid-match rules need owner review and authoritative evidence before positive rating. |
| Opponents/abuse | Never weaken mutual compatibility; honor reviewed hard exclusions. Do not automatically punish repeats or infer collusion from repeats alone; repeat limits, blocking semantics and sanctions await owner decision and evidence. |
| Privacy/deletion | Own rating private; qualified public page only after privacy review; no identity/token disclosure. Review deletion/anonymization, historical ledger integrity and retention; no destructive migration. |
| Outstanding assignments | One account-wide ranked lock from assignment through terminal settlement or explicitly authorized no-rating disposition; no new ranked match while blocked. No timeout-based silent release. |
| Exposure | Ranked and public leaderboard remain disabled until policy approval, positive isolated runtime, security, migration, Maincloud measurement and release authorization. |

These are owner policy decisions, not assumed approved. Engineering details below may be tested while disabled. Account verification source, no-show/abandonment, repeat/collusion, privacy and season lifecycle are still blockers for live activation.

## Bounded exact selection (engineering decision)

Reviewed pinned Nakama v3.42.0 commit 69e3120d760e30f418a51f96a748bfdc7d8a794e (Apache-2.0), server/matchmaker_process.go processDefault/processOverride (intervals, mutual match/session constraints), server/matchmaker_test.go TestMatchmakerAddButNotMatchOnRange and TestMatchmakerRequireMutualMatchLarger/Reversed, and bounded benchmark cases. Native TypeScript only, no upstream code copied. Unlike threshold relaxation, Sea Siege retains hard mutual compatibility.

Keep the generic 64-ticket experimental selector and casual queue untouched. For the ranked pilot choose a **separate hard cap of 20 canonical queued tickets**, not a limit on accounts, concurrent matches, or all players. Enforce before inserting (expire overdue tickets transactionally first); never take just a prefix of a larger queue. This is an engineering candidate, not a permanent launch capacity commitment.

For each target size s=2..4, each attempted DFS extension is an increasing tuple of length 2..s, including the anchor. Each tuple can be attempted at most once per target size. Thus total extensions <= 3*C(n,2)+2*C(n,3)+C(n,4). At 20: 570+2280+4845=7695 <=8192. At 21 this conservative bound becomes 9275. At 20 pair matrix <=190 pair checks; existing conservative wake calculation also bounded by queue size/bands. Bound assumes current selector's enumeration and size range; wrapper checks it and fails closed on unexpected exhaustion. Count is not CPU/energy measurement.

This removes the specific budget-restart starvation failure without persistent search cursors or invalidation races: do full search and assignment in one future reducer transaction over the current authoritative queue. Queue changes between calls simply cause a new bounded complete search; oldest feasible anchor, size and FIFO order preserved. Does not guarantee a match for incompatible/expired/cancelled/busy tickets, free capacity, or fairness of admission outside the capped queue. No per-player new search timer or idle polling. No automatic reattempt of invariant failure. Future scheduler should use existing one-shot infrastructure after checking casual/ranked isolation, finite band wake, capacity release, settlement and pause. No new scheduler is implemented here.

## Trusted lifecycle and admission boundary

Unregistered pure ranked-integration-candidate.ts accepts only min/max in the request and separately supplied server facts. Derive account/identity/profile, verification, active exact scope/version, canonical queue count, account-wide assignment lock, rating snapshot and server timestamp from private data; no client-controlled eligibility, scope, rating, time or origin. The adapter must verify actual account mapping and recovery/verification source, use indexed point reads, and enforce uniqueness/quotas atomically; the pure function cannot authenticate inputs. It denies unknown verification, closed/draining/no scope, paused admission, guests, conflicting identity, outstanding assignments, duplicate queue and full queue; validates supplied rating snapshot scope and keys. Missing snapshot is initial rating only when authoritative point lookup proves absence. No public reducer, no schema change, no production import, no positive authorization.

Future adapter:
1. Authenticate, expire overdue canonical tickets, look up existing ticket/assignment first for idempotent retries (no new quota charges); enforce ranked queue cap, per-account/identity uniqueness, quotas and pause. Bind private scope to ticket.
2. Select exact current bounded queue and re-read/validate ticket/account/rating/verification/lock/scope/exclusions before atomic assignment. All selected tickets, locks, ranked origin and frozen roster/seat provenance committed together with pre-seated match creation; no public join/bot/leave manipulation or host promotion. Admission failure must not burn quotas or write partial assignment. Start/cancel/expiry must validate same assignment generation. Preserve casual path.
3. On authoritative finish, immutable frozen start and full placement provide evidence. New policy/evidence version required; old competitive-evidence-v1 is permanently denied. Current assessment always false. A future trusted terminal transition writes a bounded immutable outbox item with match ID, assignment generation, frozen scope, rule version, account/slot/placement and timestamps; no rating arithmetic in gameplay finish.
4. Separate internal settlement transaction validates approved frozen policy and input against ledger, applies all participant snapshots and immutable event atomically, marks settled and releases matching account locks. Same immutable duplicate is idempotent, conflicting duplicate blocks, no partial writes, no rerating across scope. No backfill. No rating failure rolls back previously committed gameplay finish.
5. Candidate outbox states pending, settled, blocked and explicit reviewed no-rating disposition. Failure accounting must use a separate transaction after a rolled-back writer (cannot catch and continue after partial writes); finite retry budget, bounded due index, stale timer/generation guard, blocked-state operator recovery. Do not silently unlock a blocked account or make failed job retry indefinitely. Final retry cadence/budget and exact scheduler API need implementation/verification. No outbox storage or worker in this batch.

## Verification and next gate

New pure tests: upper-bound proof, 64-ticket adversarial tripartite exhaustion vs 20-ticket complete no-match, mutation/expiry/busy/exclusion, 60 seeded capped-queue independent combinations oracle cases, server-derived admission and corrupt snapshot/verification/lock/scope/cap denial. Existing 300 cases and all existing tests unchanged. No runtime change. CI and local execution not yet verified for this batch. Next: review these tests at exact head, implement isolated private admission/assignment adapter and lock lifecycle, then durable outbox/settlement and real Standalone positive verification. Do not claim milestone complete, public Ranked enabled, or owner policy approved. No merge/deploy.

## Ranked assignment candidate (2026-12-05)
See [RANKED_ASSIGNMENT_CANDIDATE.md](./RANKED_ASSIGNMENT_CANDIDATE.md). Parent d009b01 Gameplay 47521776327 green (278 unit, 118 DB, 4 selected endurance). Private capped queue, internal atomic pre-seated assignment and account-wide locks, pre-start cancel/expiry release; no live ranked entrypoint or verified provider, no positive rating. New exact CI pending. Next outbox/settlement and ranked runtime/scheduler validation; owner policy/release gates remain. No merge/deploy.

## Ranked settlement candidate (2026-12-05)
See [RANKED_SETTLEMENT_CANDIDATE.md](./RANKED_SETTLEMENT_CANDIDATE.md). Assignment parent 6e7f8d9 exact Gameplay 47522685884 passed (278 unit/127 DB/4 selected endurance). New separate versioned start, terminal durable outbox, unregistered claim/lease/settle/fail/recover transactions, atomic ledger and lock release. New exact CI pending. No registered worker/real due-index dispatch/positive Standalone proof, no owner policy approval or live ranked. No merge/deploy.

## Ranked runtime candidate (2026-12-05)
Parent 8ea817a exact CI 47523162470 green (278 unit, 135 DB, 4 selected endurance). See [RANKED_RUNTIME_CANDIDATE.md](./RANKED_RUNTIME_CANDIDATE.md). Internal one-shot queue/claim/apply/lease watchdog, no public ranked path. Isolated real Standalone probe added; exact new CI and real runtime pending. No merge/deploy.
