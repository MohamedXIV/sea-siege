# P6a — Production HUD material adapter and Appearance settings (#66)

Stacked on the reviewed lab head 90b5ffbcbc7ff519c6f2fe9b6cf6d5ed346c85e7. This draft applies the accepted material/typeface/icon vocabulary to the real MatchHud and Settings dialog while keeping existing live layout, view models, selection, reducer calls, and Phaser input unchanged. The lab remains an offline review surface. Shared preset metadata lives in settings/appearance.ts; shared CSS tokens remain with the existing licensed art and static masks, imported without importing preview fixtures. Existing v1 settings recover missing appearance fields and persist locally with reset; no server schema changes. On touch-first portrait, the match field is replaced by a rotate prompt; Settings and Menu remain available. Android already declares sensorLandscape.

This is an incremental integration draft, not full P6 completion. Contextual deck/sheet layout adaptation, real command feedback audio, result/deployment styling, and physical device review remain separate increments. Existing keyboard/RMB commands and actual reducer affordances are unchanged, including the existing production/build queue.

## Verification required at exact draft head
- Typecheck, production build, unit and sequential live client tests (same local server and current module).
- Check old v1 local settings, live material/finish/typeface/wear changes, refresh, reset appearance, reset all, and preserved bindings.
- Check actual desktop + 844x390/640x360 landscape match, focus and disabled/selected states, minimap, order/harvest, build/production and reconnect. Check settings dialog in landscape, portrait rotate message, native Android landscape. High contrast and reduced motion override decorative effects; inspect actual legibility.
- Upstream #43/#44/#56/#57/#59 gates still apply. Do not merge or close #66 until the full scope is complete and verified.
