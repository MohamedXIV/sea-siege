# Nakama-inspired Online Services — architecture decision

**Accepted by project owner: 2026-12-04.** Applies to future Sea Siege online services; does not supersede the current launch/hardening plan. This document is a design decision, not a claim that services are implemented.

## Reference and licensing

Engineering reference: [Heroic Labs Nakama v3.42.0](https://github.com/heroiclabs/nakama/releases/tag/v3.42.0), commit [69e3120d760e30f418a51f96a748bfdc7d8a794e](https://github.com/heroiclabs/nakama/commit/69e3120d760e30f418a51f96a748bfdc7d8a794e), verified via GitHub on 2026-12-04. [Apache-2.0 license](https://github.com/heroiclabs/nakama/blob/69e3120d760e30f418a51f96a748bfdc7d8a794e/LICENSE). Study the source, tests, invariants and edge cases before implementing corresponding features. Prefer adapting proven behavior to native primitives over literal Go translation. For any actual copied or translated source, record upstream path/commit, retain required copyright and attribution notices, provide license and applicable NOTICE, mark modifications and review third-party dependencies separately. No upstream code imported by this decision. Do not imply Heroic Labs endorsement.

## Non-negotiable architecture

- SpacetimeDB remains the sole authoritative backend, TypeScript module, generated client bindings, React menus/HUD and Phaser gameplay. No Go service, Nakama deployment, additional database or generic reusable framework project.
- Use private canonical tables, caller-authorized views, indexed lookups, transactional reducers and bounded scheduled work. Never rely on client-side filtering for privacy.
- Preserve existing gameplay, identity/reconnect semantics, server-owned bots, deterministic tests, internal eight-faction support and the planned configurable four-faction launch limit. No offline refactor, UI polish reopening, broad optimization or cloud publication.
- Keep near-zero launch costs as a target, not a promise. Bound subscriptions, history, fan-out, scheduling and abuse; measure real workload and Maincloud consumption before capacity claims.

## Reference map and proposed delivery

| Domain | Upstream source starting points | Native contract / acceptance |
| --- | --- | --- |
| Discovery and lobby lifecycle | server/match_registry.go, server/match_handler.go | Live joinable catalogue separate from authorized durable history; server-enforced join rules; remove ended/cancelled entries |
| Matchmaking | server/matchmaker.go, server/pipeline_matchmaker.go | Private tickets, compatible size/mode/skill, server-owned properties, bounded widening, cancellation and atomic assignment; party support later |
| Profiles and results | account/user and storage APIs | Stable identity, separate public profile from private account, immutable match results, idempotent statistics |
| Leaderboards | server/core_leaderboard.go, server/leaderboard_rank_cache.go, server/leaderboard_scheduler.go | Configured score operators, deterministic ties, bounded reads, season resets; only authoritative eligible match results write scores |
| Friends and blocking | server/core_friend.go | Mutual/request/blocked relationships, authorization and blocked-contact policy |
| Presence | tracker and session lifecycle | Multi-connection presence, reconnect and privacy; disconnect is not match abandonment |
| Chat and moderation | server/core_channel.go and channel pipeline | Scoped lobby/match/clan/party/direct channels, member checks, bounded history, rate limits, mute/block/report/ban, no global broadcast by default |
| Parties | party registry/handler | Temporary party independent of clan/faction; invitations, leader authority and atomic matchmaking |
| Clans | server/core_group.go | Durable membership, invitations/applications, roles, capacity and owner transfer |
| Notifications | notification APIs | Recipient-only persistent bounded inbox, read/dismiss, deduplication |
| Seasons/tournaments | tournament and leaderboard code | Deferred until competitive core and demand; no launch requirement by default |

Reference map is a starting-point audit checklist; only the pinned match registry, matchmaker and license were inspected in this decision pass, not all listed implementations or tests. Per-feature work must verify exact paths and relevant upstream tests before porting. Source root: https://github.com/heroiclabs/nakama/tree/69e3120d760e30f418a51f96a748bfdc7d8a794e/server .

## Immediate application to Issue #12 / PR #69

Nakama's pinned LocalMatchRegistry has ListMatches with limit, label/query and size filters, UpdateMatchLabel, and RemoveMatch which removes live registry state and queues index deletion. Its matchmaker has ticket entries/indexes with creation time, count and session/party ownership; removal checks ticket ownership. Use these distinctions, not its Go locks, search engine, session routing or cluster topology. Official [match listing](https://heroiclabs.com/docs/nakama/concepts/multiplayer/match-listing/) and [matchmaker](https://heroiclabs.com/docs/nakama/concepts/multiplayer/matchmaker/) explain separate discovery and matching.

At inspected Sea Siege head a0f2a78ac6722ff0b3ba96e5eb0be3bb69ce7b84:
- schema.ts exposes canonical match publicly; spacetime-client.ts subscribes to SELECT * FROM match, reads conn.db.match and uses it for active/result selection.
- match-result-views.ts already authorizes completed standings by membership; index.ts has caller-scoped my_memberships and my_faction_states. joinMatch checks lobby phase and capacity, not a newly invented visibility policy.
- Proposed first implementation: make canonical match private, expose minimal public discoverable-lobby projection and caller-scoped member match metadata; retain historical standings and memberships. Audit all existing visibility/host/join rules and consumers before defining discoverability (do not invent private-lobby behavior). Avoid public host identities or secrets unless justified by an existing contract. Merge/dedupe discovery and member metadata only where needed, preserve distinct client state for listing vs resume/results, handle lifecycle invalidation and update generated bindings and all runtime/test consumers together.
- Acceptance: outsiders cannot query canonical match or private/finished metadata; authorized members retain active/finished metadata and standings; lobby disappears on start/finish; reconnect/reload/rematch remain valid; no new global historical subscription; real SDK tests for unauthorized reads and invalidation, two matches and outsider; exact-head gameplay and runtime evidence. No destructive migration.
- Then explicit host cancellation and configurable idle expiration, renewed by meaningful lobby activity, using bounded one-shot scheduling and stale-timer guards. Active matches never expire through lobby policy; disconnect alone is not abandonment. TTL remains undecided.
- Continue reviewed retention policy, launch four-faction cap, authorized bounded cloud canary, human playtesting and final integration. See [MATCH_DATA_RETENTION.md](MATCH_DATA_RETENTION.md) and [LAUNCH_CAPACITY_AND_OFFLINE.md](LAUNCH_CAPACITY_AND_OFFLINE.md).

## Delivery discipline

Finish the current hardening track first; plan competitive foundation (profiles, results, matchmaking, leaderboards), social foundation (friends, blocking, presence, moderation, chat, notifications), then parties/clans and later seasons/tournaments. Track separate issues and dependencies; not all are launch blockers. Casual bot fill may be opt-in; ranked bot participation is excluded by default proposal. Ranking algorithm, seasons, channel retention and clan rules are not yet approved implementation policies. Build inside Sea Siege first; extract reusable parts only after demonstrated reuse, not as a parallel framework.

## Delivery update
6a5f1d2 verified #69 hardening baseline (all six Standalone profiles and Gameplay). Begin #71 on separate dependent draft, see [player accounts and profiles](PLAYER_ACCOUNTS_AND_PROFILES.md). Existing branch retained; public launch remains gated. No upstream code copied.
