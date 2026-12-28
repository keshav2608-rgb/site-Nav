# SiteNav · Personal AI Website Controller & Browser Copilot

SiteNav pairs a native **Chrome/Edge Manifest V3 side-panel copilot** (`extension/`) that sits alongside the websites you visit with a **FastAPI + PostgreSQL/pgvector + Redis backend** (`backend/`), plus the optional **Next.js remote Playwright dashboard** (`frontend/`). [Extension guide](extension/README.md) · [Extension architecture & gap analysis](docs/architecture/extension-gap-analysis.md) · [Release assessment](docs/engineering-report.md) · [Security boundaries](docs/security/threat-model.md) · [Measured results](docs/evaluations/test-results.md)

## Chrome / Edge Side Panel Extension (Primary)

The extension opens a persistent AI chat sidebar next to your active HTTP/HTTPS tab, reads only authorized visible page structure on demand (no idle background collection), answers questions in **Ask** mode, and executes policy-checked live browser actions in **Act** mode with explicit **Approve / Deny** confirmation before consequential actions.

### Build and load

Prerequisites: Node 24 and Chrome or Microsoft Edge.

```sh
cd extension
npm install
npm run build
```

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `extension/dist/`.
4. Open any `http://` or `https://` website, then click the **SiteNav Copilot** toolbar icon or press **Alt+Shift+S**.

### Run on a real website

Pick one of two live modes (or **Offline demo** for zero-key smoke tests):

- **Option A · Direct Gemini API (fastest, no backend required):** Open **Settings** in the side panel, switch **Connection mode** to **Direct Gemini API (local key)**, set **Model name** to `gemini-2.5-flash`, paste a restricted Gemini key into **API key** (saved only in local Chrome extension storage), and click **Save settings**. Note that direct mode does not use backend RAG documents or PostgreSQL history.
- **Option B · SiteNav backend + Gemini (history, RAG, memory, server key custody):**
  1. Start PostgreSQL and Redis and apply migrations (`make setup migrate` or start those services with Compose).
  2. In the ignored root `.env`, set `MODEL_PROVIDER=gemini`, `GEMINI_MODEL=gemini-2.5-flash`, and `GEMINI_API_KEY=<your key>`. Keep `MODEL_ALLOW_CONTEXT=false` and `MODEL_VISION=false` until you explicitly want document/memory excerpts or screenshots sent to Gemini.
  3. Run the FastAPI backend on the host so it reads root `.env` (the Compose `api` service does not forward Gemini variables, and the Compose `worker` has no public egress):
     ```sh
     cd backend && uv run uvicorn app.main:app --no-access-log
     ```
  4. In the extension, keep **Connection mode** on **SiteNav backend (recommended)** (`http://localhost:8000`) and sign in with your SiteNav account (register on `http://localhost:3000` or via `/api/v1/auth/register`).
  5. Switch the account model setting from `offline` to `configured` (in the web dashboard **Settings** choose **Server-configured model**, or call `PATCH /api/v1/settings` with `{"model":"configured"}`). Without that switch, the backend copilot intentionally stays in deterministic offline mode.

### How to verify it is running live on a real site

1. Navigate to a regular `https://` page (for example a documentation page, search directory, or product listing). Avoid `chrome://`, `edge://`, Web Store, `.pdf`, or login/CAPTCHA pages, which are intentionally blocked.
2. Confirm the side-panel header pill shows the current site hostname (and use the shield icon to pause/unpause that host at any time).
3. In **Ask** mode, ask a question about the visible page (for example *"Summarize the key sections and links on this page"*). Confirm the answer references live content and headings from that tab rather than fixture data.
4. Switch to **Act** mode and give a concrete instruction (for example *"Search for Python internships on this page"*). Watch the real tab update while the **StepList** tracks each tool action live.
5. On consequential actions (form submission, send, buy, delete, upload, cross-origin navigation, or non-search `Enter`), confirm execution pauses with an **ApprovalCard** bound to the exact URL, action, and form fields until you click **Approve** or **Deny**.
6. In backend mode, inspect `GET /api/v1/copilot/sessions` or the session detail in the API to confirm persisted messages, steps, approvals, and non-zero token usage when `model` is `configured` (offline mode reports `0` tokens).

For testing local web apps (`localhost` / `127.0.0.1`), enable **Allow localhost pages** in extension **Settings**, and set `EXTENSION_ALLOW_LOOPBACK=true` when routing through the backend.

## Optional remote Playwright dashboard

Use the web dashboard for account management, document uploads (Knowledge), memory, task history, analytics, and isolated Playwright runs on synthetic fixtures.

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

See [API docs](http://localhost:8000/docs), [readiness](http://localhost:8000/api/v1/ready), [API contract](docs/contracts/api-contract.md) (including `/api/v1/auth/extension/*` and `/api/v1/copilot/*`), [OpenAPI snapshot](docs/contracts/openapi.json) and [event replay](docs/contracts/event-contract.md).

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
| cd extension && npm run lint | Biome check across the Chrome/Edge extension |
| cd extension && npm run typecheck | TypeScript strict check for the extension |
| cd extension && npm test | Extension unit tests (privacy, policy, provider, agent loop) |
| cd extension && npm run build | Build MV3 bundle into `extension/dist/` |
| cd extension && npm run e2e | Playwright E2E checks against local fixture pages (use `PW_CHANNEL=msedge` if bundled Chromium is not installed) |

## Limits and integrations

The default Compose worker has no public egress. Leave optional services unset for offline mode. A host worker with network access can read up to five explicitly supplied public HTTPS HTML pages after the owner adds its exact hostname to Settings and approves the request. Redirects, scripts, downloads, external writes and automated login are blocked. Browser access is read-only for external sites. Only fixtures support interactions. Use this mode only with trusted pages in a controlled environment.

An operator can supply an OpenAI-compatible HTTPS chat endpoint via OPENAI_BASE_URL, OPENAI_MODEL and OPENAI_API_KEY before choosing the configured model in Settings. Instructions and observations go to that provider. Sharing references or screenshots requires both the corresponding Settings permission and the server flag MODEL_ALLOW_CONTEXT or MODEL_VISION. External indexing also requires the separate external embeddings permission. Leave both false unless you have reviewed the privacy implications. MODEL_USD_PER_MILLION is a conservative configurable estimate. External embeddings send indexed text and queries to the configured provider. A change to the embedding model requires reprocessing. No provider account is required to run the fixture suite.

Try **Read https://demo.test/products and https://demo.test/injection** for a two-source report with verbatim evidence. The planner takes URLs only from your instruction. The timeline filters by event type and falls back to HTTP replay during socket outages.

### Gemini configuration

Use a fresh restricted key in the ignored root .env on a trusted development host. Never paste it into chat, commit it to Git, or include it in a task. Set MODEL_PROVIDER=gemini, GEMINI_MODEL to a function-calling model available in your account (for example gemini-2.5-flash), and GEMINI_API_KEY privately. Restart the host API (for the extension copilot) or host worker (for the dashboard), then choose Server-configured model in Settings (or `PATCH /api/v1/settings` with `{"model":"configured"}`). This uses [Google's OpenAI-compatible endpoint](https://ai.google.dev/gemini-api/docs/openai). The isolated Compose worker deliberately has no public egress, and the Compose `api` service does not forward Gemini environment variables. Review consent, quotas and MODEL_USD_PER_MILLION before enabling a provider. The provider receives instructions, action history and observed page data. Only simulated responses have been tested in this repository so far. See [Google's key guidance](https://ai.google.dev/gemini-api/docs/api-key) if a key was shared.

The server never needs third-party website passwords. Do not include secrets in tasks, files or memory. Production deployment and real account automation remain out of scope for this release.
