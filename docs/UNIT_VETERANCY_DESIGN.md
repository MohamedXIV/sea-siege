# Unit & Structure Veterancy — deferred design specification

**Owner decision, 2026-12-06:** approved design direction, inspired by the unit experience systems of Company of Heroes and Men of War. Tracked by [#94](https://github.com/MohamedXIV/sea-siege/issues/94). **Do not implement now.** Resume in a dedicated future gameplay session after the owner explicitly switches scope. Current priority remains Theme A art production, modular assets, materials and lighting. The examples and engineering choices below are design candidates, not implemented rules or final balance.

Reference source reviewed at `d66e92d9f7f5743ca2e3a3c2d688604c5ae458ec` (PR #93 branch); current main at documentation time `35e564db2e42d3a026fe2055f2c5f9679b6558c2`. Refresh repository state and actual code before implementation. No gameplay changes, schema migrations, deployments, ranked activation or paid services are authorized by this document.

## 1. Purpose and core decisions

Give each ship or eligible operating structure an individual history within the current match. A seasoned crew should matter enough that saving a damaged veteran is strategically meaningful, but not enough to make an early lead irreversible. An Elite Gunboat is still a Gunboat, not a substitute for a Siege Monitor. A Workshop's repair capability gains strategic value because it preserves surviving experienced ships.

- Experience (XP) is earned by actual useful contributions, not idle time, commands issued or purchases alone.
- Each eligible entity progresses independently. Ships begin at base rank. A rebuilt/replacement entity is new, not a transfer of the old crew.
- Veterancy is **match-local**; it survives reconnect, repairs and refits, ends with destruction or match termination. Rematches start fresh. No permanent account combat-stat bonus.
- Human and AI entities use the same rules and earn XP from the same authoritative events. No hidden difficulty-specific XP multiplier.
- Rewards are role-specific, bounded, data-driven and visible in the world and inspector. Do not tie combat power to cosmetic purchases.
- Preserve the existing RTS loop, full battlefield visibility for authorized match members, deterministic bounded simulation, 2–4 public faction cap and eight-seat internal test capability.

## 2. Distinct progression systems

| System | Lifetime / scope | Source | Effect |
|---|---|---|---|
| Unit veterancy | Individual entity, current match | Actual role contributions | Capped crew efficiency / rank |
| Mechanical refits | Individual ship, current match | Existing resource purchases at Workshop | Existing mechanical specialization |
| Technology and infrastructure | Faction or structure, current match | Resource spend and tech/build progress | Existing/future gameplay capabilities |
| Player progression | Persistent account, separate future project | Points, achievements or approved progression | Cosmetic themes, emblems, pennants and markings |

Never use account rank, purchased cosmetic, visual theme or player emblem as a gameplay-authority key. Unlockable cosmetics and the future visual Theme B/C are not needed to implement veterancy. A ship can have a refit and veterancy independently. No XP purchases, rank transfers or persistent combat bonuses in the initial system.

## 3. Rank model

| Rank | Working name | Concept |
|---|---|---|
| 0 | Recruit | Newly produced unit, base stats |
| 1 | Experienced | Modest role-specific efficiency |
| 2 | Veteran | Clearly useful seasoned crew |
| 3 | Elite | Valuable survivor, still bounded by its role |

Working names and four levels are the accepted starting direction; exact thresholds, effects, numbers and visual glyphs require calibration. Use monotonically increasing integer thresholds and capped XP. Rank derives from XP, so storing both requires an invariant rather than two independently editable values. A single event can cross multiple thresholds; apply the resulting rank once. Rank never decays during the match; no penalty for retreat or repair. No further XP writes needed at saturation unless a separately justified metric needs them.

Suggested data definition: object kind, eligible roles/events, integer XP thresholds, source weights, per-event/per-window caps, rank effect profile, max XP, public rank projection and optional art marker reference. Reuse a typed, versioned simulation definition; Object Catalog projects it read-only. Do not duplicate stat constants in the HUD, bot planner or art files. Reject unknown kinds by default; explicitly list eligible structures.

## 4. XP sources and attribution

Candidate policy, to be tuned with actual match evidence:

| Contribution | Eligible source | Accounting requirement |
|---|---|---|
| Enemy damage | Combat-capable ships and Defense Cannon | Actual effective HP lost after armor/modifiers; exclude overkill, misses and invalid hits |
| Destruction bonus | Valid contributor to hostile ship/structure destruction | Single terminal award; deterministic contributor allocation |
| Assist | Other material contributors | Bounded recent actual damage credit; no credit for merely issuing an attack order |
| Resource extraction | Scout, Gunboat where supported, Salvage Rig | Actual resource credited from authorized operation; never attempted draw or passive idle |
| Repair/support | Operational Workshop, later eligible support units | Actual HP restored through valid paid repair; anti-farming policy required |
| Movement, waiting, command spam, production by itself | None initially | No XP |

Avoid last-hit-only incentives: damage gives direct credit and destruction can add a limited, shared bonus to legitimate contributors. An assist must not count the same HP damage a second time under a different event label except for the explicitly budgeted destruction bonus. Structures and ships may have different weights so cheap platform spam cannot outperform combat against useful targets. Initial policy should exclude passive Command Core income, Floating Platform construction and Shipyard queueing from XP unless future design justifies a real role contribution. Siege Monitor has zero current mobile harvest capability; do not award nonexistent actions.

### Combat edge cases

- Credit the projectile's authoritative source identity and source faction, not whichever unit is selected when impact arrives. A source that dies before impact does not regain rank or transfer XP to a new ship.
- Freeze combat effect values at the correct authoritative action boundary: projectile damage/range/splash modifiers at launch; impact uses stored projectile data. A mid-flight promotion cannot retroactively buff a shell.
- Splash counts actual HP removed from each valid enemy once, with bounded total credit. No self, friendly, neutral invalid-target, zero-damage, already-dead or out-of-match awards.
- Simultaneous hits, multi-target splash and destruction are processed deterministically with a stable tie order. Snapshot starting rank for simultaneous batch calculations; apply awards/promotions after accepted effects, not recursively within the same resolution.
- Assist ledger is optional for the smallest slice: if enabled, keep bounded contributor count/window per target, stable eviction/tie rules, clean on death and finalization. No indefinite full combat event history. Decide cutoff and split policy before coding.
- Proposed anti-snowball counterplay: modest capped extra destruction reward for an enemy veteran, funded by the same bounded kill budget; never grant an automatic catch-up stat boost or exploitable repeated reward.

### Economy and support edge cases

Award extraction from actual server-credited material units; account for deposit depletion, wallet saturation, fractional/integer conversion, rare-material weighting and elapsed-time caps. Don't award attempted draws, duplicated balance transfers, passive Core income or artificial repeated resource credit. If an extractor has base generation separate from actual deposit draw, decide explicitly which part earns XP. Role earnings need a separate cap/normalization so safe harvesting cannot max a frontline ship immediately. Repair rewards require actual paid restored HP, valid target and operational Workshop; avoid friendly-fire/self-damage repair loops, repair cycling and repeated repair of artificially inflated HP. Consider restricting initial repair credit to recent hostile damage and per-target caps; if attribution cannot be made safely and cheaply, defer repair XP until proven. No passive XP scheduler.

## 5. Role-specific benefits (proposed, not final)

| Entity | Candidate crew benefits | Guardrail |
|---|---|---|
| Scout | maneuver/turn efficiency, modest movement and extraction efficiency | scout stays fragile; no free resources |
| Gunboat | reload and turret handling | remains generalist; avoid overpowering heavy hulls |
| Siege Monitor | artillery efficiency, structure-engagement effectiveness | preserve cooldown, range/counterplay identity |
| Defense Cannon | targeting and reload efficiency | stationary defense, no movement effects |
| Salvage Rig | extraction/processing efficiency | bounded actual credit and resource economy |
| Workshop | repair efficiency | no free repair, no recursive XP from benefits |
| Future support vessels | their actual support role | define only when mechanics exist |

Prefer modest reload/turn/service improvements over large HP/damage multipliers. Do not invent accuracy or evasion stats without a separate game design: current combat has real projectile geometry, armor and range, not an arbitrary percentage hit roll. Changes to actual targeting, armor, range, max HP, collision or tech trees are not implied by the table. Initial slice can choose fewer effects than this design menu. Keep all derived values finite, positive where required and hard-bounded. Integer rounding for costs, damage and cooldown must be deterministic; never allow zero reload or negative costs. If HP bonuses are later considered, specify current HP/max HP transition without free healing, refit interaction and repair cap first.

## 6. Interaction with existing systems

- **Refits:** existing Reinforced Hull adds HP and High-Output Engine changes speed. Preserve their actual rules. Define one shared effective-stat derivation for server/bot/client display; calculate from base values and purchased refit plus the rank profile, never repeatedly multiply previously modified values. A proposed order is base → explicit refit → rank modifier → clamp/round; review each stat's stacking semantics. No existing refit rebalance by default.
- **Workshop:** repair does not reset veterancy. Existing ownership, connection, range, stop requirement where applicable, and costs remain enforced. Workshop tier is a purchased structure upgrade, not crew rank.
- **Production:** new ships start rank 0, with no inherited rank from yard, player or previous ship. No automatic advanced rank at spawn unless a future explicit design.
- **Movement and weapons:** effective speed/turn/turret/cooldown must be consumed by shared authoritative logic, not merely displayed. Preserve existing route/collision, targeting, scheduling and bounded delta. Update bot assessment to use the same effective stats where relevant; no new bot accounts.
- **End of match:** no awards once terminal/eliminated source is invalid; cleanup and retention follow existing policies. Historical result statistics, if desired later, are explicitly selected summaries, not a permanent per-tick XP log.
- **Reconnect/late join:** current rank is hydrated from authoritative state; no replay of past promotion FX. Existing live match identity/visibility rules unchanged. Rank indication never exposes private account metadata, enemy orders or resources.

## 7. SpacetimeDB architecture candidate

Source audit pointers (reviewed snapshot, not implementation): `spacetimedb/src/schema.ts` has private ship state, indexed match IDs and additive `ship_refit` precedent; projectile schema records source type/ID. `combat-reducers.ts`, `economy-reducers.ts`, `workshop-reducers.ts`, `bot-simulation.ts`, `sim/combat.ts`, `sim/ship-motion.ts`, `sim/economy.ts`, `sim/ship-refits.ts`, `sim/workshop.ts`, `visibility-views.ts`, `gemini-world-views.ts`, `match-cleanup.ts` and `index.ts` are starting audit locations. Before writing, trace actual scheduled damage/economy commits and shared human/bot paths, not only command entry reducers; verify all destruction/finalization paths.

Possible additive private tables keyed by entity type + stable ID (or separate ship/structure tables if simpler/cheaper), match index, bounded integer XP, derived rank or cached rank with invariant. No global public table. Missing row means rank 0 and XP 0, allowing old matches to remain compatible subject to migration review. Decide whether existing rows or additive sparse ledger is cheaper with actual write/subscription measurements; prefer sparse rows and avoid destructive migrations. Never infer entity identity from ID alone across namespaces. Validate match and owner membership at contribution commit; never accept client-supplied XP/rank or modifier values.

Aggregate accepted contributions per source in an existing authoritative transaction/tick, apply at most one XP update per source per transaction where a nonzero delta actually changes state; avoid duplicate writes if rank/XP already capped. Do not create an additional recurring XP timer, polling loop, per-frame reducer or unbounded event table. If private XP updates cause excessive view invalidations, keep exact XP owner-scoped and publish compact rank only when it changes in the existing authorized battlefield projection; measure actual SpacetimeDB view fanout before selecting architecture. Prefer one canonical rank representation and explicit lifecycle cleanup, no copied independent truth. No claim of zero cost: compare transaction counts, row writes, subscription bytes, CPU, storage and cleanup against baseline. Aim for near-zero additional idle cost.

No client reward authority: UI reads owner XP/progress and authorized rank, receives promotion via state change or bounded event if justified, and plays cosmetic audio/VFX locally only. Suppress hydration/reconnect/rematch historical replay, use reduced-motion/audio settings. Art never decides stats.

## 8. Art compatibility — immediate reservation only

Build future rank markers on the current modular asset pipeline (Gunboat A, Naval Rig 07, Dynamic Ownership 08). Optional part-local `rankAnchor`/region and neutral stencil mask, plus marker size/orientation; reserve a legible roof/deck/armor area without displacing player emblem, team markings or pennant. Examples: one/two/three chevrons, restrained veteran plate or worn rank stencil. Proposed visuals only; Recruit may have no marker. Markers follow part transforms, normal/AO/material treatment, and use shared sprite/mask assets rather than one ship texture per rank/owner combination. At gameplay zoom, distinguish rank by shape/count not just color; ensure no conflict with the owner's chevron patterns. Do not promise all ranks visible at all zoom levels; use existing inspector as complementary access. No active rank overlay, rank art variants, FX or HUD work required during current art production. Future promotion feedback may include small sound/flash and inspector detail, with no extra simulation tick.

## 9. Balance, exploit and capacity gates

The 12-minute match format means meaningful progression must occur within active play, but Elite should not be automatic. Tune from actual data rather than arbitrary numbers: compare first promotion time, rank distribution, max rank survival, XP sources, role representation, effective damage/economy differential, comeback frequency and duration. Use same seeds/difficulty/opponent pairs with veterancy off vs on, collect outcomes across multiple seeds and routes (Gunboat rush, defensive expansion, resource/Workshop strategy, Siege Monitor mixed fleets). Test both early lead and comeback, veteran survival vs replacement cost, safe harvest saturation, stationary turret farming, cheap targets, assist shares, enemy repairs and bot/human parity. Keep any threshold/modifier table explicitly provisional until reviewed. If positive feedback dominates, reduce caps/bonuses, adjust earning weights or defer certain sources; do not secretly nerf AI or change base balance. Record why each rule exists.

## 10. Future implementation sequence and acceptance

1. Refresh exact branch state, review this spec with owner in dedicated chat. Pin chosen rules, source event accounting, entity types, rank thresholds, modifier composition, data projection/privacy and budget. Decide combat-only first slice vs roles simultaneously; recommended initial combat pilot with Scout/Gunboat/Siege/Cannon before expanding extraction/support.
2. Add pure typed veterancy rules, rank lookup, capped XP accounting and effective-stat derivation. Unit tests: threshold boundaries, saturation, multi-rank crossing, no negative/NaN/overflow, deterministic ordering, refit composition, immutable base stats, unsupported kinds.
3. Add minimal additive private state and transactional actual damage/destruction accounting; tests for armor/overkill/splash/misses, simultaneous damage, dead source, duplicate delivery/retry, invalid/cross-match/friendly events, terminal cleanup, ID namespaces, rollback and legacy missing-row defaults. Bounded assist ledger only if its policy and cost proven.
4. Add economy/support awards separately using actual accepted credits/restoration; exploit tests for saturation/depletion, repair cycling, duplicates, idle time, aborted commands and role eligibility. Keep same human/bot rules.
5. Expose authorized rank and owner-only progress; real SDK multi-client tests for enemy rank vs private XP, reconnect/reload/rematch, late join if supported, match isolation, rank promotion and no historical replay. Integrate marker anchor and minimal feedback without unrelated HUD redesign.
6. Run exact-head Gameplay CI, unit/DB tests, typecheck/build/generated bindings, selected endurance plus real isolated Standalone browser verification. Validate actual matches including 12-minute limit and natural finish, repairs/refits of veteran ships, bots with all difficulties, seeded balance comparisons and capacity baseline. No software-WebGL hardware performance claims. Report exact counts/SHAs and owner review before merge.
7. Only after acceptance consider extra roles, other cosmetic marks, or progression linkage as separately scoped work. No ranked/social activation, maincloud publish, DB reset, production deployment or cost-bearing change without explicit authorization.

## 11. Open decisions / pause checkpoint

Unresolved: final names/glyphs, XP thresholds/weights/caps, eligible first-slice structures, kill/assist budget/window, repair hostile-damage attribution, refit/rank stacking per stat, whether HP/damage/range ever receive modifiers, data schema/index and projection strategy, UI/audio, balancing and capacity budgets. All remain explicit future decisions. No implementation or tests for veterancy have been run.

**Return to current plan:** continue Theme A buildings (Workshop, Shipyard, Salvage Rig and remaining structures), original native Aseprite modular parts, independent material maps, ownership masks/anchors and subsequent world composition/lighting proof. Theme B/C, cosmetic unlock system and veterancy remain deferred. Only reserve marker compatibility where inexpensive; never block current art on an unimplemented gameplay feature.
