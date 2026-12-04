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
