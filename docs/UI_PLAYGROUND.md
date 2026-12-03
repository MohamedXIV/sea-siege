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

## P4 review workspace (#64)
Switch between HUD Preview, Component Gallery, Sound Lab and Review checklist. The gallery reuses actual UI Lab components, with interactive state, resource and progress fixtures, and motion replay. Sound Lab auditions all twelve recipes using the same enabled/volume controls and audio engine as the HUD; Stop cancels all current cues. The review checklist starts every item NOT RUN and exports only manually entered observations. No automated acceptance claim. View switching keeps the HUD mounted but hidden, closes its sheet/order mode, and preserves session controls. Fit mode now measures remaining viewport height instead of assuming a fixed toolbar height.

## P5 owner review handoff (#65)
Use HUD Preview with each preset, then Gallery and Sound Lab. Record browser/device and screenshots as needed, set PASS/FAIL/NOT RUN in Review checklist, and copy the report. Run the focused unit tests via `node --experimental-strip-types --test tests/ui-playground-*.test.mjs` (PowerShell glob support may vary; use `npm run test:unit` for all). Full repo typecheck/build and real mobile testing are still required. No live HUD integration or haptics in this review slice.

## Material and typography refinement (owner feedback)
Appearance controls apply four material presets across the HUD and gallery: Mixed (default, dark armor panels with brighter machined edges), Gunmetal, Brushed and Raw Steel. A 0–100% wear slider adjusts a static, deterministic SVG scratch/grain tile; no runtime noise generation, GPU filter or atlas. Gallery swatches show each material simultaneously. Typography defaults to Chakra Petch for headings/commands, IBM Plex Sans for body and IBM Plex Mono for values; Chakra-focused and System comparison are selectable. Fonts are locally bundled original upstream binaries with OFL notices; Chakra Petch 600/700 TTF, IBM Plex Sans regular and Mono semibold WOFF2. No external runtime requests, no dependency or lockfile changes. Font source/blob provenance is in assets/fonts/README.md. Test actual font loading, layout and contrast at all preset sizes (including 320px); settings are session-only. Production HUD and world unchanged. Browser visual acceptance is not claimed.

## Command plate & icon refinement (owner feedback)
Control buttons use layered metal rims, recessed faces, subdued surface grain and mechanically pressed states. Command icons share an inset socket and muted stencil pigments (green, oxide red, ochre, steel cyan); the original Hybrid finish uses engraved markings at rest and paint on the selected command. Appearance > Icon finish switches all HUD commands; Component Gallery > Machined command plates compares all three finishes with synchronized selection and a disabled Build fixture. The Build command in the HUD now uses the same CommandButton component. Existing material presets and motion/audio settings are retained. Engraving is a static CSS optical effect, not physical relief or an atlas. Review contrast and wrapping at 320px and 640×360, plus reduced motion and keyboard focus. No live gameplay changes or dependencies.

## Matte stencil and printed labels experiment (owner feedback)
Painted is the experimental default. Command icons retain the existing Lucide glyphs for this iteration, but square stroke ends, muted pigments, a sparse static alpha-mask for paint wear, and removal of the visible icon socket in Painted mode make markings sit directly on the metal. Engraved and Hybrid remain selectable and independently comparable in the Gallery. Titles, command labels and resource captions use warmer ink, stronger industrial hierarchy and restrained tracking; numeric readings and small body copy are not distressed. No new fonts, icon library, runtime filters for painted icons or gameplay changes. Check default Painted versus Engraved and Hybrid, especially mobile labels, contrast, and disabled/active distinction. This is an experiment, not acceptance of a final custom icon set.
