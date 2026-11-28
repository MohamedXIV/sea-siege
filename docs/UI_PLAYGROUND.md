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
