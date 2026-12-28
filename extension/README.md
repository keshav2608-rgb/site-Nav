# SiteNav Copilot · Chrome Side Panel Extension

Manifest V3 side-panel AI copilot that sits beside the website you are visiting, reads authorized active tabs on demand, chats naturally, and performs policy-checked live browser actions with explicit approvals.

## Build & Load in Chrome / Edge

```sh
cd extension
npm install
npm run build
```

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `extension/dist/`.
4. Click the **SiteNav Copilot** toolbar icon or press **Alt+Shift+S** to open the side panel beside any HTTP/HTTPS site.

## Connection modes

- **SiteNav backend (primary):** Sign in against your local FastAPI backend (`http://localhost:8000` by default) to reuse PostgreSQL conversation history, TXT/PDF/DOCX document uploads (RAG), personal memory, server-side Gemini key custody, dual policy checks, and audit logs. Run `make dev` or start FastAPI + PostgreSQL + Redis from the repo root.
- **Direct Gemini API (local key):** Supply your own Gemini key in Settings (stored only in local Chrome extension storage).
- **OpenAI-compatible / Local Ollama:** Connect an HTTPS endpoint or `http://localhost:11434/v1`.
- **Offline demo:** Deterministic zero-key mode for summarizing pages, searching directories, comparing items, filling forms (with approval before submit), and checking prompt-injection/login handling.

## Privacy & safety boundaries

- Reads the active tab only when you open the sidebar or send a message (zero idle background browsing collection).
- Uses `activeTab` alongside `<all_urls>` host permissions because Chrome MV3's `activeTab` alone does not activate from inside `chrome.sidePanel` controls. Use the header shield button to pause any website at any time.
- Blocks `chrome://`, `edge://`, `about:`, Web Store, `.pdf`, password/OTP/card inputs, login automation, and secret-shaped text.
- Requires explicit Approve/Deny confirmation bound to exact tab URL, action, destination, and live form field snapshot before consequential actions (submit, send, buy, delete, upload, cross-origin navigation, non-search `Enter`).

## Checks

```sh
cd extension
npm run lint
npm run typecheck
npm test
npm run build
npm run e2e
```
