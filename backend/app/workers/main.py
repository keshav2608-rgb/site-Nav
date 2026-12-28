"""ARQ scheduling, durable queue reconciliation and conservative crash handling."""

import json
import os
from datetime import timedelta

from arq import cron
from arq.connections import RedisSettings
from sqlalchemy import select, update

from app.core.config import config
from app.core.db import Session, utcnow
from app.models import Approval, Task
from app.observability.telemetry import configure, logger
from app.rag.ingestion import process_document
from app.services.events import emit
from app.services.lifecycle import TERMINAL, transition
from app.workers.execution import execute_task


async def startup(ctx):
    ctx["tracer"] = configure("sitenav-worker")


async def reconcile(ctx):
    now = utcnow()
    async with Session.begin() as db:
        pending = (
            await db.scalars(
                select(Task.id)
                .where(Task.status == "QUEUED", Task.created_at < now - timedelta(seconds=10))
                .limit(100)
            )
        ).all()
        stale = (
            await db.scalars(
                select(Task)
                .where(Task.lease_until < now, Task.status.not_in(TERMINAL))
                .limit(100)
                .with_for_update(skip_locked=True)
            )
        ).all()
        for task in stale:
            cancelled = task.status == "CANCEL_REQUESTED"
            transition(task, "CANCELLED" if cancelled else "FAILED")
            task.error = "Worker lease expired. Review the last action before repeating."
            task.lease_id = task.lease_until = task.screenshot = None
            await db.execute(
                update(Approval)
                .where(Approval.task_id == task.id, Approval.status == "PENDING")
                .values(status="EXPIRED")
            )
            await emit(
                db,
                task,
                "task.cancelled" if cancelled else "task.failed",
                {"status": task.status, "message": task.error},
            )
        await db.execute(
            update(Task)
            .where(
                Task.status.in_(TERMINAL),
                Task.updated_at < now - timedelta(minutes=10),
                Task.screenshot.is_not(None),
            )
            .values(screenshot=None, updated_at=Task.updated_at)
        )
    logger.info(
        json.dumps(
            {
                "event": "worker.heartbeat",
                "queue_depth": await ctx["redis"].zcard("arq:queue"),
                "expired_leases": len(stale),
            }
        )
    )
    for task_id in pending:
        await ctx["redis"].enqueue_job("execute_task", task_id, _job_id=f"task:{task_id}")


class WorkerSettings:
    on_startup = startup
    functions = [execute_task, process_document]
    redis_settings = RedisSettings.from_dsn(str(config.redis_url))
    handle_signals = os.name != "nt"
    max_jobs = int(os.getenv("WORKER_CONCURRENCY", "3"))
    job_timeout = 3700
    keep_result = 0
    max_tries = 1
    health_check_interval = 15
    cron_jobs = [cron(reconcile, second={0, 15, 30, 45}, run_at_startup=True)]
