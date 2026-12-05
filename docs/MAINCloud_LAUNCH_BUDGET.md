# Maincloud launch budget — measured inputs, not a billing quote

Reviewed 2026-12-04. Sources:
- https://spacetimedb.com/pricing (public plan credits and resource equivalents)
- https://spacetimedb.com/blog/all-new-spacetimedb-pricing (2025-12-16; six billed dimensions)
- https://spacetimedb.com/docs/how-to/deploy/maincloud/ (dashboard and deployment)

Maincloud Free $0/month: 2,500 TeV; Pro $25/month: 100,000 TeV; Team $250/month: 250,000 TeV. Pro/Team excess 2,592 TeV/USD. Credits are shared across resources, not separate quotas. Public equivalents: 12.5 GB egress OR ~3M typical function calls OR ~0.9645 GB stored for a month per 2,500 TeV. Compute actually bills CPU instructions, index seeks, bytes read/written, not a flat fee per call. Table storage is time-weighted. Standalone timing cannot map directly to billed compute.

## Measurement inputs
- Active crossover a3718e5 run 47387403204: 12.8436 and 12.9168 kB/s mean received compressed application WebSocket payload per full client during two 20-second active windows per runner. Combined descriptive mean 12.8802 kB/s. No WAN, headers, or vendor metering equivalence. BAAB coverage gate failed; both reports valid observations, not full qualification.
- Earlier five-full d9c5419 run 47375786296: 33,829 motion + 33,388 combat + 3,485 bots + 3,479 economy + 700 construction + 3 deadline = 74,884 scheduled invocations in sampled windows for five natural matches, combined duration ~3,489 seconds. Initial startup and snapshot boundaries not fully represented. Roughly 21.5 calls/match-second; use 22 for scenario arithmetic, not measured cloud energy.
- Assume 12 minutes per match, 13 kB/s per player (decimal bytes), 22 typical function calls/s per match. One player session = one participant in one match, not a unique monthly active user. Ignore start/lobby/reconnect and storage in initial two-resource illustration. No active Maincloud data queried.

## Illustrative two-resource model
egress GB = playerSessions * 13,000 * 720 / 1e9
matchCount = playerSessions / averageHumansPerMatch
estimated calls = matchCount * 22 * 720
egress TeV = egressGB * 200
typical-call proxy TeV = calls * (2500 / 3,000,000)
proxy total = egress TeV + typical-call proxy TeV
Pro illustrative bill = 25 + max(0, proxy total - 100000)/2592.

| Monthly player-sessions | Average humans/match | Egress GB | Typical-call proxy TeV | Egress TeV | Combined proxy TeV | Pro proxy USD |
|---:|---:|---:|---:|---:|---:|---:|
| 500 | 1 | 4.68 | 6,600 | 936 | 7,536 | 25 |
| 500 | 4 | 4.68 | 1,650 | 936 | 2,586 | 25 |
| 5,000 | 4 | 46.8 | 16,500 | 9,360 | 25,860 | 25 |
| 50,000 | 1 | 468 | 660,000 | 93,600 | 753,600 | 277.16 |
| 50,000 | 4 | 468 | 165,000 | 93,600 | 258,600 | 86.19 |
| 50,000 | 8 | 468 | 82,500 | 93,600 | 176,100 | 54.36 |

Bandwidth alone at 13 kB/s uses 9.36 MB/player-session; ~1,335 player-sessions exhaust Free credit if ALL energy goes to egress. Two-resource proxy suggests ~165 solo or ~483 four-human sessions within Free, before other costs. Eight-human traffic and command behavior have not been profiled; do not treat this sensitivity row as measured. Real cloud egress can differ, function-call proxy is not a rigorous upper/lower bound. The Pro proxy is not a prediction or guarantee. More matches per player multiply usage. Other projects may share account credits.

## Before launch
1. Confirm actual billed energy by resource on an explicitly authorized isolated Maincloud canary; no production publication/reset. Capture dashboard deltas and idle baseline, single full match, then moderate concurrent matches; cap duration and credit consumption.
2. Retention audit: deadline/domination close active views and remove periodic schedules, but completed world/faction/history rows can persist. Verify all end-state tables and storage growth. Design explicit retention with immutable standings and agreed replay/history semantics; do not delete data without reviewed policy. Inspect public match lobby subscription and old memberships as accumulated history grows.
3. Budget alert/admission strategy before public launch. A healthy standalone 5-match run is not a cloud capacity guarantee. Use measured energy per player-minute and per match-minute, report other account consumption. Do not assume 50,000 installs equals 50,000 sessions.
4. Human playtest and balance: active workload still synthetic. Measure realistic mobile connections, full match payload and performance, including construction/production and repeated sessions.

## Owner launch scope update — 4 December 2026

See [Launch capacity and deferred offline mode](LAUNCH_CAPACITY_AND_OFFLINE.md). Four total factions at initial public launch; retain internal eight-seat validation. Offline AI deferred, not a launch prerequisite. Existing numerical scenarios are historical sensitivity estimates, not measured four-seat billing. Re-profile four-seat workload before projecting real savings. No change to current server authority or public capacity in this documentation commit.

## Admission guardrails candidate (2026-12-04)
Conservative draft defaults pending actual cloud energy: 5 simultaneous active matches, 20 open lobbies, 3 open and 2 active hosted matches per identity, 30 accepted lobby creations per UTC hour globally, 6 per identity per UTC hour, 20 accepted starts per UTC day globally. These are product/config choices, NOT a calibrated Free-tier guarantee; 20 starts/day is a ceiling not a target. Use phase index and short-circuit counts, one private admission_window table for accepted-transition fixed windows, no per-tick global scan. Counts and creation/start commit atomically; denied starts leave lobby intact, cancellation cannot refund rate quota, terminal phase frees concurrent capacity. No public override, no automatic reset job. Old matches counted by phase and not forcibly stopped. One persistent creation counter per identity is a remaining retention/abuse consideration. Limits cover host allocations, not guest membership, raw rejected calls, repeated commands, sybil identity creation, websocket egress, or all billing dimensions. Fixed UTC windows permit boundary bursts; provider billing alert/kill switch and metered energy budget still needed. Isolated eight-seat benchmark variant increases global limits, not public release. No Maincloud publish, account credits accessed, or cost guarantee.

## Release workload validation candidate
Existing Standalone profile `5` now runs the unmodified release database with five concurrent four-faction matches (1 real SDK client + 3 server bots each), 30s warmup and 60s measured load. Before measurement a sixth host creates a lobby and is denied start by the server; cancellation and disconnect leave five active matches. Existing 1/10/20 and 5-full remain eight-seat engine runs, and ABBA/BAAB retain five eight-seat human/bot workload. The profile change is explicit in logs (`releaseLoad`, `slotsPerMatch`) and not an apples-to-apples regression comparison with older 5-profile eight-seat metrics. Maincloud energy not inferred. Tests pending.

## Four-faction release load evidence — e61a53a
Run 47432088813 job 145387864458 passed (5 concurrent four-faction matches, 5 idle SDK hosts + 15 bots, 60.010s measurement). REAL_ADMISSION_CAP rejected sixth start. Motion 8.952Hz, combat 9.822Hz, economy 0.990Hz per match; scheduler delay p95 bucket upper 5ms for each; zero late fraction under test definition; within-budget. 6,333 scheduled invocations / 300.05 match-seconds = 21.11/s. Mean compressed received bytes per SDK host = 7.31 kB/s (range 5.52–9.24); outsider 0 measured payload. This is a short local observation, no active human commands or four-human fanout. 7.31 kB/s ×720s ≈5.26 MB/session; 21.11 calls/s ×720 ≈15,199 calls/match. Illustrative two-resource proxy at historical pricing above = ~1.05 TeV per SDK session + ~12.67 TeV per match; 20 solo starts/day ×30 days ≈8,230 TeV, already above Free even before other dimensions. Not a billing estimate. The daily limit is not a free-plan target. Review actual energy before launch, do not assume the 8-seat active-crossover numbers are directly comparable. Gameplay 227 unit / 84 DB passed; real retention canary still passed; long full profile pending at inspection.

## Operator admission pause candidate
Private admission_control singleton id=0; absent row open for migration compatibility. Owner-only SQL writes (no exported admin reducer/first-caller bootstrap). Pause blocks create/start/new human join/add bot before allocations, existing membership lookup remains idempotent, cancellation/removal/expiry/results/retention and active matches continue. No quota reset or automatic resume. Validate owner SQL and outsider read/write rejection on isolated Standalone before relying on it. SQL DML syntax checked against SpacetimeDB v2.14.0 upstream crates/smoketests/tests/cluster/sql.rs. This does not terminate sockets or all resource use. Production owner key must remain out of client bundles, use trusted operator terminal and dedicated database. For a newly created isolated canary only, initialize id=0 paused=true via owner SQL, verify, then use UPDATE (do not insert twice). Example commands after explicit cloud approval and pinned authenticated owner CLI:

    spacetime sql --no-config --server maincloud CANARY_DB "INSERT INTO admission_control (id, paused) VALUES (0, true)"
    spacetime sql --no-config --server maincloud CANARY_DB "SELECT paused FROM admission_control WHERE id = 0"
    spacetime sql --no-config --server maincloud CANARY_DB "UPDATE admission_control SET paused = false WHERE id = 0"
    spacetime sql --no-config --server maincloud CANARY_DB "UPDATE admission_control SET paused = true WHERE id = 0"

CANARY_DB is a placeholder, not an existing database or permission to publish. Confirm identity/endpoint before command. Do not use DELETE to reopen or share owner token. No automatic provider billing callback.
