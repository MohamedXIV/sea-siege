# Agent instructions

**Current continuation (2026-12-05):** Start with [docs/AGENT_HANDOFF.md](docs/AGENT_HANDOFF.md). It records the verified frozen #69 baseline, active dependent #82 and ordered next steps. Its dated evidence supersedes historical status notes; refresh remote state before writing.

For online services, follow [docs/NAKAMA_REFERENCE_ARCHITECTURE.md](docs/NAKAMA_REFERENCE_ARCHITECTURE.md). Read the pinned Nakama source and relevant tests before designing a corresponding feature; adapt to SpacetimeDB-native authorization, transactions, indexes and bounded subscriptions/scheduling. Track provenance and Apache-2.0 obligations for actual code reuse. Do not deploy Nakama or replace the existing authoritative gameplay architecture.

Refresh GitHub branch/PR/issue/check state before changes; preserve the verified hardening baseline and follow the current handoff priority, four-faction launch decision, deferred offline scope and UI freeze. Read docs/STATUS.md, docs/MATCH_DATA_RETENTION.md and docs/LAUNCH_CAPACITY_AND_OFFLINE.md. Never claim unrun tests passed, merge without exact-head evidence, or publish/reset a cloud database without explicit authorization.
