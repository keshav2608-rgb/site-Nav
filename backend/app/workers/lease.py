"""Short, fenced task transactions. No browser or model I/O while holding a DB lock."""

import asyncio
from contextlib import asynccontextmanager
from datetime import timedelta

from sqlalchemy import select, update

from app.core.db import Session, new_id, utcnow
from app.models import Approval, Settings, Task
from app.services.events import emit
from app.services.lifecycle import TERMINAL, transition


class Stopped(Exception):
    pass


class Denied(Exception):
    pass


class Lease:
    def __init__(self, task_id):
        self.id = task_id
        self.token = new_id()

    @asynccontextmanager
    async def locked(self, claim=False):
        async with Session.begin() as db:
            task = await db.get(Task, self.id, with_for_update=True)
            if (
                not task
                or task.status in TERMINAL
                or (task.status != "QUEUED" if claim else task.lease_id != self.token)
            ):
                raise Stopped
            task.lease_id = self.token
            task.lease_until = utcnow() + timedelta(seconds=45)
            yield db, task

    async def claim(self):
        async with self.locked(True) as (db, t):
            transition(t, "PLANNING")
            await emit(db, t, "task.started", {"status": t.status})
            return t, await db.get(Settings, t.user_id)

    async def watch(self):
        while True:
            async with Session() as db:
                row = (
                    await db.execute(
                        select(Task.status, Task.lease_id, Task.lease_until).where(
                            Task.id == self.id
                        )
                    )
                ).one_or_none()
            if (
                not row
                or row.lease_id != self.token
                or row.status in TERMINAL
                or row.status == "CANCEL_REQUESTED"
            ):
                raise Stopped
            if row.status == "PAUSE_REQUESTED" or row.lease_until < utcnow() + timedelta(
                seconds=30
            ):
                async with self.locked() as (db, t):
                    if t.status == "PAUSE_REQUESTED":
                        transition(t, "PAUSED")
                        await emit(db, t, "task.paused", {"status": t.status})
            await asyncio.sleep(0.25)

    async def ready(self):
        while True:
            async with Session() as db:
                status = await db.scalar(
                    select(Task.status).where(Task.id == self.id, Task.lease_id == self.token)
                )
            if status == "RUNNING":
                return
            if status not in {"PAUSED", "PAUSE_REQUESTED"}:
                raise Stopped
            await asyncio.sleep(0.25)

    async def authorize(self, proposal, destination):
        while True:
            await self.ready()
            async with self.locked() as (db, t):
                if t.status != "RUNNING":
                    continue
                approval = Approval(
                    user_id=t.user_id,
                    task_id=t.id,
                    action=proposal,
                    destination=destination,
                    expires_at=utcnow() + timedelta(seconds=120),
                )
                db.add(approval)
                transition(t, "WAITING_FOR_APPROVAL")
                await emit(
                    db,
                    t,
                    "approval.requested",
                    {"status": t.status, "message": "Review the proposed action"},
                )
                break
        while True:
            await asyncio.sleep(0.3)
            async with Session() as db:
                a = await db.get(Approval, approval.id)
                if a and a.status == "PENDING" and a.expires_at > utcnow():
                    continue
            async with self.locked() as (db, t):
                a = await db.get(Approval, approval.id, with_for_update=True)
                if t.status != "WAITING_FOR_APPROVAL":
                    raise Stopped
                if (
                    a.status != "APPROVED"
                    or a.expires_at <= utcnow()
                    or a.action != proposal
                    or a.destination != destination
                    or a.user_id != t.user_id
                    or a.task_id != t.id
                ):
                    raise Denied
                transition(t, "RUNNING")
                await emit(db, t, "task.updated", {"status": t.status})
                return a.expires_at

    async def finish(self, status, error=None, result=None):
        async with self.locked() as (db, t):
            if t.status == "CANCEL_REQUESTED":
                status, error, result = "CANCELLED", None, None
            if status == "COMPLETED" and t.status != "RUNNING":
                return False
            transition(t, status)
            t.result, t.error = result, error
            if status != "COMPLETED":
                t.screenshot = None
            t.lease_until = None
            t.lease_id = None
            await db.execute(
                update(Approval)
                .where(Approval.task_id == t.id, Approval.status == "PENDING")
                .values(status="EXPIRED")
            )
            await emit(
                db,
                t,
                {"COMPLETED": "task.completed", "CANCELLED": "task.cancelled"}.get(
                    status, "task.failed"
                ),
                {"status": status, "message": error or status.title()},
            )
            return True
