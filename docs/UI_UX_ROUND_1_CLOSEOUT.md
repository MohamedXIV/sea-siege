# UI/UX round 1 — closeout and gameplay handoff (2026-12-04)

## Decision
Owner has ended this discretionary UI/UX improvement round and requested a return to gameplay. The industrial design direction and first implementation are accepted as the direction to retain; future UX rounds will be driven by gameplay and concrete usability problems. This is a scope freeze, not a claim of release readiness or verified production integration.

## Retained deliverables
- Offline dev-only UI Playground (#59): original industrial navy/steel visual system, local OFL fonts, schematic art, contextual command and catalog specimens, stress catalog, responsive fixtures, motion tokens, procedural sound laboratory and review checklist.
- Approved defaults: Mixed metals, Hybrid engraved/painted icons, Chakra Petch + IBM Plex, 35% surface wear. Player appearance choices persist locally in the existing versioned settings store; no server preferences.
- Production integration and structural UX rewrite (#68): Fleet Command deployment (resume, quick play, host, join), filtered/paginated match browser and explicit lobby code flow; battle stations with resource/time rail, camera/map controls, contextual build/inspect/production sheets and placement/stop controls; four-section Settings console, production queues, repair/refit and result surfaces.
- Local opt-in procedural interface sounds (off, 30% default), intended to distinguish intent from actual accepted/rejected commands. Shared CSS motion rather than new Motion dependency. No fabricated gameplay values or new game mechanics intended; actual reducer/authorization behavior must still be verified at integrated head.
- Initial release supports desktop and mobile/tablet landscape. Portrait gameplay is deferred; retain lab fixtures and rotate prompt. Native Android already declares sensorLandscape. Preserve true top-down 90°, no Fog of War, server authority and existing world art.

## Evidence ledger
| Scope | Evidence | Result |
|---|---|---|
| Playground stacked head `90b5ffbcbc7ff519c6f2fe9b6cf6d5ed346c85e7` | Owner Windows: exact SHA, app typecheck/build, DB typecheck, unit 187/187, DB 63/63, sequential live client 101/101 | 351/351; PASS |
| Initial parallel client run | One 5s StrictMode debounce timeout; isolated rerun 727ms; sequential full suite 20/20 files 101/101 (52.86s) | Recovered; cause unproven; no timeout/code change |
| Playground visual, interaction, audio | Owner reported acceptable; no individual viewport measurements/screenshots or physical Android report provided | Owner accepted; granular performance/accessibility evidence NOT RUN / not supplied |
| Production integration head `a28f0da8d24e07b14878631b7f59cc8c85bb2b21` | Source/diff reviewed; owner saw earlier integrated deployment, requested UX rewrite, then ended discretionary round | Implementation draft; exact-head typecheck/build/tests and actual browser/device smoke NOT RUN |
| Native Android, upstream per-head validation | Separate acceptance gates still outstanding | NOT RUN / incomplete evidence |

The earlier assistant-authored focused-test PASS claims were not backed by an actual execution in that session; superseded by the owner's actual complete lab-head run. The lab evidence does not transfer to the later production head. Build warning at lab head: main JS 1952.84 kB minified / 542.29 kB gzip, nonfatal; defer measured code splitting.

## Git integration status (observed 2026-12-04)
Main gameplay baseline before this documentation update: `3b9588c51b23a3cb3df4e8f868d5a802b3939f11` (#42 merged). The following stack remains open/draft, conflict-free at inspection, but not proven ready for merge:
| PR | Head | Base |
|---|---|---|
| #43 | b3fcd1978eb5e1a03577999848faee0fd7e6d859 | main |
| #44 | 9f3f73d3f10b43ceb68321f32cd88909ef1df766 | #43 |
| #56 | a9619deb3a4a9aba7dbd013e5b00f36c6a1bf51d | #44 |
| #57 | deb201b02e481c03c91153adc976626fad6168b0 | #56 |
| #59 | 90b5ffbcbc7ff519c6f2fe9b6cf6d5ed346c85e7 | #57 |
| #68 | a28f0da8d24e07b14878631b7f59cc8c85bb2b21 | #59 |

Do not merge drafts simply to tidy the board. Verify individual upstream gates, real native device scope, final integrated head, review and exact-head checks; merge in dependency order only when safe. Preserve branches; no force push, DB reset/publish, or release deployment. #68 implementation notes: [production HUD integration history](https://github.com/MohamedXIV/sea-siege/blob/a28f0da8d24e07b14878631b7f59cc8c85bb2b21/docs/PRODUCTION_HUD_INTEGRATION.md).

## Remaining work and scope freeze
- #61–64 design deliverables accepted for this round; #65 lab acceptance and remaining granular verification, #66 integrated acceptance, #54 cross-device release gate remain separate from aesthetic iteration.
- #67 haptics, portrait gameplay, unwired UI scale/zoom sensitivity, pinch gestures and deeper accessibility/device checks are deferred or retained in #51–54 as appropriate. No imaginary settings or release claims. #15/#45 remain broader backlog; #60 round scope is frozen while integration acceptance remains open.
- Final smoke: exact head typecheck/build/unit/DB/client, real Quick Play and human lobby, reconnect, authorized world input, construction and production, settings persistence and focus, sound, desktop and 844×390 / 640×360 landscape, real Android, results/rematch. Use sequential client command if needed. Record actual evidence, not assumed PASS.
- Future gameplay work: resume #12 strategic server bots / bot-only and 1-human/7-bot endurance from the verified main baseline in a separate branch. Keep UI stack independent until safe integration; do not redo the UI or build new gameplay on the unverified draft by default. Prefer deterministic seeds, same human-equivalent authoritative rules, measurable CPU/tick and match outcome evidence. No new gameplay implementation in this closeout.
