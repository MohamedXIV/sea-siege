# Sea Siege — Object Catalog & Art Production Foundation

Owner direction, 2026-12-06. Learn from the companion RTS project's object/asset catalog and iterative Aseprite workflow, not its land-unit mechanics, private authoring backend or exact tile proportions. This first candidate is read-only and not a production asset replacement.

## Owner decision — legacy visual reset (2026-12-06)

All existing runtime world art, including the Gemini-derived procedural ships, buildings and environmental visuals, was temporary placeholder work for gameplay and technical validation. Preserve it as a historical reference and working fallback, not as a mandatory silhouette, proportion, palette, architecture, source density or visual-size target. Pilot 01 is also a revisable study, not an approved design or a constraint on future work. Start from each object's actual role, capabilities, gameplay stats, and the Water Dystopia identity; explore original designs and shared proportional scale before committing to production assets. Do not retain a shape merely because it already exists.

The current 40 logical px/cell and authoritative collision/placement rules are an engineering baseline, not an artistic size prescription. Evaluate visible bodies, weapon overhang, spacing and clearance independently of legacy drawing dimensions. If a better visual design requires a change to authoritative geometry, record the discrepancy and propose a separate reviewed gameplay change; never silently resize collision or change balance in an art pass. Keep the current playable fallback until replacement art is reviewed and validated. No legacy artwork or pilot receives inherited acceptance.

## Owner decision — three expandable visual theme seeds (2026-12-06)

Gunboat Studies 06 (three original native Aseprite studies) is the first owner-approved **visual direction reference**, not production asset acceptance. Retain all three distinct shape families as future faction-art/theme seeds. Start production with only one available-by-default theme; reserve the other two as future unlockables. The roster of themes may expand later.

| Stable working ID | Art reference | Distinctive character | Planned status |
| --- | --- | --- | --- |
| theme-a | A-17 Wedge | German WWII-era engineering influence: faceted armor, sharp geometric mass, disciplined industrial construction | Starter, sole current production target |
| theme-b | B-42 Cast | American WWII-era engineering influence: rounded cast volumes, robust practical machinery, bulky pressure housings | Reserved future unlockable; documentation only |
| theme-c | C-08 Split | British WWII-era experimental engineering influence: eccentric split/offset forms, unusual but functional machinery, asymmetric construction | Reserved future unlockable; documentation only |

A/B/C are working theme IDs, not final faction names, historical nations, or player/team ownership slots. All share the grounded maritime dieselpunk world, muted weathered industrial materials, mechanical weight, original designs and readable top-down silhouettes. No plastic/fantasy look, historical insignia or obligation to copy legacy shapes. Preserve each distinct design character rather than recoloring a shared hull. Learn from the successful Study 06 direct Aseprite workflow; retain the local native study archive as a review reference (not committed asset binaries).

**Scope now:** theme A only. No additional B/C asset production, faction-specific stats or mechanics, unlock system, economy, entitlements, UI, persistence, migration or runtime changes. No unlock conditions, monetization, gameplay divergence or release date decided. Future themes remain separate from match ownership colors and existing faction-slot authority. Keep existing object IDs/stat sources; eventual visual variants can reference the same object definitions. The owner accepted the direction, not all assets, scale/collision, lighting, rigging, or production release gates. Continue visual experimentation; no final Visual Bible yet.

## Owner decision — diegetic ownership markers and cosmetic unlockables (2026-12-06)

Ownership must be readable on ships and structures themselves, independently of HUD, labels and health bars. Use a layered visual identity:
- **Primary emblem (required):** a recognizable player/operator insignia on a sufficiently large, camera-visible armor plate, deck, turret roof, building roof or sign panel. Integrate it into the material and construction of the object, not a floating UI sticker.
- **Secondary ownership color (required):** restrained painted panels, stripes, chevrons, bands or trim. Retain neutral material identity; no full-body team recolor. Match ownership colors remain distinct and readable even when players select similar cosmetics.
- **Flag/pennant/banner (optional):** physically attached to an appropriate mast, tower or gantry; modest size and optional animation. It supplements, never replaces, the emblem and color cues.

Author reusable ownership masks, emblem placement regions/anchors (part ID, local position, orientation and maximum size), and optional flag attachment/pivot metadata alongside existing modular parts, albedo, normal, AO and height maps. Markers follow parent transforms and lighting, preserve material detail and remain recognizable at real gameplay zoom. Prefer a large roof/deck-facing marking over a side-only insignia invisible from overhead. Reserve prominent emblem/sign and flag space on the Command Core and major buildings. Provide a default recognizable emblem and color fallback; test contrast, similar colors, rotating parts, busy scenes, zoom and reduced motion before acceptance. Avoid unnecessary per-instance textures, draw calls or replicated animation state; share reusable cosmetic assets.

**Future cosmetic progression:** alongside the reserved visual themes, players may unlock additional emblems/logos, flags/pennants and decorative ownership marking patterns through progression and points. These are cosmetic choices, not gameplay stats, competitive advantages or authority over team identity. Exact progression rules, point sources/costs, unlock conditions, customization limits, monetization, persistence and entitlement implementation are undecided. Preserve tactical distinguishability regardless of unlocked cosmetics.

**Scope now:** document the direction and accommodate masks/anchors during Theme A art authoring. A local Gunboat A marker study is a sensible future visual test; no unlock system, points economy, account schema, customization UI, runtime integration or additional theme production is authorized by this documentation decision.

## Owner decision — dynamic ownership paint (2026-12-06)

Owner approved programmatic primary/secondary ownership color coding on the same base art; do not create separate hand-authored ship textures per owner. Author registered local masks with each modular part. Initial candidate uses R=primary and G=secondary, mutually exclusive coverage, transparent outside paint regions; preserve albedo alpha, original wear/metal seams and source luminance variation, and apply normal/AO lighting after recoloring. Emblem is a replaceable roof/deck stencil on a part-local placement region; optional pennant is attached to hull/building geometry with its own mask. Owner colors and unlockable visual patterns/emblems are independent of authoritative match team/slot identity. Keep default high-contrast fallback, validate similar palettes and accessibility before release. No final palette or shader/atlas implementation fixed by this study.

Local Ownership 08 experiment (Gunboat A-17, based on Naval Rig 07): four illustrative blue/oxide-red/olive/ochre owner pairs and four replaceable original emblems; hull and turret masks plus independently attached static flag. Original 12 part material maps byte-identical. Real Aseprite CLI saved/reopened the native part/mask and emblem layers; 52 total executed checks including original byte equality, visible RGBA/alpha re-export, mask containment/exclusivity, 13 Chromium control checks (zero browser errors), dynamic two-color change, emblem swap, independent rotation and lighting, unmasked RGBA invariant. Offline Canvas CPU reference, actual 0.4 source-to-logical scale canvas without HUD. 70 file hashes verified and archive CRC clean. Local bundle delivered, not committed binary assets. No generated images. Flag currently has color markings rather than a duplicated logo; static, not cloth animation. Possible rearward turret occlusion, flag overhang, color accessibility and real Phaser/GPU batching remain unverified. No gameplay, account, progression, schema, runtime integration or deployment. Further production remains Theme A only.

## Owner decision — future unit veterancy compatibility (2026-12-06)

Owner approved match-local role-sensitive unit/eligible structure XP and four provisional ranks. Full [Unit & Structure Veterancy design](UNIT_VETERANCY_DESIGN.md), tracked in [#94](https://github.com/MohamedXIV/sea-siege/issues/94), is deferred for a dedicated later gameplay session. Keep it distinct from purchased refits, persistent cosmetic progression and ownership. During Theme A art production only reserve optional rank-marker region/anchor and ensure it does not conflict with the ownership emblem, color mask or flag. No gameplay, database, rank UI/FX or progression work now; continue modular buildings and material/lighting experiments.

## One logical catalog, separate responsibilities

- **Object definition**: stable namespaced ID, runtime kind, display metadata, role, implemented capabilities, geometry references and authoritative stat projection. Existing sim rules remain sole authority. Do not invent absent mechanics, treat null as zero, or maintain duplicate editable balance.
- **Asset definition and revision**: stable visual ID, immutable revision, editable native source, export files and hashes, object compatibility, policy version, measured canvas/opaque bounds, pivot, rotating parts, ownership mask, material maps, animation tags, VFX anchors, provenance/license. Asset revision cannot grant gameplay.
- **Review and release**: revision-specific draft/candidate/rework/blocked/accepted/superseded; old art stays resolvable. No inherited approval. Later content release selects compatible exact revisions with fallback. Keep runtime placeholders until validated; no match pin/schema migration in this slice.
- **World instance**: existing authoritative match rows; never an art authoring record.

Current `src/game/content/object-catalog.ts` projects all 3 ships and 6 structures, base stats/recipes, weapon and nominal DPS, shared base movement, armor, refit references, structure capabilities, current procedural art source and declared geometry. These are code defaults, not measured match stats (refits/tier/actual hit outcomes differ). Current geometry is declared, not a validated sprite envelope. Legacy status means not accepted under the new production workflow; keep existing playable visuals. No new renderer, UI, assets, DB subscriptions or balance changes. Later developer-facing catalog/studio can use this projection for comparison, validation and review. Do not import the UI playground's synthetic stress entries as real objects.

## Naval art standard — proposed for owner review

Preserve Water Dystopia: drowned industrial salvage world, dark readable teal water, weathered steel, corrosion, restrained faction accents, distinct silhouettes, no visible crew. Ships and rotating turrets true overhead 90 degrees; existing buildings allow subtle south wall extrusion, review consistency before authoring. Keep current 40 logical px/cell. Separate actual server collision radius/footprint from visible body, native source density, transparent canvas, rotation envelope, shadow envelope and camera zoom. Do not transplant another game's minimum scale or change navigation to fit art. Compare all nine existing objects on one scale plate; record exceptions and inspect actual gameplay zoom. Source density, hull proportions, material ramps and palette are not approved yet.

Use layered original Aseprite sources: hull or base, independently rotating turret, recoil barrel, ownership mask, separate contact shadow, optional emissive and wreck/damage variants. Add normal/AO and height/cast-shadow evidence through a representative lighting proof, not a blanket mandatory map implementation before the engine supports it. Shared water/combat VFX attach to local anchors. Keep server simulation untouched.

## Production loop

1. Select real catalog ID and record exact base commit/role/stats; specify geometry, reference and parts.
2. Make neutral blockout and shared proportional scale plate; owner review before detailed production.
3. Author layered native .aseprite files, original artwork, registered transparent PNG exports. Keep scripts, palette, native resolution and tags; no executable distribution in repo.
4. Reopen/export via Aseprite CLI; validate decoded pixels, dimensions, alpha, layer/part registration, pivots, sweep, ownership mask, export hashes and provenance. One art revision per review; never overwrite accepted revision.
5. Review normal zoom, zoom extremes and busy sea background; verify modular motion/recoil, shadows, material passes and flat fallback. Do not equate offline plates with Phaser GPU or device proof.
6. Integrate a small representative kit (suggest Scout, Gunboat, Defense Cannon, platform) on isolated branch. Prove real SDK combat, collision/readability, reload/rematch, desktop/mobile landscape, asset memory/frame-time and no extra DB traffic. Owner acceptance before expanding. No cloud deployment.

## Proposed asset spec per revision

ID/object/ref commit/policy/revision/status; role and stats reference; footprint/collision, world and native pixel scale; canvas and measured opaque bounds; pivot/orientation/swept envelope; parts/parent/pivots/order; muzzle/recoil/engine/wake anchors; ownership masks, emblem placement and optional flag attachment metadata; optional rank marker region/anchor (future veterancy); layers/tags/frames; pass paths/dimensions/hash; provenance/license; fallback; scale plate and review evidence; runtime/browser/device validation. Unknown fields remain explicit TBD. No fictitious hashes or approval.

## Tool smoke (local session)

User-provided Aseprite Debian x86_64 archive extracted in current sandbox, reports Aseprite 1.x-dev. Lua created a two-layer 32x16 native file, reopened and exported PNG, exact two visible RGBA pixel checks passed. This verifies basic CLI, native format and script functionality only, not art quality, renderer integration or permanent installation. No installer, native executable or user Drive contents committed.

## Gates / next scope

Exact CI for this projection; then agree scale and art direction with owner, build dev-facing roster/scale review and first actual native pilot, extend validation to multipart/animated assets as needed. No persisted registry, online administration, content release publishing or new runtime art yet. Preserve verified alpha #92 and keep ranked/chat/party activation and other backend expansion deferred.
