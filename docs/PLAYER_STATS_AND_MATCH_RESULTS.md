# Authoritative Player Statistics & Match Results — #73

Stacked on verified `#71` branch `feat/player-accounts-profiles` (`ce7bdedb3dfee89e1ee49d40e0a512f8b564fae0`, which itself sits on frozen `#69` baseline `6a5f1d26a447a6022e1b9d6a0832bbdf865dca09`). This backend slice is not a replacement for release validation, leaderboard/rating policy (`#74`), or matchmaking (`#72`), nor authorization to merge or deploy to Maincloud.

## Reference audit & Apache-2.0 provenance (Nakama v3.42.0, `69e3120d760e30f418a51f96a748bfdc7d8a794e`)

Clean-room behavioral and invariant summary derived from inspecting Heroic Labs Nakama `v3.42.0` at exact commit `69e3120d760e30f418a51f96a748bfdc7d8a794e` ([LICENSE](https://github.com/heroiclabs/nakama/blob/69e3120d760e30f418a51f96a748bfdc7d8a794e/LICENSE), Apache License 2.0). No Go source code was copied or translated; all code and tests below are native SpacetimeDB TypeScript.

- [`server/api_storage.go`](https://github.com/heroiclabs/nakama/blob/69e3120d760e30f418a51f96a748bfdc7d8a794e/server/api_storage.go) (`ListStorageObjects`, `ReadStorageObjects`, `WriteStorageObjects`, `DeleteStorageObjects`) and [`server/core_storage.go`](https://github.com/heroiclabs/nakama/blob/69e3120d760e30f418a51f96a748bfdc7d8a794e/server/core_storage.go) (`StorageWriteObjects`, `storageWriteObjects`, `storagePrepBatch`, `StorageReadObjects`, `StorageListObjects`, `StorageWriteWithRetries`):
  - Enforces server-only writes (`permission_write = 0`) and owner-only reads (`permission_read = 1`) at the boundary so clients cannot forge or mutate authoritative records.
  - Uses transactional If-Not-Exists (`Version == "*"`) unique-key guards for atomic single-use deduplication and bounded keyset list limits (`limit` capped).
- [`server/storage_index.go`](https://github.com/heroiclabs/nakama/blob/69e3120d760e30f418a51f96a748bfdc7d8a794e/server/storage_index.go) (`LocalStorageIndex.Write`, `LocalStorageIndex.List`): indexed bounded reads with caller visibility filtering.
- Inspected upstream tests: [`server/core_storage_test.go`](https://github.com/heroiclabs/nakama/blob/69e3120d760e30f418a51f96a748bfdc7d8a794e/server/core_storage_test.go) (`TestStorageWritePipelinePermissionFail`, `TestStorageFetchRuntimeGlobalPrivate`, `TestStorageFetchPipelineUserPrivate`, `TestStorageRemovePipelineUserDenied`, `TestOCCNotExistsAuthoritative`, `TestOCCNotExistsNonAuthoritative`, `TestOCCWriteAuthoritative`, `TestOCCWriteNonAuthoritative`, `TestStorageListPipelineUserSelf`, `TestStorageListNoRepeats`), [`server/storage_index_test.go`](https://github.com/heroiclabs/nakama/blob/69e3120d760e30f418a51f96a748bfdc7d8a794e/server/storage_index_test.go) (`TestLocalStorageIndex_Write`, `TestLocalStorageIndex_List`), and [`server/core_wallet_test.go`](https://github.com/heroiclabs/nakama/blob/69e3120d760e30f418a51f96a748bfdc7d8a794e/server/core_wallet_test.go).
- **SpacetimeDB-native adaptation**:
  - Private tables `player_match_result` and `player_stats` have no client write reducers and deny direct SQL access.
  - Authoritative recording runs strictly inside internal scheduled finish reducers (`advanceCombat` for domination/mutual destruction and `finishMatchAtDeadline` for time-limit finishes) immediately after `matchFinalStanding` persistence, deduplicated atomically by unique `resultKey = "${matchId}:${accountId}"`.
  - Caller-scoped indexed views `my_player_stats` and `my_recent_match_results` return bounded snapshots (`<= 3` buckets and `<= 20` newest results) without exposing raw `Identity`.

## Contract

- **Private durable tables (`spacetimedb/src/schema.ts`)**:
  - `player_match_result`: immutable per-`(matchId, accountId)` finished match result ledger (`id` autoInc PK, `resultKey` unique `"${matchId}:${accountId}"`, `matchId` btree, `accountId` btree, `slot`, `matchKind`, `competitiveEligible`, `outcome`, `victoryReason`, `humanCount`, `botCount`, `coreHp`, `structures`, `ships`, `ironGathered`, `advancedGathered`, `score5`, `endedAtUs`).
  - `player_stats`: server-authoritative aggregated statistics per `(accountId, bucket)` (`statsKey` PK `"${accountId}:${bucket}"`, `accountId` btree, `bucket`, `matchesPlayed`, `wins`, `losses`, `draws`, `dominationWins`, `timeLimitWins`, `totalIronGathered`, `totalAdvancedGathered`, `bestScore5`, `lastMatchId`, `updatedAtUs`).
  - **Retention separation**: Both tables are completely excluded from `spacetimedb/src/retention-compaction.ts` and survive terminal match runtime compaction.
- **Classification & eligibility (`spacetimedb/src/sim/stats-policy.ts`)**:
  - `classifyMatchKind(humanCount, botCount)`: `"pvp"` iff `humanCount >= 2 && botCount === 0`, `"mixed"` iff `humanCount >= 2 && botCount > 0`, `"solo_bot"` iff `humanCount === 1 && botCount >= 1`, `null` for 0-human bot-only matches (skipped).
  - `isCompetitiveEligible(matchKind)`: strictly `true` only for `"pvp"` (pure human PvP); `"mixed"` and `"solo_bot"` are recorded in separate non-competitive buckets.
  - `resolveParticipantOutcome(slot, winnerSlot, victoryReason)`: `"draw"` for `mutual_destruction` or `winnerSlot === -1`, `"win"` when `winnerSlot === slot`, else `"loss"`.
- **Server-only application (`spacetimedb/src/player-stats.ts`)**:
  - `recordAuthoritativeMatchResults(ctx, matchId)` requires `ctx.senderAuth.isInternal`, `match.phase === "finished"`, and non-empty `matchFinalStanding`.
  - Skips bot-only matches, bots, unregistered guests, and cancelled/expired lobbies.
  - Deduplicates idempotently via `playerMatchResult.resultKey` (`"${matchId}:${accountId}"`) so duplicate finalization can never double-apply while rematches (new `matchId`) record cleanly.
  - **Zero retroactive backfill**: registering a profile after a match finishes does not retroactively import prior guest matches.
- **Caller-scoped views (`spacetimedb/src/player-stats.ts`, re-exported from `spacetimedb/src/index.ts`)**:
  - `my_player_stats`: indexed lookup via caller's `player_account.id`, at most 3 bucket rows (`mixed`, `pvp`, `solo_bot`), `[]` for unregistered guests, no raw `Identity`.
  - `my_recent_match_results`: indexed lookup via caller's `player_account.id`, deterministically sorted newest-first (`endedAtUs` desc, `matchId` desc, `id` desc), capped at `STATS_RULES.recentMatchResultsLimit = 20`, `[]` for unregistered guests, no raw `Identity`.
- **UI/subscription freeze**: No production client subscription or UI changes in this slice.

## Verification (2026-12-05, `feat/player-stats-match-results` stacked on `ce7bdedb3dfee89e1ee49d40e0a512f8b564fae0`)

- `npm run db:typecheck`: passed
- `npm run test:unit`: **233 passed**, 0 failed, 0 skipped (includes 6 pure unit tests in `tests/stats-policy.test.mjs`)
- `npm run db:test`: **8 test files passed; 97 passed | 8 skipped (105)** (includes 4 module harness tests in `spacetimedb/src/player-stats.test.ts` covering domination/mutual-destruction/time-limit finishes, `pvp`/`mixed`/`solo_bot` bucketing, guest/bot/bot-only/cancelled/expired exclusion, no retroactive backfill, duplicate finalization idempotency, rematch accumulation, survival across `compactTerminalMatchBatch`, 20-row cap, and caller/guest isolation)
- Locked SpacetimeDB `2.14.0` CLI bindings + `npm run typecheck && npm run build`: passed
- `npm run test:client -- --maxWorkers=1 --no-file-parallelism` (fresh isolated Standalone `2.14.0` on `127.0.0.1:3000` / `sea-siege-dev`): **8 passed | 2 skipped (10 files); 45 passed | 5 skipped (50 tests)**
- `SEA_SIEGE_BOT_SOAK=1 npm --prefix spacetimedb test -- src/bot-endurance.test.ts --reporter=verbose`: **4 passed | 6 skipped (10)**
- Fresh isolated Standalone `2.14.0` `smoke` (`127.0.0.1:33017` / `sea-siege-runtime-ci` + `sea-siege-retention-canary-ci`): **4/4 passed** — `LOBBY_LIFECYCLE_SMOKE`, `REAL_ADMISSION_PAUSE`, `REAL_RETENTION_CANARY` (96+43->0), `REAL_PLAYER_PROFILES`, and `REAL_PLAYER_STATS: authoritative finish, pvp bucket, compaction survival, reload persistence, guest isolation, private SQL denial passed`.

## Remaining policy/follow-on gates (do not close #73 or enable ranked yet)

- Public profile/stats visibility policy (whether other registered players may inspect a public stats summary via procedure) requires owner review.
- Rating/MMR, seasons, leaderboards (`#74`), matchmaking queues (`#72`), and stats UI remain separate ordered slices.

## Morning integration hardening (candidate; supersedes earlier eligibility/read claims)
Pure-human PvP remains a descriptive bucket, but competitiveEligible is false for ALL current modes, including previously recorded draft rows as projected. No rating updates; future #74 must require server-owned ranked provenance, all eligible registered participants at start, approved algorithm/season and anti-collusion policy. Descriptive stats retain registered-at-finish semantics (including a guest who registers during a match); do not use these as ranked eligibility. Private recent_player_results stores at most 20 result IDs per account maintained atomically with immutable result insertion; view reads at most 20 primary keys and checks owner, preserves newest deterministic ordering. Canonical ledger remains intact, no deletion. Existing results would require explicit projection backfill before migration; do not publish this candidate onto any DB with existing stats/tickets without reviewed migration. Test fixture now populates projection through same helper and verifies 27 canonical rows retained, 20/2 projected. No claim of bounded total immutable ledger storage or all existing history views.
