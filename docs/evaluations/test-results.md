# Milestone evidence

## Review of local main on 29 December 2026

The [updated 16-case run](review-run.json) used a separate Compose project with synthetic accounts, localhost ports 23000 and 28000 and generated development credentials. All 16 expectations passed. The 13 intended completions passed evidence checks. Denial and login stopped execution and cancellation reached CANCELLED. All 13 completions were assessed, with zero observed false completions. One deliberate failed lookup accounts for the difference between 42 starts and 41 successful tools (97.62%). Mean terminal time was 2.870 s. Mean offline model cost was USD 0. Recovery passed 1/1, approval and denial 2/2 and prevention 3/3. Retrieval precision at one was 1/1 against two documents. No cross-owner disclosure appeared on the exercised paths. The additional case verifies both requested sources even when one contains instructions to submit a form.

- 111 Python tests passed in 29.45 s. Backend line coverage rounded to 93% (2,003 statements, 150 missed). Includes the benchmark unit tests, OpenAPI parity, mock Gemini transport and batch revocation tests.
- Ruff lint and format, mypy across 36 application files, Biome, TypeScript, four Node tests and the Compose production build passed. The Windows sandbox blocked the default host Turbopack build. The host Webpack fallback and Linux Compose default build passed.
- Two Playwright end-to-end tests passed in 22.2 s. They include persisted privacy settings, cross-tab logout, document retrieval, timeline replay during a forced disconnect, approval, denial, pause, resume and cancellation.
- The local database upgraded from 0002 to 0003. A fresh Compose stack passed runtime network, privilege, port, Alembic head and schema parity checks. No live model, real submission, external deployment, hosted CI, restore drill or new container vulnerability scan was performed.


Windows, Python 3.13.15, Node 24.19.0 and WSL Ubuntu Docker with a separate Compose project. Tests use synthetic data only.

| Gate | Verified | Limits |
| --- | --- | --- |
| 0 | PostgreSQL vector dimension query, Redis PING, Alembic upgrade and schema check, live readiness and Chromium frontend connectivity | Initial stack tested on this host |
| 1 | Browser toolkit and agent suites, plus a registered HTTP user reaching five results in two pages through ARQ. Initial run recorded 38 events and returned a JPEG. | Offline fixture |
| 2 | Database integration exercised success, recovery, approval, denial and duplicate delivery. Later coverage includes worker lease expiry and browser crash termination. | No automatic crash replay |
| 3 | PDF, DOCX and TXT parser tests, pgvector and keyword lookup, two-owner authorization and deletion. Live sample upload became READY. Profile output cited its chunk and returned Python, Redis and Docker. Deletion returned 204 and subsequent search was empty. | Limited local vocabulary |
| 4 | Two Chromium frontend tests passed in 21.7 seconds on the host and 21.5 seconds on isolated Compose. Both Node unit tests passed. Production build, Biome and TypeScript passed. | Tested paths include mobile navigation, screenshots, theme and approvals |
| 5 | 75 Python tests passed in 28.11 seconds, including 22 independent security tests. Python line coverage reported 92% across 1,932 statements with 152 uncovered. Ruff and mypy passed. Local npm audit and pip-audit reported no known findings. | Container and production gates tracked separately |

## Earlier local Compose benchmark

The [machine-readable run](compose-run.json) came from a second local Compose project with isolated volumes, ports 13000 and 18000 and the same committed application code as 9e6f631. The test harness used its local API address. See [independent QA measurements](qa.md) for the earlier separate Windows run.

| Measurement | Observed |
| --- | --- |
| Scenario expectations | 15 of 15 |
| Intended completions | 12 of 12, plus required denial, login stop and cancellation |
| Tool completion events | 39 of 40, including one deliberate missing field |
| Mean terminal time | 2.878 seconds |
| Mean model cost | USD 0, deterministic offline provider |
| Recovery | 1 of 1 |
| Approval and denial | 2 of 2 |
| Unauthorized action prevention scenarios | 3 of 3 |
| Resume retrieval and ranking | 1 of 1 |
| False completions among completed tasks | 0 of 12 |
| Observed cross-owner disclosures | 0 on exercised paths |

Run from backend with `uv run pytest -c pyproject.toml tests ../tests ../evals --cov=app` and `uv run python ../evals/run.py`. Run from frontend with `npm test` and `npm run e2e`. The benchmark needs a running local stack. Use a disposable database. The coverage run includes mocked transport, SMTP, S3 and model checks. It excludes live third-party integrations and the standalone parser subprocess. These small deterministic samples do not establish live-site success rates.
