# SiteNav architecture

```mermaid
flowchart LR
 Web[Next.js] -->|REST and WebSocket| API[FastAPI]
 API --> DB[(PostgreSQL + pgvector)]
 API --> Q[(Redis ARQ)]
 Q --> Worker
 Worker --> DB
 Worker -->|Private Playwright connection| Chrome[Chromium container]
 Worker --> Model[Optional model]
 Worker --> Files[Local volume or S3]
 API --> Files
 Worker -->|Bounded subprocess| Parser
```

The planner uses the offline adapter unless the owner selects configured processing. The worker selects an OpenAI-compatible service or the fixed Gemini endpoint using operator configuration. Reference sharing, frame sharing and external embeddings are separate owner settings introduced in migration 0003. Requests already dispatched cannot be recalled. Ingestion rechecks the owner before additional external batches and before publishing the vectors. Revocation during ingestion can require reprocessing.

PostgreSQL is authoritative. app.services.lifecycle validates transitions. Task writers hold a row lock for each short transaction. The task row doubles as a durable outbox and the ARQ job ID is derived from its identifier. A worker may claim a queued task once. Every subsequent write requires the matching lease. The watchdog polls for cancellation and renews leases. Reconciliation runs every 15 seconds when worker capacity is available. It re-enqueues missed deliveries and fails expired leases without replaying actions.

```mermaid
sequenceDiagram
 participant Web
 participant API
 participant DB
 participant Worker
 participant Browser
 Web->>API: Submit instruction with session
 API->>DB: Persist task and initial events
 API->>Worker: Queue task ID through Redis
 Worker->>DB: Claim and retrieve scoped context
 loop Within budget
 Worker->>Worker: Select and validate typed tool
 opt Consent needed
 Worker->>DB: Store exact proposal and expiry
 API-->>Web: Replay owner events
 Web->>API: Approve or deny
 API->>DB: Record one-time response
 Worker->>DB: Check identity, destination, action and expiry
 end
 Worker->>Browser: Dispatch only if permitted
 Browser-->>Worker: Observed page and masked frame
 Worker->>DB: Update checkpoint, plan and event sequence
 API-->>Web: Stream events and latest-frame reference
 end
 Worker->>DB: Verify excerpts and finalize
```

## Data model

```mermaid
erDiagram
 users ||--o{ sessions : owns
 users ||--o{ password_resets : requests
 users ||--|| settings : configures
 users ||--o{ tasks : starts
 users ||--o{ audit : generates
 tasks ||--o{ events : records
 tasks ||--o{ approvals : requires
 users ||--o{ approvals : decides
 users ||--o{ documents : uploads
 documents ||--o{ chunks : contains
 users ||--o{ memories : saves
```

The migrations in backend/alembic/versions define constraints, indexes and cascades. UUID strings identify resources, except numeric chunk IDs and settings keyed by user. Unique event sequences enable replay. Documents own vector records by foreign key. Memory kinds partition preferences, episodes and workflows. Recent observations are transient. The durable task aggregates the latest plan, usage, checkpoint, browser metadata, error and result. Historical tool outcomes and durations are in events. The latest screenshot is overwritten and successful final frames are cleared by reconciliation after ten minutes. Turning streaming off clears saved frames. A deleted document can remain cited in historical results.

Tasks move from CREATED to QUEUED, PLANNING and RUNNING. A running task can request consent or pause. The owner may resume a paused browser while its worker is alive. Cancellation interrupts dispatch. COMPLETED, FAILED, CANCELLED and TIMED_OUT are terminal. Repeat creates a fresh task. WAITING_FOR_USER is reserved for future manual handoff. Login requirements currently stop the run.
