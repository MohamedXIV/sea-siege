# Launch capacity and deferred offline mode

**Owner decision — 4 December 2026. Accepted direction; documentation only.**

## Release scope

- Initial public release: maximum **four total factions per match**, including human players and AI bots. This is a launch capacity limit, not a redesign of the simulation.
- Retain existing eight-faction engine capability and deterministic/endurance tests. Do not remove eight-seat world generation, AI, gameplay or validation work. Revisit publicly enabling larger matches after launch traction, measured capacity and sustainable revenue.
- Keep current SpacetimeDB online-authoritative architecture, including human-vs-AI games. Do not begin an offline implementation now.
- When implementing the launch cap in a later focused change, use one data-driven release configuration, enforce it authoritatively for new public match creation, expose supported options in the client, and preserve existing matches and internal eight-seat validation. Do not silently truncate existing lobbies or teams. Test two-to-four factions under actual launch workloads; prior eight-seat tests remain useful but do not quantify four-seat Maincloud energy savings.

## Deferred opportunity: offline skirmish

Offline versus AI is feasible in principle because navigation, collision, economy, combat, construction, victory rules and strategic policy already include reusable pure TypeScript. It is NOT currently supported. Database-bound reducers, orchestration, scheduling, state ownership and client integration require substantial work before a standalone local match is possible.

Future architectural direction only: extract a shared simulation core and use a local runtime (potentially Web Worker + IndexedDB) alongside the authoritative SpacetimeDB adapter, retaining the existing Phaser/React presentation and validating parity under fixed seeds/commands. Offline results must not automatically become trusted competitive results. No commitment to a worker/storage implementation or release date; reassess on real devices and actual demand. No prototype, refactor, second development track or offline dependency in the present milestone.

## Current priorities remain unchanged

Finish the strategic bot/backend hardening branch, verify historical view closure, separate public lobby discovery from private match history, handle abandoned lobbies and review completed match retention, then pursue bounded authorized Maincloud measurement, human playtesting and final integration. Preserve UI/UX freeze. The four-faction release cap is a small subsequent implementation task, not permission to derail this sequence.

The motivation is a near-zero-cost launch: reduce potential per-match work and later avoid server simulation for solo sessions where possible. A four-faction cap alone is not a guarantee of halving energy consumption or remaining within Free credit. Until a real offline runtime exists, solo AI matches continue consuming cloud resources when hosted on Maincloud. Budget and admission controls must rely on measured usage.

No gameplay, schema, deployment, CI configuration or runtime capacity change in this documentation decision.

## Implementation candidate
Shared MATCH_CAPACITY sets min 2, public max 4 and engine max 8. Public createMatch enforces the release limit; UI lists 2/3/4 total factions and new rematch creation clamps older larger matches to 4. Existing lobbies/matches retain original slots, join/start/bots operate under stored capacity. Engine creation helper not exposed as a reducer; deterministic tests use it directly for larger fixtures. Locked local runtime tests publish a separate temporary source copy with eight-seat cap; no public bypass or test mode in production, no modification of checked-out policy. Original release DB smoke verifies rejection and successful four-slot creation; shortened retention canary verifies real four-faction match outcome. Pending CI, not production/launch energy evidence. Further real four-seat workload and human playtest required.

ba6bd86 validated public capacity and isolated retention canary in Standalone smoke 47428737921; both crossover orders and gameplay validation passed, full 8-seat profile pending at review. Admission guardrails documented in MAINCloud_LAUNCH_BUDGET.md; real normal-duration four-faction load remains a separate gate.

The `5` Standalone load profile now measures five four-faction matches against the unmodified release module and actual admission cap, preserving 1/10/20 eight-seat stress, five eight-seat full matches and both eight-seat crossovers. No cloud benchmark, human playtest or release claim.
