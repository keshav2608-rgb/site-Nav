# Modular service
```mermaid
flowchart LR
 Web[Next.js] -->|REST + WebSocket| API[FastAPI]
 API --> DB[(Postgres + vector)]
 API --> Q[(Redis ARQ)]
 Q --> Worker
 Worker --> DB
 Worker --> Chromium
 Worker --> Model[Optional model]
 API --> Store[Private object storage]
```
See contracts for ownership and wire types. Use row locks to serialize event creation and task claims. Persist a JSON plan, checkpoint, browser metadata and usage on the aggregate. Keep append-only action records in events. Expire screenshot on cleanup. User deletion cascades relational data. Explicitly purge associated objects.
```mermaid
erDiagram
 users ||--o{ sessions : owns
 users ||--|| settings : configures
 users ||--o{ tasks : starts
 tasks ||--o{ events : records
 tasks ||--o{ approvals : requires
 users ||--o{ documents : uploads
 documents ||--o{ chunks : contains
 users ||--o{ memories : saves
```
Lifecycle CREATED to QUEUED to PLANNING to RUNNING, with bounded approval, user and pause waits. Cancellation interrupts dispatch. Terminal outcomes COMPLETED, FAILED, CANCELLED or TIMED_OUT never reopen. Repeat uses a fresh task.
