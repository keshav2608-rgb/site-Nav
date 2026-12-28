# SiteNav · Live Browser Copilot & Personal AI Website Controller

**Browse normally. Keep an AI copilot parked beside your tab.**

SiteNav sits in a native **Chrome / Edge Manifest V3 side panel** next to whatever website you are visiting. Ask questions about the live page in **Ask** mode, or switch to **Act** mode to let it search, compare products, fill forms, and even populate Google Sheets right in your own browser session, pausing for your **Approve / Deny** before any consequential action (submit, send, apply, buy, delete, upload, or share).

Under the hood, SiteNav also keeps its full **FastAPI + PostgreSQL (`pgvector`) + Redis** backend for synced chat history, PDF/DOCX/TXT knowledge retrieval (RAG), personal memory, and audit logs, plus the optional **Next.js remote Playwright dashboard**.

[Extension guide](extension/README.md) · [Architecture & gap analysis](docs/architecture/extension-gap-analysis.md) · [API contract](docs/contracts/api-contract.md) · [OpenAPI snapshot](docs/contracts/openapi.json) · [Security boundaries](docs/security/threat-model.md) · [Release assessment](docs/engineering-report.md)

---

## What you can do with it

- **Read and summarize any web page:** *"Summarize the key sections and links on this page."*
- **Explore and compare live products:** *"Find five laptops under ₹70,000 with 16 GB RAM and 512 GB SSD, compare them, and recommend one."* (Formatted cleanly with headings, bold text, nested bullets, and safe clickable links.)
- **Search and fill forms in your own tab:** *"Search for Python internships"* or *"Fill out this application using my profile, and ask before submitting."*
- **Build spreadsheets in Google Sheets:** *"Create an internship tracker with Company, Role, Stipend, Deadline, Application Link, and Status, add five sample entries, and enable filters."*
- **Ask questions combining a PDF and the active site:** Upload your resume or reference PDF in backend mode, open a job listing or documentation page, and ask *"How well does this page match my resume?"*
- **Run offline or locally:** Use **Offline demo** (zero keys) or point it at **local Ollama** on `http://localhost:11434/v1` so page data never leaves your machine.

---

## Architecture at a glance

```mermaid
flowchart LR
  User["User in Chrome / Edge"] --> Panel["MV3 Side Panel (React + TypeScript)"]
  Panel --> SW["Background Service Worker"]
  SW --> Content["Content Script (DOM + Formula Bar + Policy)"]
  SW -. "Google Sheets Act mode only (3 input cmds)" .-> CDP["chrome.debugger Input API"]
  SW -->|"Direct mode"| LLM["Gemini / OpenAI-compat / Ollama"]
  SW -->|"Backend mode (Bearer + SSE)"| API["FastAPI API (/api/v1/copilot/*)"]
  API --> DB["PostgreSQL + pgvector"]
  API --> Worker["arq Worker (PDF/DOCX/TXT ingestion)"]
  API --> LLM
  API --> Dash["Optional Next.js + Playwright Dashboard"]
```

| Layer | Role |
| --- | --- |
| `extension/` | Native MV3 side panel (`chrome.sidePanel`), lazy on-demand DOM reader, dual policy guard, Markdown renderer, Gemini model picker, trusted Google Sheets input, and unit/E2E tests. |
| `backend/` | FastAPI REST + SSE (`/api/v1/copilot/*`), Bearer token auth (`/api/v1/auth/extension/*`), `BrowserExecutor` contract (`ExtensionBrowserExecutor` + `PlaywrightBrowserExecutor`), RAG ingestion/retrieval, memory, approvals, and audit log. |
| `frontend/` | Optional Next.js web dashboard for account management, Knowledge uploads, Memory, task history, and isolated Playwright runs on synthetic `demo.test` fixtures. |

---

## Quick start (2 minutes, no Docker needed)

Prerequisites: **Node 24** and **Chrome** or **Microsoft Edge**.

```sh
cd extension
npm install
npm run build
```

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select `extension/dist/`.
4. Open any regular `http://` or `https://` website, then click the **SiteNav Copilot** toolbar icon or press **Alt+Shift+S**.

### Pick a connection mode in extension Settings

| Mode | Best for | Setup | History / PDF RAG |
| --- | --- | --- | --- |
| **Direct Gemini API (local key)** | Fastest real-site setup | Select a model (default `gemini-3.5-flash-lite`), paste a restricted Gemini key (stored only in local Chrome storage), Save | Local chat + pasted profile text |
| **OpenAI-compatible / Local Ollama** | Private local models or custom HTTPS providers | Set API base URL (`http://localhost:11434/v1` for Ollama) and model name, Save | Local chat + pasted profile text |
| **SiteNav backend (recommended)** | Full memory, PDF/DOCX/TXT RAG, server key custody, audit logs | Run Postgres + Redis + host FastAPI + arq worker, sign in from the panel | PostgreSQL + `pgvector` synced across tabs |
| **Offline demo** | Zero-key smoke tests | Select **Offline demo** and run immediately | Local demo only |

### Gemini model picker

Google retired `gemini-2.5-flash` for new keys (it returns HTTP 404). In **Direct Gemini API** mode, **Settings -> Model name** includes a dropdown of models returned by Google's OpenAI-compatible endpoint (`https://generativelanguage.googleapis.com/v1beta/openai`), plus a **Custom model ID...** field:

- `gemini-3.5-flash-lite` (default, verified with tool calling on extension and backend schemas)
- `gemini-flash-lite-latest` (verified with tool calling)
- `gemini-3.5-flash`, `gemini-3.6-flash`, `gemini-3.7-flash`, `gemini-3.8-flash`
- `gemini-flash-latest`, `gemini-pro-latest`

Transient Google `HTTP 502 / 503 / 504` demand spikes are retried automatically twice (`1.2s` then `2.6s` backoff, cancellable via **Stop**). Browser actions are never retried automatically.

---

## Using local Ollama (and how it compares to Gemini)

SiteNav talks to Ollama through its built-in OpenAI-compatible endpoint, and explicitly permits `http://` for `localhost`, `127.0.0.1`, and `[::1]`.

1. Install [Ollama](https://ollama.com/) and pull a **tool-calling** model (smaller non-tool models will fail or respond inconsistently):
   ```sh
   ollama pull qwen2.5:7b
   # or a stronger local model if you have the RAM/VRAM:
   ollama pull llama3.1:8b
   ```
2. Allow Chrome/Edge extension origins to call Ollama locally, then restart Ollama:
   ```sh
   # Windows PowerShell
   $env:OLLAMA_ORIGINS="chrome-extension://*"
   ollama serve

   # macOS / Linux
   OLLAMA_ORIGINS="chrome-extension://*" ollama serve
   ```
3. In the SiteNav side panel -> **Settings**:
   - **Connection mode:** `OpenAI-compatible / Local Ollama`
   - **API base URL:** `http://localhost:11434/v1`
   - **Model name:** `qwen2.5:7b` (exact tag from `ollama list`)
   - **API key:** leave blank
   - Click **Save settings**.

**Will Ollama work the same way as Gemini?** Mostly the same protocol, with realistic trade-offs:

- **Same:** Uses the exact same two-tool loop (`perform_action` vs `reply_to_user`), the exact same Ask/Act modes, privacy redaction, approvals, Markdown rendering, and Google Sheets fill support.
- **Better on Ollama:** 100% private and offline (page text never leaves your laptop), zero API cost, no Google `503` spikes or rate limits.
- **Better on Gemini:** Noticeably faster on CPU laptops, stronger multi-step reasoning on complex sites (like comparing products across Amazon pages or planning multi-field sheets), higher context tolerance, and native compliance with `tool_choice: "required"`. Small 3B to 7B local models sometimes emit malformed JSON or forget tool calls; if that happens, pick a larger tool-calling model (`qwen2.5:14b` or similar) or switch back to Gemini.

---

## Uploading a PDF and asking site-relevant questions

SiteNav supports two ways to ground answers about the current webpage in a document:

### 1. Real PDF, DOCX, or TXT upload (RAG via SiteNav backend)

PDF parsing, chunking, and `pgvector` indexing live in the backend (`backend/app/rag/`).

1. Start PostgreSQL (`pgvector`), Redis, and apply migrations:
   ```sh
   make setup migrate
   ```
2. In the ignored root `.env`, set:
   ```env
   MODEL_PROVIDER=gemini
   GEMINI_MODEL=gemini-3.5-flash-lite
   GEMINI_API_KEY=<your restricted key>
   MODEL_ALLOW_CONTEXT=true
   ```
   *(Keep `MODEL_ALLOW_CONTEXT=false` unless you want retrieved PDF/memory excerpts sent to Gemini.)*
3. Run **both** the FastAPI API **and** the background worker on the host (the worker processes uploaded PDFs in an isolated subprocess, and the host API reads root `.env`):
   ```sh
   # Terminal 1: API
   cd backend && uv run uvicorn app.main:app --no-access-log

   # Terminal 2: PDF ingestion & task worker
   cd backend && uv run arq app.workers.main.WorkerSettings
   ```
4. In the extension **Settings**, choose **SiteNav backend (recommended)** (`http://localhost:8000`) and sign in (create an account at `http://localhost:3000` or `POST /api/v1/auth/register`).
5. Switch your account settings so the backend uses Gemini and shares retrieved context (in the dashboard **Settings** choose **Server-configured model** and enable **Share context**, or call `PATCH /api/v1/settings` with `{"model":"configured","use_memory":true,"share_context":true}`).
6. In the extension side panel, open **Library -> Docs -> Upload TXT, PDF, or DOCX** and wait until status changes from `UPLOADED` / `PROCESSING` to **`READY`**. *(Files containing secret-shaped text or exceeding 512 chunks are rejected by `split()`.)*
7. Open any target website (a job post, documentation page, pricing table, or application form), stay in **Ask** mode (or **Act** mode to also fill fields), and ask: *"Compare this role against my uploaded resume and list missing skills"* or *"Check whether this page matches the requirements in my PDF."*
8. The backend retrieves top matching chunks alongside the active page snapshot (`untrusted_documents` separate from `untrusted_page`) and returns grounded answers with document and page citations.

### 2. Quick local mode (no backend running)

Binary PDF parsing is not built into standalone extension mode. When using **Direct Gemini API** or **Ollama** without the backend, open **Library -> Docs**, paste the relevant text from your resume or PDF into **Local profile or resume text** (automatically redacted for secrets, up to 2,000 chars sent per turn), and ask questions against any open tab.

---

## How to verify it is running live on a real site

1. Visit a normal `https://` page (not `chrome://`, `edge://`, Web Store, `.pdf`, or a sign-in page).
2. Check the header hostname pill matches your tab (click the shield icon anytime to pause/unpause that host).
3. In **Ask** mode, ask about the live headings or links on screen and confirm the reply cites actual page content.
4. In **Act** mode, watch the live tab update as `StepList` tracks each tool step.
5. On consequential actions (submit, send, apply, buy, delete, upload, share, cross-origin navigation, or non-search `Enter`), confirm execution halts on an **ApprovalCard** bound to the exact URL, action, and form fields until you click **Approve** or **Deny**.
6. In backend mode, inspect `GET /api/v1/copilot/sessions/{id}` to confirm persisted messages, steps, approvals, and non-zero token usage (`offline` mode reports `0`).

For local web apps (`localhost` / `127.0.0.1`), enable **Allow localhost pages** in extension **Settings**, and set `EXTENSION_ALLOW_LOOPBACK=true` when routing through the backend.

---

## Security & privacy design

SiteNav treats every webpage, document, search result, and model output as untrusted data:

- **Permissions:** Uses `sidePanel`, `storage`, `tabs`, `scripting`, `activeTab`, `debugger`, and `<all_urls>` (`activeTab` alone does not activate from clicks inside `chrome.sidePanel`). Zero idle DOM injection or background browsing collection occurs when no task is active.
- **Scoped `chrome.debugger`:** Attaches **only** during active **Act** runs on `https://docs.google.com/spreadsheets/` tabs and detaches automatically when the run ends, pauses, or stops. Only three CDP commands are allowlisted: `Input.insertText`, `Input.dispatchKeyEvent`, and `Input.dispatchMouseEvent` (no `Runtime.evaluate`, `Network.*`, cookies, or storage). Normal websites never display Chrome's debugging banner.
- **Google Sheets safety & verification:** `fill_sheet_rows` writes cells via the Name Box + Formula Bar (falling back to character-by-character trusted key events when needed), reads back the first cell to confirm persistence before claiming success, caps calls at 50 rows x 20 cols (400 cells, 500 chars/cell), and blocks `=IMPORTDATA`, `=IMPORTXML`, `=IMPORTHTML`, `=IMPORTFEED`, `=IMPORTRANGE`, `=IMAGE`, and `=WEBSERVICE` formulas.
- **Login & secret guards:** Blocks visible `password`, `one-time-code`, and `cc-*` fields, visible payment/auth iframes (`>= 80x60px`), and top-level `accounts.google.com` / `login.microsoftonline.com` pages (ignoring hidden Google Workspace keepalive iframes so signed-in Sheets/Docs work). Redacts Luhn card numbers, SSNs, tokens, `AIza` / `AQ.` keys, and sensitive URL query params before storage or model calls.
- **Safe Markdown rendering:** Assistant responses render with pure React JSX (`extension/src/sidepanel/markdown.ts`, no `dangerouslySetInnerHTML`) and restrict clickable links to `http:` / `https:` URLs without embedded credentials.
- **Dual policy enforcement:** Both the backend (`ExtensionBrowserExecutor`) and extension (`extension/src/shared/policy.ts`) independently validate every tool call, keep **Ask** mode strictly read-only, require single-use parameter-bound approvals for consequential actions, and separate `perform_action` from `reply_to_user` with `tool_choice: "required"`.
- **Key safety:** Never commit `.env` or paste API keys into prompts/tasks. If a key was ever shared in chat, rotate or restrict it in [Google AI Studio](https://ai.google.dev/gemini-api/docs/api-key).

---

## Optional remote Playwright dashboard & backend stack

Use the web dashboard for account management, Knowledge uploads, Memory, task history, analytics, and isolated Playwright runs on synthetic `demo.test` fixtures.

Prerequisites for the container stack: Docker with Compose v2 and Buildx, Python 3, and GNU Make.

```sh
make dev
```

Without Make, run `python scripts/setup.py` followed by `docker compose up --build -d --wait`. Open [localhost:3000](http://localhost:3000) and create a test account (password at least 10 characters). API docs live at [localhost:8000/docs](http://localhost:8000/docs) and readiness at [localhost:8000/api/v1/ready](http://localhost:8000/api/v1/ready). Stop with `docker compose down`.

> **Important Compose caveat:** `docker-compose.yml` does **not** currently forward `MODEL_PROVIDER`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `MODEL_ALLOW_CONTEXT`, `MODEL_VISION`, or `EXTENSION_ALLOW_LOOPBACK` to the `api` service, and the isolated `worker` container intentionally has no public egress. Run the FastAPI API (and worker, if using external providers) on the host whenever using `.env` with Gemini.

---

## Commands reference

| Command | Scope |
| --- | --- |
| `cd extension && npm run lint` | Biome lint/format check across the MV3 extension |
| `cd extension && npm run typecheck` | TypeScript strict check for the extension |
| `cd extension && npm test` | Extension unit tests (privacy, policy, tool schemas, retries, Markdown, Sheets) |
| `cd extension && npm run build` | Production MV3 build into `extension/dist/` |
| `cd extension && npm run e2e` | Playwright E2E against local fixture pages (set `PW_CHANNEL=msedge` to use installed Edge) |
| `make setup` | Generate local secrets, start Postgres & Redis, install locked deps & browsers |
| `make migrate` | Apply Alembic database revisions |
| `make lint` | Ruff, mypy, Biome, and TypeScript (backend + frontend) |
| `make test` | Python and Node tests against an isolated migrated development database |
| `make dev` | Build and run the full Compose stack |
| `make e2e` | Run Playwright UI + worker tests on `demo.test` fixtures |
| `make eval` | Run 16 deterministic scenarios on a disposable local stack |
| `cd frontend && npm run build` | Build production Next.js output |

---

## Known limitations & technical notes

- **PDF uploads require the backend:** Standalone Direct Gemini and Ollama modes only support pasted plain text in **Library -> Docs**.
- **Backend copilot schema parity:** `extension/src/background/provider.ts` uses the split two-tool schema (`perform_action` / `reply_to_user`) and transient `502`/`503`/`504` retries. `backend/app/agents/copilot.py` still uses a single `copilot_step` tool.
- **Google Sheets shortcuts:** `replaceActiveTextTrusted()` uses `Ctrl+A` (`modifiers: 2`), tested for Windows/Linux; macOS users may need `Meta` (`modifiers: 4`). Make sure the **Formula Bar** is visible (`View -> Show -> Formula bar`) and DevTools is closed on the Sheets tab.
- **Local vs production:** This repo is a development build (`COOKIE_SECURE=false` locally). Public production deployment requires `COOKIE_SECURE=true`, explicit `EXTENSION_ORIGINS`, per-job isolation, quotas, TLS, and backup/restore drills per [review-current.md](docs/security/review-current.md).
- **Dashboard external browsing:** Remote Playwright mode remains read-only on explicitly allowlisted HTTPS pages with no JS/redirects/downloads; interactive browsing happens inside the MV3 extension.
