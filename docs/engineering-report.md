# SiteNav engineering report

## Release decision

Use this build on a trusted development machine with synthetic data. The offline workflows run end to end. Production deployment remains blocked. The [phase table](../PROJECT_STATUS.md) separates local acceptance from open requirements. The [backlog](../TASKS.md) assigns follow-up work.

At discovery the linked GitHub repository pointed to 9d42045. Local main already had the resume attribution change in 9e6f631 and pending engineering documents. This cycle continued that implementation using eight specialist agents and an integration lead in one shared checkout. The review used separate paths and a separate Compose project. The remote repository was not changed.

## Product and architecture

Next.js and React in frontend use the versioned FastAPI routes under backend/app/api. PostgreSQL stores identity, tasks, events, leases, approvals and owner-scoped knowledge. Alembic maintains schema parity. Redis and ARQ deliver work to a separate process. A private Playwright service runs Chromium in Compose. Files stay on a private volume by default. An optional S3 adapter uses operator credentials. See the [architecture and entity diagrams](architecture/system-design.md), [REST contract](contracts/api-contract.md), [event envelope](contracts/event-contract.md) and [worker interface](contracts/worker.md).

- **Verified locally.** Registration, sessions and logout, search and comparison fixtures, step plans, activity and screenshots, pause, resume, cancellation, approval and denial, persisted history, upload and retrieval, editable memory, settings and theme. The worker stops on uncertain consequential outcomes. Repeat creates a new task with fresh approvals.
- **Extended this cycle.** The planner reads up to five explicitly named HTTPS pages and quotes each source. Each public read needs an allowed destination and owner approval. The workspace can replay events over HTTP when the socket drops. Three owner permissions control optional provider data transfers. Ingestion checks for withdrawal between batches. The configured adapter can use Gemini through Google's compatibility endpoint. The benchmark distinguishes unverified results from infrastructure failures.
- **Partial.** Local vectors combine token hashing with a small concept vocabulary. History selection favors recency. Workflow memory is editable but does not learn versioned strategies automatically. Evidence checks establish visible excerpts, without proving factual correctness or comprehensive research. The model and storage integrations have simulated transport coverage. An expired worker lease stops the task instead of replaying browser actions. Cost estimation uses operator-supplied rates.
- **Unavailable.** General live site interaction, real third-party submissions, interactive login handoff and crash restoration of browser sessions. Fixture listings and confirmations are synthetic. Production-grade per-job sandboxing, edge quotas, retention automation and verified backup restoration are outstanding.

## Verification and operation

Run `make dev` from the root for the standard stack and visit http://localhost:3000. For host development use `make setup migrate`, then `make lint test`. Run `python scripts/verify_stack.py`, `make e2e` and `make eval` with the full disposable stack active. The [README](../README.md) covers provider setup and the [runbook](deployment/deployment-guide.md) covers Windows, backups and rollback.

The review stack used an ignored copy of build inputs in .local/review with its own generated secrets and volumes. Web and API ports are 23000 and 28000. To stop that copy from the repository root on this Windows host, run `wsl -d Ubuntu -u root -- docker --config /root/.local/sitenav compose -f .local/review/docker-compose.yml -p sitenavreview down`. This retains volumes.

The [test record](evaluations/test-results.md) includes 111 passing Python tests with 93% backend line coverage, four Node tests, two end-to-end tests and 16/16 scenario expectations. The [run data](evaluations/review-run.json) records 13/13 verified intended completions, 41/42 completed tools, mean duration 2.870 seconds and zero provider cost using the offline planner. No hosted CI or public deployment ran. Do not generalize these figures to live sites.

## Security gate

The independent [security review](security/review-current.md) and [threat model](security/threat-model.md) identify unresolved production risks. Runtime checks confirmed internal network membership and unprivileged worker and browser settings. They cannot establish kernel isolation, parser confinement, safe arbitrary egress or provider retention behavior. Keep external writes blocked. Operator credentials stay out of the client. Previously dispatched data cannot be recalled by revocation. Never enter third-party credentials in a task or upload.
