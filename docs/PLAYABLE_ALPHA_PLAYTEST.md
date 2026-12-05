# Playable Alpha — player journey acceptance (#23)

## Scope
Return to the actual game. No new online services, asset overhaul, balance tuning, or public activation. Parent exact f339e308 Gameplay CI green (287 unit, 191 DB, 4 endurance); #69 merged, unified #89 remains draft.

### Automated reducer journey
`spacetimedb/src/playable-alpha.test.ts`: public profile, createMatch, addBot(normal), startMatch, full open battlefield, platform/shipyard, real scout movement to a local Iron deposit and harvest, build Gunboat, persistent attack order and actual weapon fire, finish by normal authoritative domination/deadline, personal standings/placement/unranked stats, no rating, second fresh match. No test-only writes to gameplay rows, health, materials or coordinates. Manual harness clock and explicit scheduled reducer delivery (one-shot cleanup emulated) are not real socket or wall-clock evidence. New exact CI pending; capture PLAYABLE_ALPHA_JOURNEY marker and fix failures, never weaken the gameplay assertions.

### Real browser + SDK checklist (NOT RUN)
Use a disposable local DB, locked SpacetimeDB 2.14.0 CLI/server, clean integration checkout. Never publish/reset existing or cloud data. Follow existing local setup documentation. Keep account token stable during reload; use separate browser profile for second human. Record exact commit, CLI version, seed/match IDs and evidence.
1. Quick Play -> active 1v1; no fake client, correct factions, full terrain/resources/opponent; confirm HUD and minimap.
2. Build a platform and shipyard, check ghost/selection/cost/timer and connection; move Scout to local Iron, harvest and observe reserve/balance. Queue Gunboat; verify paid order completes and spawn fits. Record time to first decision, first harvest and first produced hull.
3. Select/command Gunboat, attack enemy; observe travel, turret, shells, impacts, health and destruction, stop/retarget. Check whether input or camera feels clumsy. Don't bypass via dev globals/SQL.
4. Play to actual victory/defeat or 12-minute result. Check final standings, rematch fresh world, previous result, no stale selection/projectile/command state. Record cause of victory, pacing, unclear feedback, AI fairness, frame pacing.
5. Repeat with 2 humans, then reconnect and 3/4-player lobby. Check unauthorized outsider view, closed lobby and personal history; desktop first, Android next. Keep public Ranked, Chat, Party disabled. Separate positive real runtime acceptance remains required for those candidates.
6. Run exact client suite and existing isolated runtime scripts; full browser and human play cannot be replaced by harness. No main merge until integrated runtime evidence. Record observations before any balancing or art changes.

## First journey finding
Initial CI typecheck identified a harness-only misuse of the relational myMatches query builder; fixed in 29d9c00 by reading canonical match IDs in the isolated test (no gameplay mutation). CI 47537792975 then reached real movement, harvesting, fleet production, actual weapon fire, finish, placements and stats, but failed terminal combat-schedule drain. A domination finish can retain the current combat timer because the pre-impact cannon snapshot is nonempty. Now stop and delete the current timer immediately when the same reducer closes the match; do not run the active-work retention branch. The full journey assertion remains unchanged. Exact new CI pending.

## Real SDK journey runner (prepared, not executed)

From a clean Linux x86_64/WSL checkout with Node 22:

```bash
npm ci
npm ci --prefix spacetimedb
bash scripts/run-isolated-runtime.sh --playable-only
```

Use `--archive /path/to/verified.tar.gz` to reuse the locked 2.14.0 archive and save bandwidth. The runner refuses an occupied localhost port 33017, starts a fresh isolated server under temporary HOME/data, publishes only `sea-siege-playable-alpha-ci`, and drives the production SpacetimeClient over real WebSockets. No accelerated time or production fixture. It waits for actual match completion and launches rematch; report retains milestone timings or failing stage. Marker REAL_PLAYABLE_ALPHA_JOURNEY required to pass. This test is opt-in, not part of Gameplay CI, and still cannot replace human browser input/rendering/audio/feel acceptance. Do not claim it passes until executed.
