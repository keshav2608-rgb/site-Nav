# Release status

Local offline evaluation verified on 29 December 2026. Public deployment blocked. GitHub HEAD was 9d42045 at discovery and local main already contained 9e6f631. No external deployment or push.

| Phase | Status | Scope |
| --- | --- | --- |
| 0 Foundation | Verified locally | Fresh Compose build, migrated PostgreSQL and pgvector, Redis, readiness, UI connectivity |
| 1 Browser | Verified on fixtures | 18 tools, screenshots, directory search, multi-source read. External interactions restricted |
| 2 Agent | Partial | Planning, evidence checks, recovery, approvals and task controls verified offline. Live model and manual handoff outstanding |
| 3 Knowledge | Partial | Three file formats, local hybrid retrieval, memory, attribution and owner isolation. Limited semantics, workflow learning and history relevance |
| 4 Product | Verified for local flows | Authentication, workspace, timeline replay, knowledge, settings, consent and history. No interactive remote login |
| 5 Release | Partial | 111 Python tests, four Node tests, two end-to-end tests and 16 scenarios passed. External integrations, production isolation, scans and recovery drills remain |

Read the [engineering report](docs/engineering-report.md), [results](docs/evaluations/test-results.md) and [security decision](docs/security/review-current.md).
