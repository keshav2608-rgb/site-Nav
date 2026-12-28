"""Exercise worker termination when Chromium disappears under a real running task."""

from uuid import uuid4

from sqlalchemy import delete, select

from app.browser.engine import Browser
from app.core.db import Session, engine
from app.models import Event, Settings, Task, User
from app.workers.execution import execute_task


async def test_crash_stops_without_replaying_tool(monkeypatch):
    calls = []
    original = Browser.run

    async def interrupt(self, action):
        calls.append(action["name"])
        if len(calls) == 2:
            await self.browser.close()
        return await original(self, action)

    monkeypatch.setattr(Browser, "run", interrupt)
    monkeypatch.setenv("STEP_SECONDS", "0.1")
    async with Session.begin() as db:
        user = User(email=f"{uuid4()}@example.test", password_hash="disabled")
        db.add(user)
        await db.flush()
        task = Task(
            user_id=user.id, instruction="Search for internship opportunities", status="QUEUED"
        )
        db.add_all([Settings(user_id=user.id), task])
    try:
        await execute_task({}, task.id)
        await execute_task({}, task.id)
        async with Session() as db:
            final = await db.get(Task, task.id)
            assert final.status == "FAILED"
            assert not final.result
            assert not final.lease_id
            assert calls == ["open_url", "type_text"]
            events = (
                await db.scalars(
                    select(Event).where(Event.task_id == task.id).order_by(Event.sequence)
                )
            ).all()
            assert events[-1].type == "task.failed"
            assert [
                event.payload["message"] for event in events if event.type == "tool.failed"
            ] == ["browser_crashed"]
    finally:
        async with Session.begin() as db:
            await db.execute(delete(User).where(User.id == user.id))
        await engine.dispose()
