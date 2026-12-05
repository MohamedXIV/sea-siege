# Game Feel — source audit and first combat-presentation slice

2026-12-06 Cairo. Base `13394f9842201266b150e6d3f8fc29561a71bd16`, source tree identical to externally accepted PR #91 (`159818c21589e67550783ec073a877a73bb547e7`). #23 player-first epic, #16 presentation, #19 motion. No discretionary UI redesign, no server/schema/balance changes or extra DB writes. Frozen Gemini HTML remains the visual reference; reviewed its processWorldEvents muzzle/impact/explosion/splash behavior. Its fake server is not reused.

## Source audit (not a runtime benchmark)

- Motion: authoritative 100ms desired tick with angle-dependent speed, 150 degrees/s turning, no explicit acceleration ramp in the pure route primitive. Client 100ms interpolation delay and 120ms bounded extrapolation, independent hull/turret angles. Samples use local receipt time. Preserve gameplay timing/collision/refits for now; measure how each hull handles before proposing rule changes.
- Selection: existing markers, marquee, HUD command feedback, local camera focus; do not rewrite controls.
- Combat: SeaScene has local projectile trails, muzzle/hit/splash/explosion graphics, authoritative impact endpoints and HP feedback. Original muzzle effect uses ship/structure center, no barrel recoil. Initial hydration also plays observed old projectile and impact effects as if new.
- Ocean: quantized Graphics redraw at ~110ms cadence and velocity-aligned two-tapering-trail wakes, no persistent water disturbance field. Not a GPU shader rewrite candidate until actual performance/readability measured.
- Audio: existing optional UI audio is not proof of battle SFX. Need distinct local combat playback, autoplay handling, volume/mute, spatial/culling and bounded polyphony, then actual audible QA.
- SeaScene is already 1441 lines; keep new render math in focused modules rather than expand server rules.

## First candidate: weapon feedback

Separate barrel from fixed turret pivot for all three hull types and Defense Cannon, align muzzle flash with rendered barrel tip, apply local per-weapon kick/recovery only on new observed projectiles; keep rendered hull, server heading/trajectory, damage, cooldown and hit point unchanged. Respect reduced-motion preference for recoil. Initial active applied projection seeds existing projectile/impact IDs without replaying flash/recoil/impact; reconnect resets baseline. No extra network events, no camera shake. Profiles are provisional cosmetic tuning only. Pure geometry/recoil tests added; runtime acceptance still pending.

## Next gates

Exact CI, real browser combat at multiple zooms with Scout/Gunboat/Siege/cannon, repeated shots, target switches, reload mid-flight, impact and destruction, reduced motion. Verify no visual drift, no replay of old snapshot launch/impact, no errors or increased server traffic. Compare before/after with actual video or screenshots; physical GPU/audio/Android still outstanding. Prioritize bounded VFX/water persistence and battle SFX after this slice; strategic balance and onboarding remain separate. Avoid balance changes based on a few bot matches.
