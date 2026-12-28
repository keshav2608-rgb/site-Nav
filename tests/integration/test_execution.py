"""Integration through the actual worker with isolated, ephemeral database records."""

import asyncio
from uuid import uuid4

import pytest
from sqlalchemy import delete, select

from app.core.db import Session, engine
from app.models import Approval, Event, Settings, Task, User
from app.workers.execution import execute_task


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "goal,decision,expected",
    [
        ("Open a website and search for Python developer internships.", None, "COMPLETED"),
        ("Test missing element", None, "COMPLETED"),
        ("Submit application", "DENIED", "FAILED"),
        ("Submit application", "APPROVED", "COMPLETED"),
    ],
)
async def test_run(goal, decision, expected, monkeypatch):
    monkeypatch.setenv("STEP_SECONDS", "0.1")
    async with Session.begin() as db:
        user = User(email=f"{uuid4()}@example.org", password_hash="unusable")
        db.add(user)
        await db.flush()
        task = Task(user_id=user.id, status="QUEUED", instruction=goal)
        db.add_all([task, Settings(user_id=user.id)])
    try:
        job = asyncio.create_task(execute_task({}, task.id))
        if decision:
            while not job.done():
                async with Session.begin() as db:
                    approval = await db.scalar(select(Approval).where(Approval.task_id == task.id))
                    if approval:
                        assert approval.action["fields"]["Full name"] == "Alex Morgan"
                        approval.status = decision
                        break
                await asyncio.sleep(0.1)
        await job
        await execute_task({}, task.id)
        async with Session() as db:
            saved = await db.get(Task, task.id)
            assert saved.status == expected, saved.error
            events = (
                await db.scalars(
                    select(Event).where(Event.task_id == task.id).order_by(Event.sequence)
                )
            ).all()
            assert [e.sequence for e in events] == list(range(1, len(events) + 1))
            assert sum(e.type == "task.started" for e in events) == 1
            if not decision:
                assert len(saved.result["sources"]) == 5
                assert saved.usage["retries"] == int("missing" in goal)
            else:
                assert ("/submitted" in saved.browser["url"]) == (decision == "APPROVED")
    finally:
        async with Session.begin() as db:
            await db.execute(delete(User).where(User.id == user.id))
        await engine.dispose()
