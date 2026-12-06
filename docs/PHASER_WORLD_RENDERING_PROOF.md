# Phaser world rendering proof — Bridge 13 acceptance checkpoint

Date: 2026-12-06. Related PR #93. Theme A art/renderer track only. No SeaScene or authoritative gameplay change.

## Provenance
Original [Bridge 13 archive](https://drive.google.com/file/d/1RoDwefxA1h5NMXlA8Fuhu81Kv3KN2ppJ/view?usp=drivesdk) SHA256 4d4f046b284f145ad80c590c981326581152cc9c59dbe184a32b29ddce230ad6. Owner-supplied Gemini executed QA report, received 2026-12-06. Original archive and all 18 manifest files independently hash-verified locally. Gemini's separate QA Evidence ZIP was not present in the handoff folder or Drive search at review time; screenshots, extended fixture sources and JSON reports were not independently inspected. External results below are reported, not replayed in ChatGPT.

## Actual engine result (external report)
Linux x86_64, Node 22.16.0, npm 10.9.2, Python 3.11.2, Playwright bundled Chromium, ANGLE SwiftShader WebGL2. Exact Phaser 4.2.1 / Vite 7.3.7. Build PASS before/after fixes. 46/46 executed (31 base, 9 visual/context, 6 extended), 0 failed/skipped; zero final GL, console, page errors.
- One shared context/canvas, actual Extern callback and RebindContext; native sprites/Graphics/Rectangle/Text before/after Extern and late texture upload.
- All 9 object types/131 harbor parts; eight material/ownership/lighting toggles change and restore framebuffer; motion changes and restores.
- Day/night exact reference parity, 0/666,980 pixels differ for each outside native overlay (as reported).
- 60/120/240/480 ships, 200/400/800/1600 parts; two custom renderer submissions, at most eight local lights. This excludes Phaser draws and is not a GPU frame-time/FPS or Android claim.
- Five scene restarts, two game destroy/remount cycles; context loss/restoration returned identical framebuffer hash and marker after corrections. Before-Extern draw surviving an opaque world composite is not asserted; state integrity and post-Extern visibility are the verified goals.

## Corrected artifact
[Bridge 13 Corrected](https://drive.google.com/file/d/1EV54LJ_6djq64UcAmMna0asEKft-4KUt/view?usp=drivesdk), SHA256 290513f57cf0f9f3617fd696a569d6cd60ed39d32e4dc4b30b908ebea6061c32. Reconstructed locally from original verified archive using exact owner-supplied diff: main.js context.isContextLost() guard and destroy event disposal; qa_phaser.py bundled Chromium and atomic post-dispatch host-frame capture, wait > n+1. No shader/data/asset modifications. Original preserved. New archive includes original hash manifest, exact patch, full pasted QA report and acceptance note; 22 current file hashes, ZIP CRC, JS/Python syntax pass; Drive checksum matches. No independent engine rerun of corrected archive. Original fixture HTML/screenshots retained, not Gemini evidence.

## Next isolated milestone — camera and resize
Preserve corrected fixed-view reference and parity. Use actual Phaser camera scroll, zoom, origin/viewport and coordinate conversion, verify alignment of world and native selection/target overlays at multiple zoom/pan values and after resize. Scope main unrotated full-viewport camera first; explicitly guard unsupported rotation/multiple cameras/filters/nested targets rather than claim support. Resize viewport-bound FBO attachments, use drawing-buffer dimensions consistently for projection, light radius, shadow rays, sampling and native coordinate alignment; distinguish CSS canvas size, DPR and actual drawing-buffer pixels. Avoid re-uploading immutable atlases/recreating GPU objects per frame, release replaced buffers, exercise repeated resize and context restoration at nondefault size, zero-size guard, explicit failure/fallback. Validate both desktop and landscape/narrow viewport, edge clipping and world-space shadow stability, all effects and stress cases. Actual engine tests and screenshot/JSON/source evidence; software renderer not hardware performance. Hardware desktop and Android WebView profiling, soft shadows/offscreen caster treatment, Scout/Siege ownership, water/FX and live-state mapping remain open. No Live Match integration until isolated proof accepted; no DB/balance/deployment, B/C, cosmetic unlocks or #94.

Drive handoff folder: https://drive.google.com/drive/folders/1hklSjJl3iiJDeKX-FI1lXaqN4TmztsVT (private; keep versioned artifacts and evidence).
