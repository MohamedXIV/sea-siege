# Sea Siege — Industrial UI Playground (design review)

Standalone dev-only Vite entry. No changes to the production application, gameplay, Phaser or SpacetimeDB client. The page imports React, existing shadcn Button/Dialog primitives, pure shared resource recipes, and scoped CSS/SVG components. The battlefield is an original schematic 90-degree top-down placeholder; it is not the live map or final art. Resource colors follow the latest concept, subject to review against existing game colors. All displayed values, commands and queue operations are simulated; future layout fixtures are disabled and never become game units.

## Open
```powershell
git fetch origin
git switch --detach origin/feat/industrial-ui-playground
npm ci
npm run dev
```
Open http://localhost:5173/ui-playground.html (use Vite's printed port if different). No DB server or generated bindings are needed for this page in dev mode. It is not included in the normal single-entry production Vite build. Do not deploy or integrate into the live HUD yet.

## Review
- Fit window, desktop, laptop, tablet, 844x390 and 640x360 landscape, 390x844 and 320x568 portrait. Fixed presets preserve CSS pixel dimensions; the outer preview may scroll on a smaller monitor. Actual browser viewport / device safe-area behavior still needs physical-device testing.
- Choose No selection, Scout, Shipyard or fleet using toolbar or illustrative world. Open Construction/Production, filter by category and search, expand/collapse commands, choose a mock target, cancel, add/remove sample production queue rows, open/close Menu.
- Enable Stress catalog: +40 buildings and +30 ships are disabled, explicitly labeled fixtures. Check scroll, filtering, long names, keyboard focus and touch controls. Costs for real catalog entries reuse RESOURCE_RECIPES; no balance checks are implied by this offline preview.
- Compare against concept images: navy steel, warm hazard accents, restrained pixel silhouettes, large touch targets. No extracted image atlas or new dependencies.
- Review at 200% zoom, keyboard navigation, portrait and landscape device emulation; verify no clipping of essential actions and that Escape dismisses the preview mode/sheet. Record screenshots and any layout issues. Actual integration, art reuse, authorization and performance are a later slice.

## Validation
`npm run test:unit` includes catalog/selection metadata tests. For complete repo typecheck/build, generate the existing project's bindings as usual. This branch is stacked on #57, not main; keep upstream merge gates separate. Do not merge before owner visual acceptance and verification.

## P1 visual polish (#61)
The design uses original CSS metal frames, a tokenized navy/amber palette, static beveled controls and selection outlines, compact mono resource numerals, recessed entity art wells, distinct health and queue meters, and visible disabled/active states. No new dependencies, images, network calls or gameplay changes. The existing mock art and data remain placeholders. Motion timing and sound are intentionally deferred to #62/#63. Review all viewport presets, including 320px portrait, for actual contrast, hit targets, label wrapping and overflow; visual acceptance is not claimed by code review alone.

## P2 micro-interactions (#62)
The first motion pass uses native CSS animations and discrete display transitions (when supported), not a new dependency. The npm registry was unavailable in the authoring environment; Motion for React remains an option if complex layout choreography justifies it. Centralized tokens cover hover/press, selection, panel open/close and queue entry. Opening, selection and queue changes use short opacity/translate transitions; older browsers without discrete display get entry animation and immediate close. The retained sheet is inert and aria-hidden on close in the same React render, with keyboard focus restored to a visible opener or the toolbar selection control. No game actions await animations. The Reduce motion checkbox is a non-persistent playground preference; OS reduced motion always wins. Dialogs also respect both preferences.

Review rapid open/close/reopen, selection switching, Escape (including open dialogs), keyboard focus after closing and reduced motion. Existing mock resource values and queue progress remain static; no fabricated resource/production updates. Resource change and real result animations belong to live integration. This is a code-reviewed motion pass, not measured browser/device validation.

## P3 procedural UI audio (#63)
Opt in using UI sounds in the toolbar; adjust Volume or press Test sound. Twelve original short tone/noise recipes are synthesized with one lazily created Web Audio context. No sound files or dependency changes. A master gain, per-cue and global cooldown, maximum four concurrent cues, source/node cleanup and tab-visibility/mute cancellation limit noise and resource use. Unsupported/suspended audio is non-fatal. All current cues acknowledge **preview interactions only**; no real command success is inferred. Error, completion, resource and alert cues are defined for the future P4 audition gallery, not automatically triggered by fictional gameplay. Settings are session-only and default off. Browser listening, mobile audio unlock and full TypeScript validation still required.
