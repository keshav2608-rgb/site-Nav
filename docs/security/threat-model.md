# SiteNav threat model and release decision

**Scope.** The local offline profile uses Playwright interception at https://demo.test. All examples involve synthetic public listings and forms. Operators should restrict use to a trusted development machine. The security review covers source and local regression checks. No live providers, external websites or credentialed third-party accounts were tested.

**Release decision.** Approve local fixture evaluation with synthetic inputs. Block an internet-facing production deployment or untrusted multi-tenant browser workload pending the controls below.

## Assets and trust boundaries

| Boundary | Assets and risks | Current controls | Residual exposure |
| --- | --- | --- | --- |
| User browser → API and socket | Sessions, task history, cross-user data | Argon2 password verification, expiring hashed session records, rotation, HttpOnly SameSite strict cookies, origin checks, owner filters and repeated socket validation | Secure cookies require HTTPS configuration. Rate limiting covers selected routes. Verify proxy forwarding and cache isolation across shared browser tabs. |
| API → PostgreSQL and Redis | Durable state, duplicate deliveries, consent races | Task row locking, sequence uniqueness, per-task leases and single-use approval rows. Dispatch rechecks expiry, action, destination, owner and task. | Redis and the worker are trusted infrastructure. A compromised queue producer is outside the supported threat boundary. Use private networking, encryption, narrow roles and separate operator credentials. |
| Worker → Chromium | Browser state, host files, lateral network access | Disposable browser per task, explicit child environment allowlist, service workers and web sockets blocked, fixture interception. Linux container drops capabilities and uses a read-only root with bounded resources. | Browser and queue consumer share the worker security boundary. Linux Chromium sandbox requires explicit enablement and platform support. The private Compose network also contains Redis and PostgreSQL. |
| Chromium → sites | SSRF, redirects, DNS changes, malicious pages | External access requires domain allowlist, per-action consent and HTTPS. Fetch pins a validated public IPv4 address, verifies TLS, refuses redirects, and limits bytes. External pages render under restrictive CSP. External interactions are blocked. | Application controls and network isolation require independent verification. Even a read request can convey private data in its path. Network policy must enforce destination control outside the process. |
| User files → parser and index | Resource exhaustion, secret indexing, cross-tenant retrieval | Format and size checks, parser subprocess with timeout and Linux resource limits, UUID storage keys, owner-scoped joins and cascading chunk deletion | Parser subprocess shares worker filesystem. Secret screening is heuristic. Deleted sources can survive in existing task results, logs of external processors and backups. |
| Untrusted observations → planner | Prompt injection, unapproved actions, disclosure | References remain separate from system policy. Typed tools restrict arguments, independent policy requires approval and visible excerpts support results. Sensitive screens suppress capture. | Matching excerpts cannot prove relevance or truth. Screenshots can contain sensitive text outside fields. Configured model requests include user instructions and page data. Vision, context and external embeddings can transmit additional private data. |

## Required production work

1. Isolate Chromium and file parsing in disposable sandboxes. Keep database, queue, object store and model credentials inaccessible. Verify kernel sandbox enforcement on the deployed host, deny internal and metadata network routes, and require a restricted egress gateway. Keep live account interactions disabled through this review.
2. Require explicit disclosure and consent before enabling third-party models, screenshots or embedding services for personal data. Enforce provider retention and regional policies, encrypted storage and a deletion schedule for events, approvals, documents, outputs and backups. Restrict model spend, uploads and concurrent accounts at the service edge.
3. Require TLS, secure cookies, trusted proxy configuration, same-site deployment, protected backups and private database and queue connections. Disable query-string and body logging across proxies and telemetry. Complete dependency and image scans, restore rehearsal and deployment-specific isolation tests before release.

## Verification evidence

From backend run `uv run pytest -c pyproject.toml -q ../tests/security`. The initial security checks found five failing cases covering secret markers in tool arguments and destinations, and Chromium environment inheritance. After adding credential screening and filtering the browser environment, all 22 cases passed locally. The suite includes consent binding, invalid tool authority, storage key and TLS restrictions, and Chromium local storage isolation across tasks. The browser environment test intercepts the launch arguments. Consent mismatch tests simulate the persisted approval returned to the worker. Other API, browser and worker suites provide integration coverage.

Stopping a task prevents further dispatch once the worker observes the stop. It cannot undo an external action already completed or guarantee that an in-flight request never reached its destination.
