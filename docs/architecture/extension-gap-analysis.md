# Chrome Extension Copilot Gap Analysis & Migration Plan

This document audits the existing `site-Nav` baseline (`860534f`) against the revised **Browser Side-Panel AI Copilot** product vision and tracks what is reused, adapted, preserved, and newly added.

## Component Audit Matrix

| Existing Component | Location | Disposition | Notes |
| --- | --- | --- | --- |
| FastAPI app & versioned API | `backend/app/main.py` | **Reuse + Extend** | Mount `/api/v1/copilot` alongside existing routes; keep `/api/v1/health`, `/api/v1/ready`, and OpenAPI contract checks. |
| Auth & session storage | `backend/app/core/auth.py`, `backend/app/api/v1/auth.py` | **Adapt** | Reuse existing `sessions` table (SHA-256 digest, TTL, revocation) for extension `Authorization: Bearer` tokens via `POST /api/v1/auth/extension/login`. Keep `HttpOnly` + `SameSite=strict` cookies intact for the web dashboard. |
| Origin / CSRF / rate guards | `backend/app/core/guards.py`, `backend/app/core/config.py` | **Adapt** | Keep strict cookie-origin checks; add `EXTENSION_ORIGINS` allowlist (and local dev unpacked `chrome-extension://` support only when `COOKIE_SECURE=false` with bearer auth or extension login). Never allow arbitrary foreign `https://` origins. |
| PostgreSQL schema & migrations | `backend/app/models/__init__.py`, `backend/alembic/` | **Reuse (0 migrations)** | Persist copilot sessions as `Task` rows (`browser.executor = "extension"`), step/reply history as `Event` rows, consent requests as `Approval` rows, and actions in `Audit`. |
| RAG, document ingestion & memory | `backend/app/rag/` | **Reuse** | Reuse TXT/PDF/DOCX parsing, hybrid pgvector+keyword search, owner isolation, `context.build()`, `/documents`, and `/memories`. |
| LLM provider abstraction | `backend/app/agents/providers.py` | **Reuse + Adapt** | Reuse Gemini/OpenAI-compatible HTTPS conventions, `max_tokens`, timeouts, and privacy gates in `backend/app/agents/copilot.py` for multi-turn conversational replies alongside tool actions. |
| Offline deterministic planner | `backend/app/agents/offline.py` | **Preserve + Add Copilot Mode** | Keep fixture planner intact for Playwright evals; add `offline_copilot_decide()` in `backend/app/agents/copilot.py` for zero-key extension testing. |
| Privacy & credential scrubber | `backend/app/security/privacy.py` | **Reuse + Mirror** | Reuse on backend and mirror in `extension/src/shared/privacy.ts` so credentials/tokens are blocked client-side before leaving Chrome. |
| Action policy & approval engine | `backend/app/security/policy.py`, `backend/app/services/lifecycle.py` | **Reuse + Extend** | Add `ExtensionBrowserExecutor` deterministic policy gate (`backend/app/browser/executor.py`) with dual verification mirrored in `extension/src/shared/policy.ts`. Use live DOM form snapshots instead of inferred `type_text` history. |
| Playwright browser engine | `backend/app/browser/engine.py`, `backend/app/workers/` | **Preserve behind interface** | Wrap `Browser` in `PlaywrightBrowserExecutor` so remote isolated automation remains available as an optional executor. |
| Next.js web dashboard | `frontend/` | **Preserve unchanged** | Retained for account management, settings, document uploads, history, analytics, and optional remote Playwright tasks. |
| Native Chrome Side Panel | `extension/` | **New** | MV3 extension (`sidePanel`, `scripting`, `tabs`, `activeTab`, `storage`, `<all_urls>`) with sidebar chat, live DOM indexing, action highlights, Ask/Act toggle, dual policy gate, approvals, pause/stop, backend SSE sync, document upload, and memory controls. |

## Permission Reconciliation

Chrome MV3's `activeTab` permission is **not** activated by interactions originating inside `chrome.sidePanel` (documented Chrome platform behavior). Per explicit user approval ("all urls access should work"), the extension declares `activeTab` alongside `"host_permissions": ["<all_urls>"]` so side-panel actions work on any HTTP/HTTPS tab the user visits, **paired with**:

- Zero background browsing collection while idle (snapshots run only when the sidebar is opened or a turn executes).
- Restricted scheme/store/PDF blocking (`chrome://`, `edge://`, `about:`, Web Store, `.pdf`).
- Per-site pause/block button right in the sidebar header.
- Task-scoped tab ID pinning so switching tabs mid-run never targets the wrong page.
- Independent server + client approval enforcement before any consequential action (submit, send, buy, delete, upload, cross-origin navigation, non-search `Enter`).

## Migration Sequence

1. **Contracts & Backend Reuse (no migrations):** Add `BrowserExecutor` (`ExtensionBrowserExecutor` + `PlaywrightBrowserExecutor`), conversational `copilot.py` planner, bearer auth/CORS hooks, `/api/v1/copilot/*` SSE routes, and update `docs/contracts/openapi.json`.
2. **Security Audit & Dual Policy Hardening:** Independently review DOM masking, prompt injection boundaries, approval TOCTOU checks, and origin/CSRF rules; patch every actionable finding.
3. **Native MV3 Sidebar & Backend Integration:** Build chat UI, active-tab context bar, inline approvals, library (conversations/documents/memory), auth login, SSE streaming, and fallback local/offline modes.
4. **Verification & CI:** Run Python lint/type/unit/security/contract tests, extension lint/type/unit/build, real Chromium unpacked extension E2E against local fixture pages (and backend SSE flow), plus visual screenshot review.
