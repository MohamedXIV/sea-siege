# Match data retention audit

Reviewed ada33f7 on 2026-12-04. No historical compaction, no migration or cloud publish.

| Classification | Tables | Policy recommendation (not enacted) |
|---|---|---|
| Durable results and authorization | match, match_member, match_final_standing | Preserve; result overlay depends on match metadata, membership slot and standings. |
| Compatibility ledger | faction_state | Preserve pending client/API review. |
| Static world | world_config, world_spawn, world_chunk | Candidate for compaction after standings and replay policy review. |
| Mutable world | ship, structure, salvage_node, material_node, material_balance, ship_refit, bot_controller | Candidate for compaction, not deleted in this pass. |
| Pending orders | ship_route, harvest_order, material_harvest_order, production_order | Candidate for cleanup after consumer review. |
| Transient combat | projectile, turret_aim, attack_order, combat_impact | Normal finalization already removes these. |
| Schedules | motion_schedule, combat_schedule, economy_schedule, bot_schedule, construction_schedule, match_deadline | Stop or consume at finish. Fix construction parity in this pass. |

Deadline already canceled remaining construction via global timer scan; domination did not cancel surviving faction pending construction. This change shares indexed cancellation, keeping world rows intact. Regression fixture starts two matches with pending builds, destroys one enemy core via normal combat, checks only finished match timer removed and original standing/world rows preserved.

## Unbounded growth
Public SELECT * FROM match includes finished metadata for all clients, including outsiders. my_memberships and my_completed_standings include historic member results; my_ships/my_structures/my_material_balances can still include finished rows. Active Gemini battlefield views already filter phase. Do not blindly filter public match: reload, rematch and member history rely on metadata. Abandoned lobbies have no expiry policy and can retain world state indefinitely.

## Next design (not enacted)
Measure real table counts and storage on isolated canary before estimating savings. Preserve result/history membership, compact runtime only once complete standings exist and an explicit replay/retention policy is agreed; never compact active/lobby or legacy incomplete snapshots. Bounded idempotent server-only cleanup, cross-match tests; no arbitrary client deletion or global per-tick scans. Separate lobby discovery from member history in later reviewed client/API change. Row removal is not proof of immediate physical disk or billed TeV reduction. No actual historical data deleted, no schema change.

Active workload evidence ada33f7 / 47388974818: both orders and gameplay jobs green; 40/40 initial commands and 602/602 measured commands accepted; P95 110.07/90.26ms, per-client payload 12.09/12.80 kB/s. Skips ABBA 71 eliminated/50 no own ship; BAAB 20 eliminated/57 no own ship. BAAB 18 measured players, all 20 preflight. Existing economic scenario 13 kB/s remains a proxy, not a cloud invoice.

## Runtime projection closure (implemented in draft)
Close my_ships, my_structures, my_material_balances for non-lobby/non-active matches, and my_attack_orders for non-active matches. Keep view names, row types, 18 client subscriptions, public match and durable membership/faction/standing contracts unchanged. my_ships changes query-builder semijoin to indexed identity -> match phase -> factionKey lookup with explicit match/slot checks. This preserves ownership and lobby availability but may change query execution/subscription cost: exact-head runtime profiles required; do not claim performance gains until measured. Material balances use indexed factionKey for owner resolution; attack orders use indexed own hulls and set membership. Underlying historical rows remain intact. New DB regression finishes a two-seat match, verifies three closed owned-world views, preserved rows/standings/membership and new lobby with same identity; real full profile checks these views close and durable rows remain. Existing strict A/B outcomes unchanged.
Public match catalogue and history query cardinality remain unresolved. Abandoned lobbies have create timestamp but no last-activity or expiry contract. Proposed future policy: explicit host cancellation + configurable idle TTL with authoritative renewal on meaningful lobby activity; preserve ID tombstone for stale invites, avoid treating socket disconnect as abandonment, verify active match never expires, bounded one-shot cleanup not per-tick scanning. No TTL chosen or enabled; no deletions or migration. Separate lobby discovery/member history needs coordinated client/schema changes; defer until reviewed to avoid destabilizing result reload/rematch.

## 2026-12-04 update
The earlier public catalogue and missing lobby lifecycle limitations above describe the old baseline, not current draft behavior. Canonical match is now private; public_lobbies and my_matches separate discovery and authorized history. At bfc03a5 real smoke passed cancellation and discovery invalidation. New one-shot lobby expiry exists, with true wall-clock proof pending. Cancelled/expired lobby world rows remain retained. See LOBBY_LIFECYCLE.md. The next step is non-destructive eligibility/count inventory and an explicit retention decision before deleting rows.

## Retention decision proposal (not enacted)

A read-only inventory helper (`spacetimedb/src/retention-audit.ts`) classifies all 29 current tables by durable metadata, runtime candidates and schedules using per-match indexes. It is not exported as an API or scheduled job. Tests generate finished and cancelled/expired fixtures, count rows and reject active/incomplete/ambiguous records or pending schedules. Counts are logical rows, not bytes or TeV. Construction schedules are discoverable via existing structure IDs; orphan schedules with missing structure rows require a separate reviewed integrity audit, not a claim of comprehensive cleanup safety.

Proposed launch policy, awaiting explicit approval:
- No supported replay system at launch. Final standings and authorized match metadata are retained; keep faction ledger for compatibility. Do not claim a replay can be reconstructed from a final world snapshot. If future replay/debug exports are required, design and validate that format first.
- Retain terminal runtime snapshots for an initial configurable 24-hour diagnostic grace period; no deletion enabled until policy approved and tested. Cancelled/expired never-started lobbies can use the same grace period; no game results, stats or rankings.
- Finished must have complete valid immutable standings and member/faction ledger. Cancelled/expired must have no gameplay or result. Legacy incomplete/ambiguous records remain untouched. Require no pending schedules; review orphan schedule integrity before deleting anything. Recheck eligibility and terminal age inside each future cleanup transaction.
- Future implementation: internal bounded chunked cleanup, one indexed match per task, dependency-first deletion, resumable cursor/progress and idempotence; no client deletion endpoint, no global per-tick scan, no automatic migration or backfill without review. Preserve durable rows and authorization permanently pending a separate account/data retention policy. Test repeated invocation, interrupted batches, concurrent active match isolation, results reload and rematch.
- Measure real isolated standalone row counts/storage before and after compaction and actual Maincloud energy separately when authorized. Fixture inventory alone is not a cloud cost estimate. No runtime cleanup, data deletion, scheduled job, schema migration or deployment was added by this proposal.
