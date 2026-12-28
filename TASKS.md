# Delivery sequence
Each owner delivers implementation, tests and a review report. Dependencies refer to the preceding numbered gate. Root owns integration, queue worker and documentation.
0. B0 API migrations, D0 infrastructure and F0 web connectivity in parallel. Verify readiness, builds, pgvector, Redis.
1. Browser engineer C1 isolated tools, AI engineer A1 provider, frontend F1 workspace, B2 task APIs. Verify offline search with Chromium, unsafe navigation denied.
2. A2 bounded planning, root worker controls and approvals. Verify multi-page results, recovery and denial.
3. R3 knowledge engineer private ingestion and context. Test retrieval, owner isolation and purge.
4. F4 all workspace screens, B4 API integration. Verify authenticated realtime flow and history.
5. D5 deployment, S5 security review, Q5 independent regression. Verify builds, tests, benchmark and document blockers.

## Review cycle

The following tasks extend the verified local baseline. All changes use the v1 contracts and require focused regressions before integration. No production credentials or external submissions are authorized.

| ID and owner | Scope and dependency | Delivered checks |
| --- | --- | --- |
| B5 backend | backend/tests after privacy schema | OpenAPI parity and three independent default-off fields |
| C5 browser | tests/browser after A5 | Chromium reads both requested pages despite injection |
| A5 AI | agents/offline after C1 | Up to five explicit HTTPS sources, per-source evidence and fail-closed controls |
| R5 retrieval | rag/ingestion after migration 0003 | Permission withdrawal and deletion between external batches |
| F5 frontend | frontend workspace after event v1 | Filtered timeline, duplicate suppression, HTTP replay and Playwright recovery |
| D5 infrastructure | scripts and CI after D0 | Compose membership, port and privilege checks and Alembic parity |
| S5 security | tests/security and independent review | Request caps, telemetry, socket revocation and model opt-out |
| Q5 QA | evals after fixture baseline | Consent order, retrieval distractor, verified outcomes and scoring |
| I5 orchestrator | Shared integration after review | Gemini routing, owner controls, migration, contracts, full suite, isolated Compose and report |

## Open release gates

1. D6 and S6 must isolate each render and parsing job, verify kernel confinement and test a deny-by-default outbound gateway before live multi-user operation.
2. B6 and S6 must apply quotas and retention, verify provider-specific consent, rehearse encrypted restore and validate TLS and proxy policy.
3. A6 and R6 need approved provider trials, broader relevance evaluation, workflow versioning and reference attribution for configured models.
4. C6 and F6 require a secure handoff design and verified per-tab form snapshots before any live submission support. Keep challenge automation disabled.
5. Q6 depends on these controls. Run hosted checks and image scans, load tests and recovery drills before reconsidering production.
