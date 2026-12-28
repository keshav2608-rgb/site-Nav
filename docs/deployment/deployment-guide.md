# Deployment runbook

## Local
Use Docker Engine with Compose v2 and Buildx, Python 3.13 and GNU Make. From the repo root, `make dev` generates an ignored .env if missing, builds, migrates and starts the stack. Open http://localhost:3000 and verify http://localhost:8000/api/v1/ready. `docker compose ps` lists service state. Run `python scripts/verify_stack.py` in the same Compose environment to check network membership, loopback bindings, worker restrictions and Alembic parity. It expects one replica per service. `docker compose down` retains data. Never rotate volume credentials by deleting .env. Change the database roles and Redis secret in tandem with clients.

For host development install uv and Node 24, then run `make setup migrate`. Start separate shells from backend with `uv run uvicorn app.main:app` and `uv run arq app.workers.main.WorkerSettings`, then from frontend run `npm run dev`. Use localhost consistently. Run `make lint test` on an isolated development database. With the full stack active run `make e2e eval`. CI uses a disposable stack.

On the current Windows host, Docker is in Ubuntu WSL. Keep a WSL shell open during development. From PowerShell in the repo after running `python scripts/setup.py`, use `wsl -d Ubuntu -u root -- docker --config /root/.local/sitenav compose up -d --wait postgres redis` for host development. The project-specific Docker CLI plugins were extracted from Ubuntu packages. For full builds prefer a checkout on the Linux filesystem to avoid scanning Windows node_modules over WSL.

## Production prerequisites
Use immutable container digests built from reviewed commits after CI passes. Never publish from PRs. Require Verify as a branch protection check. Inject secrets from a secret manager, set COOKIE_SECURE=true, set WEB_ORIGIN to the exact HTTPS origin and bake NEXT_PUBLIC_API_URL into the web image at build time. Terminate TLS and upgrade WebSockets at the edge. Example Caddyfile for an edge process on the host:

```
controller.example.org {
    @backend path /api/* /ws/*
    reverse_proxy @backend 127.0.0.1:8000
    reverse_proxy 127.0.0.1:3000
}
```

Use private managed PostgreSQL 16 with vector enabled and private authenticated Redis over TLS. Remove host database and queue port mappings. Grant the runtime database role DML only after migrating with a separate schema owner. Provision a private encrypted bucket, disable public listing and supply S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY and S3_SECRET_KEY. Scope object permissions to application keys and enforce retention on backups. Local Compose uses a private named volume.

The worker network is internal by default for offline fixtures. External models, external storage and live browsing require explicit controlled egress. Compose attaches Chromium solely to the internal render network. The privileged Playwright endpoint must remain unreachable from the host and other services except the worker. Before live use verify OS sandbox enforcement, add per-tenant sandbox lifetimes and isolate the file parser. Enforce outbound denial of private networks, metadata, loopback, DNS rebinding and all destinations except approved public HTTPS endpoints at a gateway. Do not deploy this stack to untrusted tenants. Alert on unhealthy readiness, worker heartbeat loss, queue backlog and stale tasks. Keep telemetry private and exclude request bodies and secrets.

## Backup, restore and rollback
1. Drain tasks and stop application writes. Take a coordinated snapshot of object storage and postgres. For Compose, use `docker compose exec -T postgres pg_dump -U postgres -Fc sitenav > backup.dump` from a POSIX shell outside source control with the project compose file selected. Encrypt backups and test restores in isolation.
2. Initialize a fresh cluster with the application role and vector extension available. Restore into a new empty database with `pg_restore --exit-on-error -d restored backup.dump`. Restore the matching object snapshot. Validate counts, migration version, access boundaries and retrieval with an isolated queue. Never replay uncertain external actions.
3. Run Alembic once before switching traffic. Roll out API, worker and web as a compatible set. Verify readiness, login, fixture execution and events before routing users. On failure drain again, pin previous images and restore the coordinated snapshot if schema incompatible. Reconcile any post-snapshot writes with operators before reopening.

## Operations
Keep stdout and stderr access private. The API emits request_id, route template, status and latency_ms. The worker emits worker.heartbeat with queue depth and expired leases, plus task.end with task_id, provider, status, duration, retries, token and cost counters. Queue depth counts scheduled maintenance work. Inspect task events for timing and browser errors. Reconciliation needs a free worker slot. Alert on absence of ARQ health records and rising queue delays. Configure OTEL_EXPORTER_OTLP_ENDPOINT for a trusted, reachable OTLP HTTP collector. No collector is required offline.

The fetch allowlist is per user, and the configured model or remote embedding host is operator-controlled. Keep model and embedding variables unset for private testing. An external embedding provider receives input during ingestion and lookup. Use scoped keys and rotate them with a rolling restart. Reprocess documents after switching models. Do not proxy Playwright's private service port to any public endpoint.

Test with synthetic data on a disposable stack. The benchmark and browser tests create accounts and retain task records. Browser frames expire after ten minutes on completed jobs. No automatic purge is configured for event history, tasks, approvals or uploaded documents. A failed worker lease terminates the task. Inspect its checkpoint and externally visible outcomes before repeating it. Never assume a stopped request did not reach its destination.
