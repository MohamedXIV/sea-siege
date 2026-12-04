# Strategic bots — endurance baseline and decision-budget fixes (Issue #12)

Date: 2026-12-04. Base: `a57ccd618321c7865f67dfb4ab3dc1eb99d7846d` (merged #42 gameplay). Independent of UI drafts #43–#68. No database schema/bindings change, no database publish/reset, no UI changes.

## Source audit

- `sim/bot-policy.ts`: pure deterministic intent selection, 4/2/1-second Easy/Normal/Hard cadence, 1/2/3 intent budgets. Existing real Iron, Oil/Alloy, refit, build, queue, move, defense/attack logic. Isotope has no spendable module yet.
- `bot-simulation.ts`: one internal 1Hz match scheduler; observations include own state and match-scoped public contacts/deposits. Authoritative dispatchers revalidate costs, ownership, placement, navigation and combat. Existing persistent attack reducer already handles chase, turret aiming and firing.
- `index.test.ts`: identity-free bot seats, one strategic scheduler, eight-seat setup and a single strategic tick, material gathering/refits, ownership and deadline regression. No full continuous eight-seat or bot-only run evidenced at this base.
- `BOT_MATERIAL_STRATEGY.md` and older status sections are historical; #42 was merged 2026-11-19.

## Baseline driver (before gameplay changes)

Commit `dc2825f08d7178102f87fa10e0aeb3ca58c33d3c` adds `spacetimedb/src/bot-endurance.test.ts` only.

The official module datastore harness drives the actual construction/economy/bot/motion/combat/deadline reducers on a fixed 100ms simulated clock. It uses a fixed world seed via isolated pre-start fixture preparation; production seed generation is unchanged. The bot-only fixture converts the bootstrap host faction to a server bot and removes its membership before start; no new production bot-only endpoint or mock client. This is not a live scheduler/connection simulation.

Default cases: 15 simulated seconds with one human seat and seven bots; twice replay the 15-second two-bot opening and compare ordered gameplay samples. Optional soak: two full 12-minute two-bot matches with replay comparison, and one full one-human/seven-bot match. Human seat is idle, not an interactive human playtest.

Each run logs BOT_SOAK with seed, seats, simulated duration, result, reducer call counts, wall time, bot transaction p95/max elapsed time, fleet/structure/queue/refit and resource counts. Runtime timings are NOT part of the replay comparison and are specific to this datastore harness, not Maincloud cost evidence. Invariants include bounded resource stocks, membership counts, deadline/standings and cancellation of key recurring schedules. The digest is a sampled gameplay projection, not a byte-for-byte dump of every DB table.

## Focused implementation

Commit `15addcad77c021c5a55a695577c55bd814b06a68`:

1. A bot sees its own typed persistent attack target. If that contact is still alive, the existing combat scheduler continues the task without another rejected aim/fire/duplicate attack intent taking a strategic slot. A stale contact may be replaced through the same authorized attack dispatcher. Ship and structure target IDs are separately namespaced in fire reservations.
2. Construction candidate checks rotate deterministically across pages of at most 16 origins per kind, instead of checking only the same first 16. Coverage applies to an unchanged frontier; dynamic frontiers can shift. The candidate snapshot is refreshed per due faction, and actual mutations still revalidate current authoritative state.
3. Cache immutable deposit coordinates once per strategic transaction and snapshot structures/hulls once per due faction for candidate validation. No change to legal placement rules, spending, cadence or difficulty budgets.

Four focused pure regression cases cover active-attack budget preservation, typed stale target replacement, independent ship/structure IDs and bounded placement page coverage.

## Run evidence — pending

No local execution, no exact-head typecheck/test or live SpacetimeDB measurement has been performed in this session. GitHub Actions runs were absent at the implementation SHA. No PASS claims. The baseline and improved commit are separately runnable.

From a clean checkout with existing dependencies installed:

```powershell
git fetch origin
git switch --detach dc2825f08d7178102f87fa10e0aeb3ca58c33d3c
npm --prefix spacetimedb test -- src/bot-endurance.test.ts
$env:SEA_SIEGE_BOT_SOAK = "1"
npm --prefix spacetimedb test -- src/bot-endurance.test.ts
Remove-Item Env:SEA_SIEGE_BOT_SOAK

git switch feat/strategic-bot-endurance
npm run db:typecheck
npm run test:unit
npm run db:test
$env:SEA_SIEGE_BOT_SOAK = "1"
npm --prefix spacetimedb test -- src/bot-endurance.test.ts
Remove-Item Env:SEA_SIEGE_BOT_SOAK
```

For first local checkout use `git switch --track origin/feat/strategic-bot-endurance` instead. The harness is in-memory; no running SpacetimeDB server or publish/reset is required. If full soak exceeds the explicit test time budget, measure and report it; don't label it successful. Check exact SHA and capture BOT_SOAK lines. App typecheck/build and actual live client tests remain separate gates; do not run live client acceptance against a mismatched module.

## Next measured increments (not implemented)

- Actual baseline and improved measurements first, then improve prioritization using those results: current policy spends early decisions on all eligible harvesting ships, advanced resources before Iron when affordable, construction before production, and repeated cannon/platform expansion after essential buildings. Fleet composition is currently mostly fixed by difficulty/ship count.
- Deliberate long-range offensive objective selection, economic reserve and mixed fleet roles. Current proactive approach only considers targets within 3x weapon range.
- Recover from rejected/blocked harvesting routes and persistent unreachable attacks (the live-target optimization is not a full stuck-order recovery mechanism). Add target progress/backoff and choose legal alternate approach cells through the existing authoritative rules.
- Deliberate workshop return and refit timing, including active harvesting order coordination. No invented Isotope spending.
- Live standalone measurements, actual human-vs-seven playtest and no extra sockets, workload scaling and egress/compute. Keep #12 open until acceptance is verified.

## Owner follow-up — directional defense, hard raids, lower transaction work

Owner enabled GitHub Actions again and specifically requested a near-zero-cost SpacetimeDB launch, purposeful defenses toward enemies/resources rather than the map void, and oppressive/aggressive higher difficulties. Implementation `ae8780d4e19c7b371e043a694fb2514ca1a726ee`:

- Pure spatial scoring in `sim/bot-strategy.ts`: local resource and core coverage, estimated approaches from public enemy cores/nearby ships, diminishing marginal coverage around existing cannons. Rear sites rejected unless they defend a previously uncovered local resource. Rig placements favor local deposits. Bounded candidate ranking checks preferred sites plus rotating remainder. Geometry is a cheap approximation, not a real route or LOS/chokepoint analysis.
- Defense caps 2/3/4 for Easy/Normal/Hard, defense expansion cap 24 platforms, production reserve equal to one gunboat after essential infrastructure. Prioritize missing shipyard, rig, then workshop rather than filling their pads with cannons. Hard uses long-distance persistent raid orders on available combat hulls (gunboats/siege), prioritizing enemy economy or siege core objectives. Scout not conscripted into this long-distance raid pass; close combat remains possible. Hard fleet mix no longer automatically becomes all siege. This is a first aggressive policy, not full tactical harassment/backoff or multi-ship coordination.
- Public enemy kind is already exposed by authorized battlefield views; no wallets, private harvest orders, route or secret enemy data. A ship near a deposit is merely a target heuristic. Same authoritative dispatch and prices.
- Reuse occupancy, connected surfaces and deposit index for all preview placement checks on an immutable per-bot snapshot; normal authoritative validation still fresh on actual build. Skip terrain decode if no bot decision is due, eliminate repeated world scans for per-faction ship/structure previews, skip unaffordable/already-built preview types. Score each location once before sorting. No increase in cadence, transaction count or new schema; actual cloud compute/egress savings remain unmeasured.
- GitHub Actions baseline candidate (before directional AI): [run 47323451959](https://github.com/MohamedXIV/sea-siege/actions/runs/47323451959), exact head `5eb73e346b91f7f74a97d3ddbccfc41bd29c4429`: DB typecheck pass, 182 unit pass, 65 DB pass (2 full soak skipped); build failed because ignored generated bindings absent. Directional candidate [run 47323786607](https://github.com/MohamedXIV/sea-siege/actions/runs/47323786607), exact head `ae8780d4e19c7b371e043a694fb2514ca1a726ee`: DB typecheck pass, 187 unit pass, 65 DB pass (2 skipped); build failed on same missing bindings plus unused local variable. This follow-up fixes that variable and configures pinned 2.14.0 CLI from the official release asset with verified SHA-256 (both SDK lockfiles resolve 2.14.0), offline codegen and opt-in full soak in CI. Follow-up exact-head results still pending. No publish, real runtime or live client verification.

## Endurance runner correction and stalled-raid recovery

Prior exact-head run [47324047714](https://github.com/MohamedXIV/sea-siege/actions/runs/47324047714) at `61bc3f87c07509227c9354dd441730b1b38d1cc1`: 187 unit, 65 DB smoke, DB typecheck, generated bindings and production build passed. All four endurance assertions passed (two full replays and one eight-seat match included), but Vitest reported an unhandled worker RPC `onTaskUpdate` timeout after the long synchronous simulation; exit 1, therefore NOT an accepted gate. The driver now yields between transactions every 100 simulated steps, preserving the fixed clock and assertions, and writes diagnostics via Node stdout rather than module console.

- A bot with a persistent attack, no route, no engagement geometry and no shot/order progress for 12 seconds may select a different public target. A navigating or engageable attack is retained. With no alternative the existing order remains; failed bot chase attempts back off to 3 seconds, human failure delay remains 1 second. No schema changes or new scheduler. This does not solve every blocked movement or resource order; there is no durable target blacklist.
- Zero-length chase moves no longer count as successful routing. Combat reuses collision bodies until an impact mutates them; unchanged auto-aim bearings avoid an unnecessary row update. No physics, damage, projectile ordering or client trust change. Actual cloud cost reduction not yet measured.
- Two pure regression tests cover stall eligibility and alternate target selection. Exact-head CI required; no merge or deployment.

## Footprint planning redesign — owner explicitly permits replacing weak legacy implementation

[Green exact-head run 47329472840](https://github.com/MohamedXIV/sea-siege/actions/runs/47329472840) at `a78d3d4764db64259d3c33e3d3c782a2493e33de`: 189 unit tests, 65 DB smoke tests, production build, all four endurance tests including deterministic full replay passed. Diagnostics revealed poor strategic outcomes despite green correctness checks: two-bot match 216 structures/1 ship remaining, 8-seat match 311 structures/24 ships, zero refits in either. 8-seat driver made 7,170 combat, 3,730 motion, 719 economy, 719 bot and 520 construction calls; bot p95 16.74ms, max 40.79ms in the test harness, not Maincloud costs.

Replace generic platform fallback with a bounded, stateless mounted-footprint planner: select one missing functional building, find an anchored viable footprint, prioritize completing existing pads, reserve the total cost, build only missing support cells, then mount the actual structure. Check public terrain/deposits/occupancy/connectivity; authoritative placement still revalidated. Pending construction counts toward goals. All platform expansion capped at 24 per bot (including initial decks), not just defense. Scout replacement before optional combat production; bounded fleet targets 6/10/14 include queued hulls; economy scout avoids optional out-of-range pursuits. Caps and goal priority are initial tuning choices, not human restrictions. Soak now asserts platform bounds and reports peak structures/ships and final structure kinds. No new persistent state or schedulers. Footprint search is not a guarantee of navigable launch/harvest routes; waiting, temporary blockers and inaccessible goals still need review. Exact-head validation required.

## Service trips and bounded raid assignment

Prior exact-head green run 47330876178 confirmed footprint planning (193 unit, 65 DB, 4 full endurance). The remaining refit issue is structural: the old adapter only offered upgrades to vessels already at a workshop. New service logic filters affordable recipes, considers owned operational workshops, retains current attack/route orders, chooses one stationary eligible service candidate when no affordable in-range or inbound candidate exists, selects a collision-free cell within the actual workshop tier radius (not its solid center), and issues a normal move. A service move can interrupt stationary harvesting, but not an attack or route; the same refit purchase and station checks still apply. Refit/approach decisions precede optional hard raids. No teleport, extra schedule, or persistent mission row. Berth rotation is bounded; connectivity is not guaranteed until normal movement validates the route. Inbound detection is heuristic. No repair or forced retreat implemented yet.

Hard raid selection now counts own active and proposed persistent attacks by typed target key. Soft saturation after two ship attackers or three structure attackers encourages distributing subsequent hulls while still concentrating attacks; it is not synchronized squad movement. Soak records distinct observed ship+refit purchases after each bot tick, so destroyed hulls do not hide prior purchases. All choices and new tests require exact-head verification. No cloud publish.

## Tactical recovery and paid repair
Previous exact-head 1c96e49 / run 47331617722 green: 196 unit, 65 DB smoke, build and 4 endurance. Two-bot replay observed 2 refit purchases; eight seats observed 10 and finished by domination at 287.6s (Hard slot 5), not deadline. This is one seed, not a difficulty acceptance benchmark.
New recovery policy uses max HP including installed hull, normal retreat <=25%, hard <=45%, easy only nearby repair; stationary in-range service below 85%; reserve scout cost except critical wounds. A bounded candidate selection allows one retreat toward an own operational workshop, inferred inbound state from actual route target, no new schema/clock. Retreat may replace an attack/route only after shared movement validation succeeds; repair uses shared dispatchWorkshopRepair and current wallet. No free healing. A damaged inbound vessel is not retasked by local combat policy. Healing quote uses tier rules and limits. Refit is deferred while recovery is in progress. Added pure threshold/priority checks, real reducer paid-repair test, harness observes HP increases net of hull upgrades per bot tick. Limitation: route target is a heuristic, not a persisted recovery mission; berth validity is not route reachability; no threat-aware safe harbor choice or synchronized regroup yet. Exact-head CI required.

## Resource denial and territorial pressure
Prior exact-head a9749f0 / run 47334560459 green: 198 unit, 66 DB smoke, 4 endurance. Two-bot replay observed 164 repairs / 9840 HP / 7 refits; 8-seat match ended 373.6s domination by Hard slot 5, with 49 repairs / 2834 HP / 8 refits.
New Hard-only territorial picket: require operational yard and at least 3 combat hulls; select one healthy gunboat for stocked public deposit outside home cannon radius and near enemy territory. Score material value, remaining stock, distances to both sides; choose home-facing water cell with LOS to node and outside visible hostile cannon range. Preserve a viable existing position/inbound destination, otherwise bounded candidate search (3 sites, 3 vessels, 3 legal alternative berths); actual movement uses shared route validation. No resource ownership, exclusive harvest, phantom blocker, new table or scheduler. Picket may fight local targets and is released when no longer useful; other combat hulls raid. Hard raid scoring now precomputes public resource pressure for harvest-capable enemy ships inside actual harvest range; Oil/Alloy weighted above Iron, isotope lower (optional usage). Proximity is not proof of harvest. Reuse per-bot snapshot for frontier previews; dispatch revalidates fresh. Harness diagnostic resourcePicketRouteStarts is a conservative geometry proxy for newly routed hard gunboats to off-center deposit berths outside workshop service (may include unrelated moves; not direct intent tracing). Not a complete territory/supply blockade, no guarantee of route connectivity; thresholds initial. Exact-head verification required.

## Combined arms — initial pairing and rendezvous

Prior exact-head da07d06 / run 47336165339 passed 202 unit, 66 DB smoke and 4 full endurance tests. Eight seats: Hard slot 2 domination at 569.6s, 24 resource-picket-like routes (geometry proxy), 30 repairs / 1800 HP, 8 refits. Two-normal replay unchanged. Single-seed results are not a difficulty benchmark.

Hard-only combined-arms plan (bot-fleet.ts) uses actual healthy owned Siege and Gunboat positions, public structure objectives and hostile ships. Exclude territorial picket, selected recovery/refit and inbound recovery vessels. Nearby pair launches ordinary persistent attacks together if two strategic order slots remain; Siege attacks an important structure, Gunboat screens nearby hostile ship or shares structure target. Can reinforce an existing Siege attack without reissuing it. Distant available escort can rally to collision-free water near stationary Siege, which holds while escort moves; no repeated movement on an inbound route. A 12s rally / 4s release window based on relative match time bounds waiting without a persistent mission; if no escort/valid berth, normal raiding remains available. Local combat and service keep priority; no extra clock, schema, client API or rule changes. Tests cover pairing, exclusion, screening, rally/hold, release, fallback, and action budget. Endurance records ticks with nearby attacking Siege/Gunboat (geometry proxy, not confirmed coordinated order count). Limitations: no movement formation guarantee, no shared path, no combat chase synchronization; once released, ordinary target pursuit may separate the pair. Thresholds provisional. Exact-head verification required.

## Threat-aware navigation — fixed cannon exposure
Previous exact-head 5d413f6 / run 47343784458 green: 206 unit, 66 DB smoke, 4 endurance; eight seats Hard slot 2 domination at 339.8s, 60 combined-arms-like ticks, 15 picket-like routes, 12 repairs, 5 refits. Same two-normal replay outcomes. Metrics are geometry proxies and one seed is not difficulty evidence.
Hard-only weighted A*: optional nonnegative destination-cell penalty, octile heuristic remains consistent, geometric lengthCells preserved. Operational hostile fixed cannons add LOS/range-weighted soft cost (2.5 per cannon, max 6 per cell); friendly/offline guns ignored. Field lazily computed per faction per reducer only when a route is needed, memoized per visited cell. Applied to strategic movement, attack chase, and collision reroute; shared move validator ignores supplied cost for humans. No new public reducer args, schema, scheduler or extra A* pass. Existing search expansion budget remains map size. Memoize walkability within each immutable A* search to avoid repeated collision checks. Normal/easy retain unweighted path selection. Four pure regressions cover detour, physical distance, terrain shelter, enemy/online checks, bounded overlap, mandatory dangerous corridor, unchanged human route, blockers and occupancy cache. Caveats: not predictive ship threat or damage simulation, no proactive rerouting solely due to changed threats, costs not hard exclusions; weighted search may expand more cells despite cache. Exact-head CI and runtime workload evaluation required.

## Strategic base defense response
Prior exact-head 55b722f / run 47349242735 passed 210 unit, 66 DB smoke, 4 endurance. Eight seats ended at 287.4s by domination, Hard slot 5; 38 repairs, 58 compatible combined-arms ticks, 5 picket-like routes. Strategic P95 7.33ms versus prior 4.24ms; different simulated battle histories and runner timings, not an isolated A/B cost measurement. 
New bot-defense.ts assesses actual public ship kind/position, terrain LOS to own complete core/connected production/economy/service assets, estimated weapon DPS pressure, and actual own core HP. Covering operational cannons reduce demand (count each once), active healthy nonstalled defenders are counted, then nearest effective healthy combat ships are assigned to threaten/attack intruders. Normal max 1 defender/recall; Hard max 3 committed and 2 recalls per decision; Easy unchanged. Preserve economy scouts and recovery priority; active raids may be replaced via normal shared attack dispatcher, never same-target reissued. Core emergency below 55% biases response toward direct threats. No enemy private orders or artificial reinforcements. Five unit regressions including fix to fleet cap accounting across multiple yards; real reducer test for replacing remote structure attack with defense. Harness diagnostic defenseRecallProxy measures changed structure-to-ship orders near own core, not confirmed intent telemetry. Thresholds provisional; this is reactive reinforcement not persistent defensive missions; pursuit can continue outside base after intruder leaves, and cannon credit/DPS are heuristic. No schema, scheduler, merge or publish. Next focus multi-seed difficulty/workload evidence rather than new features.
