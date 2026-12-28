# SiteNav · Personal AI Website Controller

SiteNav runs browser tasks in Chromium and shows a plan, timestamped activity, periodic screenshots and evidence from the pages it read. Use it locally with synthetic data. [Release assessment](docs/engineering-report.md) · [Security boundaries](docs/security/threat-model.md) · [Measured results](docs/evaluations/test-results.md)

## Start locally

Prerequisites for the container stack are Docker with Compose v2 and Buildx, Python 3 and GNU Make. From the repository root run

```sh
make dev
```

Without Make, use `python scripts/setup.py` followed by `docker compose up --build -d --wait`. First startup downloads Chromium and builds the web application. Setup generates random credentials once in an ignored .env. Keep this file private. Rerunning setup leaves it unchanged. Migrations run before the API and worker.

1. Open [localhost:3000](http://localhost:3000), choose Create account and use a unique test password of at least 10 characters. Use localhost consistently across both ports for cookie isolation.
2. Try **Find internships**. The offline planner uses an intercepted directory on demo.test. Listings and product prices are synthetic. The browser, forms, database, queue and screenshots are real.
3. Upload a synthetic TXT, PDF or DOCX under Knowledge. Wait for Ready. Save a preference such as “Prefer remote jobs” in Memory. Ask “Find software engineering internships suitable for my profile.” Inspect the ranked excerpts and document references.
4. Try **Fill an application**. Inspect the sample fields, approve or deny. The local confirmation cannot send a real application. Stop requests interrupt the worker and cannot undo actions already taken.
5. Stop the stack with `docker compose down`. Named volumes retain private data.

See [API docs](http://localhost:8000/docs), [readiness](http://localhost:8000/api/v1/ready), [OpenAPI snapshot](docs/contracts/openapi.json) and [event replay](docs/contracts/event-contract.md).

## Development

Use Node 24, uv with Python 3.13, Docker and Compose. From the repository root run `make setup migrate`. In separate terminals run

```sh
cd backend && uv run uvicorn app.main:app --no-access-log
cd backend && uv run arq app.workers.main.WorkerSettings
cd frontend && npm run dev
```

Use either host services or the full Compose stack on the default ports. The host worker launches local Chromium. Compose connects the worker to a private Playwright server. The [deployment runbook](docs/deployment/deployment-guide.md) includes Windows/WSL, TLS, backup, restore and rollback.

| Command | Scope |
| --- | --- |
| make setup | Generate local secrets, start PostgreSQL and Redis, install locked dependencies and browsers |
| make migrate | Apply Alembic revisions |
| make lint | Ruff, mypy, Biome and TypeScript |
| make test | Python and Node tests against an isolated migrated development database |
| make dev | Build and run the full stack |
| make e2e | Test the running UI and worker in Chromium |
| make eval | Run 16 deterministic scenarios on a disposable local stack |
| cd frontend && npm run build | Build production Next.js output |

## Limits and integrations

The default Compose worker has no public egress. Leave optional services unset for offline mode. A host worker with network access can read up to five explicitly supplied public HTTPS HTML pages after the owner adds its exact hostname to Settings and approves the request. Redirects, scripts, downloads, external writes and automated login are blocked. Browser access is read-only for external sites. Only fixtures support interactions. Use this mode only with trusted pages in a controlled environment.

An operator can supply an OpenAI-compatible HTTPS chat endpoint via OPENAI_BASE_URL, OPENAI_MODEL and OPENAI_API_KEY before choosing the configured model in Settings. Instructions and observations go to that provider. Sharing references or screenshots requires both the corresponding Settings permission and the server flag MODEL_ALLOW_CONTEXT or MODEL_VISION. External indexing also requires the separate external embeddings permission. Leave both false unless you have reviewed the privacy implications. MODEL_USD_PER_MILLION is a conservative configurable estimate. External embeddings send indexed text and queries to the configured provider. A change to the embedding model requires reprocessing. No provider account is required to run the fixture suite.

Try **Read https://demo.test/products and https://demo.test/injection** for a two-source report with verbatim evidence. The planner takes URLs only from your instruction. The timeline filters by event type and falls back to HTTP replay during socket outages.

### Gemini configuration

Use a fresh restricted key in the ignored root .env on a trusted development host. Never paste it into chat or a task. Set MODEL_PROVIDER=gemini, GEMINI_MODEL to a function-calling model available in your account, and GEMINI_API_KEY privately. Restart the host worker, then choose Server-configured model in Settings. This uses [Google's OpenAI-compatible endpoint](https://ai.google.dev/gemini-api/docs/openai). The isolated Compose worker deliberately has no public egress. Review consent, quotas and MODEL_USD_PER_MILLION before enabling a provider. The provider receives instructions, action history and observed page data. Only simulated responses have been tested. See [Google's key guidance](https://ai.google.dev/gemini-api/docs/api-key) if a key was shared.

The server never needs third-party website passwords. Do not include secrets in tasks, files or memory. Production deployment and real account automation remain out of scope for this release.
