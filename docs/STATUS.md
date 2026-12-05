# Sea Siege — Implementation Status

> **2026-12-05 #74 bounded leaderboard candidate:** ledger d58baea passed Gameplay (260 unit/114 DB). Added private composite index, qualified keyset page and own read candidate; [contract](./LEADERBOARD_CANDIDATE.md). No public API or ranked; exact CI and real local probe pending.

> **2026-12-05 #74 isolated rating ledger:** a4a27a8 Gameplay green (255 unit, 110 DB). Candidate private rating event/snapshot schema, transaction primitive reachable only in harness and pure planner; [contract](./RATING_LEDGER_CANDIDATE.md). No production rating caller, new CI pending. Ranked disabled.

> **2026-12-05 #74 competitive evidence candidate:** #85 placements head 7d0b31d passed Gameplay 47503070278. New private frozen start roster and terminal denial assessment, [contract](./COMPETITIVE_ELIGIBILITY.md). Ranked remains hard disabled; exact-head CI pending. No merge/cloud publish.

> **2026-12-05 #74 placements candidate:** #85 pure rating commit 37b165e Gameplay green. New authoritative elimination batches / immutable placement snapshot / member-only procedure on same branch; [contract](./MATCH_PLACEMENTS.md). Existing victory semantics unchanged, all Ranked disabled. New exact-head validation pending.

> **2026-12-05 #74 design candidate:** PR #84 exact 7b49e4a passed 237 unit/105 DB, selected endurance/build/GitGuardian (real retry smoke pending). New dependent rating-design branch adds only pure candidate math/tests and [policy proposal](./COMPETITIVE_RATING_DESIGN.md); no enabled ranked or schema changes. Owner review and parent gates outstanding.

> **Morning integration candidate (2026-12-05):** #84 only: one-shot matchmaking retry, live assignment idempotency, bounded recent ID projections, private origin, all ranked eligibility false. Tests and real retry smoke candidate, exact-head CI pending. Existing #69/#82/#83 preserved; no merge or cloud publish. Migration and storage lifecycle gates documented.

> **2026-12-05 #72 matchmaking tickets batch:** `feat/matchmaking-tickets` (stacked directly on pushed & verified `#73` `ea8f2b5`, PR #83) adds casual-only (`2–4`) human matchmaking tickets (`matchmaking_ticket` + one-shot `matchmaking_ticket_expiry` hard TTL, zero idle polling), deterministic FIFO mutual-compatibility solver (`matchmaking-policy.ts`), shared `seatHumanPlayer` + non-throwing `tryAdmitMatchmakingLobby`, atomic pre-seated lobby creation on match formation, owner-only cancel, and caller-scoped `my_matchmaking_tickets` view (`<= 10`, no raw `Identity`); see [contract & Nakama provenance](./MATCHMAKING_TICKETS.md). Verified locally: 237 unit, 102 DB (8 skipped, 5 new matchmaking tests), 45 client (6 skipped against isolated Standalone 2.14.0), 4 endurance soak (6 skipped), locked 2.14.0 bindings/build, and isolated Standalone 2.14.0 `smoke` (5/5 passed; `REAL_MATCHMAKING` passed). Ranked queue remains disabled pending `#74`. No merge or cloud publish.

> **2026-12-05 #73 authoritative stats & match results batch:** `feat/player-stats-match-results` (pushed & verified at `ea8f2b5`, dependent draft PR #83, stacked on `#71` `ce7bded`) adds private durable `player_match_result` & `player_stats` tables (excluded from runtime compaction), pure `stats-policy.ts` (`pvp` competitive-eligible only; `mixed` and `solo_bot` separate non-competitive buckets), internal server-only `recordAuthoritativeMatchResults` invoked on domination/mutual-destruction/deadline finishes with unique `matchId:accountId` deduplication and zero retroactive backfill, and caller-scoped indexed views `my_player_stats` (`<= 3` buckets) & `my_recent_match_results` (`<= 20` newest-first rows, no raw `Identity`); see [contract & Nakama provenance](./PLAYER_STATS_AND_MATCH_RESULTS.md). Verified locally: 233 unit, 97 DB (8 skipped, 4 new stats tests), 45 client (5 skipped against isolated Standalone 2.14.0), 4 endurance soak (6 skipped), locked 2.14.0 bindings/build, and isolated Standalone 2.14.0 `smoke` (4/4 passed; `REAL_PLAYER_STATS` verified authoritative PvP finish, compaction survival, reload persistence, guest isolation, and private SQL denial). No merge, ranked queue enablement, or cloud publish.

> **2026-12-05 #71 abuse-controls batch:** `feat/player-accounts-profiles` (dependent draft PR #82, pushed & verified at `ce7bded`, on top of `c7474a0`) adds bounded registration/lookup abuse controls (`PROFILE_ABUSE_LIMITS`: 10,000 max accounts, 30/hr & 120/day global registrations, 300/hr global & 30/hr per-account lookups via shared `consumeAdmissionWindow`/`requireAdmissionOpen`, zero per-failed-request rows and zero guest quota rows; rejected-request compute/bandwidth cost remains non-zero). Verified locally: 227 unit, 93 DB (8 skipped, 8 profile tests), 45 client (4 skipped against isolated Standalone 2.14.0), 4 endurance soak (6 skipped), locked 2.14.0 bindings/build, and isolated Standalone 2.14.0 `smoke` (3/3 passed; `REAL_PLAYER_PROFILES` pause/quota/rollback/zero-guest-row checks passed). Owner-review policy gates (moderation/reserved names, token security/recovery, deletion/privacy lifecycle, public onboarding UI) remain open before closing #71. PR #69 stays frozen at `6a5f1d2`. No merge or cloud publish.

> **2026-12-05 continuation:** [Agent handoff and delivery roadmap](./AGENT_HANDOFF.md). PR #69 frozen at verified 6a5f1d2; dependent PR #82 profile slice at 1fab16c passed Gameplay validation 47441638828 (227 unit, 89 DB, 4 full endurance selected tests, build). Real profile SDK smoke not yet run. Preserve both drafts. No public deployment or merge. Older dated entries below are historical.

> **4 December 2026 verified hardening baseline:** 6a5f1d2 / Gameplay 47434400304 and Standalone 47434400276 all green (227 unit / 85 DB, 3 seeds, six runtime profiles). Real owner pause/reopen and outsider SQL read/write denial passed; real retention repeated; five-full naturally completed and quiet, lobby expiry elapsed 900001.187ms. #69 remains draft, no merge/cloud publish. New #71 Accounts & Profiles first backend slice on a dependent branch; [contract](./PLAYER_ACCOUNTS_AND_PROFILES.md). Cloud metering, human gameplay, abuse/security and integration remain release gates.

> **Draft e61a53a validation:** 227 unit / 84 DB, three benchmark seeds, Standalone smoke/1/5/10/20 passed; 5 release profile within-budget, sixth start rejected, mean payload 7.31 kB/s, p95 scheduler delay bucket 5ms. Full profile pending at review. Operator pause and isolated Maincloud runbook candidate added, awaiting CI. No cloud publish or billing measurement.

> **4 December 2026 draft evidence:** ba6bd86 Gameplay (227 unit / 79 DB), both subscription crossovers, Standalone smoke/1/5/10/20 passed; real retention canary 96+43 runtime rows removed, 4 standings retained. Full profile still pending at inspection. Admission guardrails candidate added; exact-head verification required. See [budget](./MAINCloud_LAUNCH_BUDGET.md), [retention](./MATCH_DATA_RETENTION.md). No cloud publish or public release.

> **Online services reference · 4 December 2026:** [Nakama-inspired online services](./NAKAMA_ONLINE_SERVICES.md). Study upstream contracts/tests and adapt to SpacetimeDB; no second backend or broad feature implementation now. Current #12 remains the focus; #14 is the next lobby lifecycle integration point.

> **Owner decision · 4 December 2026:** [Launch capacity and deferred offline mode](./LAUNCH_CAPACITY_AND_OFFLINE.md). Initial public release targets at most four total factions (humans + bots); retain eight-seat engine capability and tests. Offline versus AI is deferred; continue current online backend work without a second development track. Draft ba6bd86 enforces launch cap; real release/retention canary passed (47428737921 smoke), no merge or production publish.

> **4 December 2026 — Current handoff:** [UI/UX round 1 closeout](./UI_UX_ROUND_1_CLOSEOUT.md). Owner has frozen discretionary UI/UX work and returned focus to gameplay (#12). The approved playground passed 351/351 tests at its exact head; the production UX rewrite is still an unverified draft stack, not merged. Follow the closeout for merge gates, deferred work and gameplay baseline. The sections below retain their historical dates and are not current release status.

> **2 November 2026 update — current source of truth for next work:** [Playable Gemini Parity Roadmap](./PLAYABLE_PARITY_ROADMAP.md) and [Epic #23](https://github.com/MohamedXIV/sea-siege/issues/23). Actual SpacetimeDB connected multiplayer + Phaser own-ship slice was merged through [PR #21](https://github.com/MohamedXIV/sea-siege/pull/21) and [PR #22](https://github.com/MohamedXIV/sea-siege/pull/22), with owner-reported browser match-start success. No full solo-bot skirmish or complete game HUD is verified. The following section is a **preserved 30 October historical snapshot**; statements like “backend not connected” are no longer true after those PRs. Do not close broad issue acceptance gates based only on source presence.

## Historical 30 October implementation snapshot


**As of 30 October 2026.** Canonical concise issue triage for the experimental real-stack foundation. This is an implementation matrix, **not** a release declaration.

## What is genuinely present in source

The feature branch introduces a real Vite/React/Phaser 4 scaffold and SpacetimeDB TypeScript source for world generation, 2–8 lobby factions, construction/support, salvage economy, naval movement, workshop, turret/projectile combat, outcome and server-owned bot controllers/strategic scheduler. Dedicated pure, deterministic command dispatchers cover harvesting, production, movement, construction, aiming, firing, repairs and upgrades. Private tables and human identity-scoped views are defined; early sensor-limited enemy contacts are proposed.

**Critically: the browser scene is still a presentation scaffold — it is not connected to SpacetimeDB, and the generated client bindings are absent.** The full SpacetimeDB module has **not** been built, published or executed, and the newly added view/subscription and scheduled reducers have **not** been validated under the real SDK. Pure unit checks (including 47 focused command/motion checks with simplified dependency fixtures) are not substitutes for server integration or multiplayer evidence.

## Backlog decision matrix

| Issue | State of actual work | Why open / next acceptance gate |
|---|---|---|
| #1 Main epic | In progress | Fully playable 2–8-player RTS does not exist yet |
| #2 Frontend toolchain | Source scaffold | Install/typecheck/build and browser inspection not yet verified |
| #3 SpacetimeDB module | Extensive source, unverified | SDK compilation, module deployment and generated client bindings missing |
| #4 Two-client multiplayer | Not demonstrated | Two actual authenticated browsers and reconnect |
| #5 Phaser real game scene | Visual scaffold only | Authorized world entity subscriptions / input / real motion renderer |
| #6 Quality gates | Pure checks exist | Actual module tests, builds, integration and browser smoke |
| #7 Deterministic world | Pure generator/chunk/spawn implementation | Reconnect/client-map reconstruction and end-to-end fairness proof |
| #8 Floating construction | Strong server-source implementation | Matching in-game previews, bounded occupancy performance, SDK testing |
| #9 Salvage economy | Strong server-source implementation | Scheduled real-runtime timing, reconnect/client verification |
| #10 Naval units | Partial source | Formations, attack-move, UI selection and actual synchronized interpolation |
| #11 Turret/projectile combat | Strong server-source implementation | Two-client HP/death agreement, full FoW enforcement and visual events |
| #12 Strategic bots | Server-owned controller/strategy source | Live autonomous play, headless bot-only tests and 1-human/7-bot validation |
| #13 Fog of war | Preliminary identity/sensor views | Negative subscription tests, discovered terrain, spectator access, performance |
| #14 Lobby/late join | Basic host/join/bot seats | Quick Play, codes, readiness, reconnect/leave and late-join policies |
| #15 RTS UI/HUD | Intentionally gated | **Owner-led visual design review required before UI/HUD/menus implementation** |
| #16 Art/ocean/VFX/audio | Unstarted | Production art/audio and effects after authorized render |
| #17 E2E/security/performance | Unstarted | Actual 2–8 player/browser and 8-bot validation with measured results |
| #18 Release packaging | Unstarted | Real deployed playable game, docs/credentials/license verification |
| #19 Ship interpolation | Pure snapshot buffer work | Actual subscription wiring, jitter and 5/10/20Hz measurements |

## Integration acceptance gate — before declaring playable

1. Install official dependency versions and run both frontend `npm run typecheck && npm run build` and SpacetimeDB `npm run typecheck && npm test`/official CLI module build. **Current environment cannot reach npm registry**, and no published module was verified.
2. Generate the official SpacetimeDB client bindings; connect a Phaser 4 Scene to authorized subscriptions; validate identity persistence and all permissioned commands with two separate browsers.
3. Run real scheduled simulation/command tests, including negative subscription probes, transaction rollback and reconnect/late joining.
4. Run server-owned 1-human/7-bot and headless bot-only matches under deterministic seeds. Verify actual outcomes, memory/CPU budgets and fog read-set performance.
5. Design #15 UI/HUD collaboratively **before implementing visual changes**.

## Merge policy

A GitHub merge of the experimental foundation means **source/history consolidation only**, not completion of the above issues and not production readiness. Keep release and acceptance work open. Avoid GitHub Actions unless genuinely necessary.

Leaderboard candidate correction: 606f96d first CI failed two compound-index DB assertions; replace with explicit scoped/qualified single-column B-tree range, retain tests. Actual Standalone probe pending.

> **2026-12-05 leaderboard verification correction:** code ef1e7b5 / 47513450000 green, 264 unit / 118 DB / 4 endurance, bindings/build/GitGuardian. Shared SDK source in Vitest only resolved Range regression; all original assertions retained. Actual fresh Standalone probe unrun. See LEADERBOARD_CANDIDATE.md. No Ranked/merge/deploy.

> Standalone local gate: explicit scripts/run-isolated-runtime.sh launcher authored for Linux/WSL, focused index or complete smoke. Actual runtime still blocked/unrun, code f1c47ec verified green 47513666949 before launcher. No production change or workflow permission workaround.

> **2026-12-05 Standalone 2.14.0 `--all-smoke` verified:** exact code HEAD `e793990c402f62c571d76ddf99376b04334999da` (Gameplay `47514658978` + GitGuardian green) passed `bash scripts/run-isolated-runtime.sh --all-smoke` on clean Linux x86_64 (`6/6` passed, `0` failed, `0` skipped, `exit_status=0`, `170.73s`). Locked `2.14.0` CLI/server + SHA256 `OK`; `REAL_LEADERBOARD_INDEX` (per-replica `module_logs/2026-12-05.log`), `REAL_LEADERBOARD_PROBE`, `#84` retry (`REAL_MATCHMAKING_RETRY`), `#85` placement/eligibility/disabled-rating (`REAL_MATCH_PLACEMENTS`, `REAL_COMPETITIVE_EVIDENCE`, `REAL_RATING_DISABLED`), stats/profiles/pause/retention/lobby/load markers all verified with zero assertion weakening. Maincloud metering, owner policy review, and Ranked/public gates remain open (no Ranked enablement, merge, or deploy).


> **2026-12-05 skill matchmaking candidate:** parent 110b4ad Gameplay green and prior actual Standalone 6/6 verified. Pure selection ff6a9b6 + tests; [contract](./SKILL_MATCHMAKING_CANDIDATE.md). No live ranked, scheduler changes or approved policy. New exact CI pending.

> **2026-12-05 #74 competitive integration candidate:** exact a820d5b baseline Gameplay 47519247964 green (272 unit/118 DB). [Policy and bounded search/admission contract](./COMPETITIVE_INTEGRATION.md): isolated pure candidate, separate ranked cap 20 (proven 7695 <=8192 DFS steps), no production imports or schema change. Exact new CI pending; DB assignment/outbox, positive runtime and owner/release gates open. No Ranked/public leaderboard, merge or deploy.

## Ranked assignment candidate (2026-12-05)
See [RANKED_ASSIGNMENT_CANDIDATE.md](./RANKED_ASSIGNMENT_CANDIDATE.md). Parent d009b01 Gameplay 47521776327 green (278 unit, 118 DB, 4 selected endurance). Private capped queue, internal atomic pre-seated assignment and account-wide locks, pre-start cancel/expiry release; no live ranked entrypoint or verified provider, no positive rating. New exact CI pending. Next outbox/settlement and ranked runtime/scheduler validation; owner policy/release gates remain. No merge/deploy.

## Ranked settlement candidate (2026-12-05)
See [RANKED_SETTLEMENT_CANDIDATE.md](./RANKED_SETTLEMENT_CANDIDATE.md). Assignment parent 6e7f8d9 exact Gameplay 47522685884 passed (278 unit/127 DB/4 selected endurance). New separate versioned start, terminal durable outbox, unregistered claim/lease/settle/fail/recover transactions, atomic ledger and lock release. New exact CI pending. No registered worker/real due-index dispatch/positive Standalone proof, no owner policy approval or live ranked. No merge/deploy.

## Ranked runtime candidate (2026-12-05)
Parent 8ea817a exact CI 47523162470 green (278 unit, 135 DB, 4 selected endurance). See [RANKED_RUNTIME_CANDIDATE.md](./RANKED_RUNTIME_CANDIDATE.md). Internal one-shot queue/claim/apply/lease watchdog, no public ranked path. Isolated real Standalone probe added; exact new CI and real runtime pending. No merge/deploy.

## Social foundation #75 (2026-12-05)
Separate sibling branch feat/social-relationships from #84 7b49e4a, not #85. See [SOCIAL_RELATIONSHIPS.md](./SOCIAL_RELATIONSHIPS.md). Private canonical relationships, explicit consent, directional blocks, bilateral profile lookup guard, scoped bounded views and accepted mutation limits. New CI pending. Presence/moderation and real runtime proof remain. #85 exact e44fae2 CI green, positive ranked Standalone pending due to workflow 403 and unavailable ShellWarden; do not mark closed. No merge/deploy.

## Moderated match chat #77/#76 (2026-12-05)
Dependent on #86 8d4f188 green. See [MODERATED_MATCH_CHAT.md](./MODERATED_MATCH_CHAT.md). Default-off private chat pilot, member-only reads/sends, owner-provisioned ACL, report snapshot, mute/ban/revoke chat-only, quota and TTL. New CI pending, runtime/retention/appeal/identity gates open. No merge/deploy.

## Notifications / Parties #80/#78 (2026-12-05)
See [NOTIFICATIONS_PARTIES.md](./NOTIFICATIONS_PARTIES.md). Parent #87 exact 2349538 green; recipient inbox, default-off invite-only parties, revision/TTL/consent, full-roster atomic casual launch, mixed-party queue deferred. New CI pending. Runtime/UI/owner/integration gates remain; no merge/deploy.

## Playable Alpha integration — 2026-12-05
Owner freezes further Online Services expansion (clans/tournaments deferred) and authorizes safe merges. #69 merged at 39621f385e6a559ddfd8def11513eaa1ed5fc11f after exact-head Gameplay and six Standalone profiles green. Integration branch from #88 exact 40a03944c28467d72fd66e3c0845ae1ab5b9517a; imports #85 e44fae20e9b788009690ab85f8f2117f60f163d1 delta and reconciles additive schema/index/docs. Preserve sources and original PRs. Ranked enrollment remains disabled, party/chat default off. Unified CI, cross-mode guards and production UI #68 still pending; no publish/reset/deploy. Player-first #23 next. This entry supersedes older pending evidence and ordered Online Services work.
