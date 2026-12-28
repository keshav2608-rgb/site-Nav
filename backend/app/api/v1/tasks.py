from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Request, Response
from redis.exceptions import RedisError
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import DB, Owner
from app.core.config import config
from app.models import Approval, Audit, Event, Settings, Task
from app.schemas.task import (
    ApprovalView,
    Browser,
    EventView,
    Instruction,
    Preferences,
    Tab,
    TaskView,
)
from app.services.events import emit
from app.services.lifecycle import LEGAL, TERMINAL, transition

router = APIRouter(tags=["tasks"])
Limit = Annotated[int, Query(ge=1, le=200)]
Offset = Annotated[int, Query(ge=0, le=2**31 - 1)]


async def owned(db: AsyncSession, user_id: str, task_id: str, lock: bool = False) -> Task:
    stmt = select(Task).where(Task.user_id == user_id, Task.id == task_id)
    row = await db.scalar(stmt.with_for_update() if lock else stmt)
    if not row:
        raise HTTPException(404, "Task not found")
    return row


@router.get("/settings", tags=["settings"])
async def settings(user: Owner, db: DB) -> Preferences:
    return Preferences.model_validate(await db.get(Settings, user.id))


@router.patch("/settings", tags=["settings"])
async def save_settings(data: Preferences, user: Owner, db: DB) -> Preferences:
    prefs = await db.get(Settings, user.id, with_for_update=True)
    if not prefs:
        raise HTTPException(404, "Settings unavailable")
    for key, value in data.model_dump(exclude_unset=True).items():
        setattr(prefs, key, value)
    if not prefs.stream and "stream" in data.model_fields_set:
        await db.execute(
            update(Task)
            .where(Task.user_id == user.id)
            .values(screenshot=None, updated_at=Task.updated_at)
        )
    db.add(Audit(user_id=user.id, operation="settings.changed"))
    await db.commit()
    return Preferences.model_validate(prefs)


@router.get("/tasks")
async def tasks(
    user: Owner,
    db: DB,
    q: Annotated[str, Query(max_length=500)] = "",
    status: str | None = None,
    offset: Offset = 0,
    limit: Limit = 50,
) -> list[TaskView]:
    query = select(Task).where(Task.user_id == user.id)
    if status:
        if status not in TERMINAL and status not in LEGAL:
            raise HTTPException(422, "Unknown task status")
        query = query.where(Task.status == status)
    if q:
        query = query.where(Task.instruction.icontains(q, autoescape=True))
    rows = await db.scalars(query.order_by(Task.created_at.desc()).offset(offset).limit(limit))
    return [TaskView.model_validate(row) for row in rows]


@router.post("/tasks", status_code=201)
async def create(data: Instruction, request: Request, user: Owner, db: DB) -> TaskView:
    await db.refresh(user, with_for_update=True)
    count = await db.scalar(
        select(func.count())
        .select_from(Task)
        .where(Task.user_id == user.id, Task.status.not_in(TERMINAL))
    )
    if count and count >= config.max_active_tasks:
        raise HTTPException(429, "Active task limit reached")
    task = Task(user_id=user.id, instruction=data.instruction, status="CREATED")
    db.add(task)
    await emit(db, task, "task.created", {"status": task.status})
    transition(task, "QUEUED")
    await emit(db, task, "task.updated", {"status": task.status})
    await db.commit()
    # A committed QUEUED row doubles as the worker's durable outbox.
    try:
        await request.app.state.queue.enqueue_job(
            "execute_task", task.id, _job_id=f"task:{task.id}"
        )
    except (RedisError, OSError):
        pass
    return TaskView.model_validate(task)


@router.get("/tasks/{task_id}")
async def detail(task_id: str, user: Owner, db: DB) -> TaskView:
    return TaskView.model_validate(await owned(db, user.id, task_id))


@router.post("/tasks/{task_id}/repeat", status_code=201)
async def repeat(task_id: str, request: Request, user: Owner, db: DB) -> TaskView:
    original = await owned(db, user.id, task_id)
    return await create(Instruction(instruction=original.instruction), request, user, db)


async def control(task_id: str, user_id: str, db: AsyncSession, status: str) -> TaskView:
    row = await owned(db, user_id, task_id, True)
    if status == "CANCEL_REQUESTED":
        if row.status == "QUEUED":
            status = "CANCELLED"
        await db.execute(
            update(Approval)
            .where(Approval.task_id == row.id, Approval.status == "PENDING")
            .values(status="EXPIRED")
        )
    elif status == "RUNNING" and row.status != "PAUSED":
        raise HTTPException(409, "Only paused tasks can be resumed")
    transition(row, status)
    event = {"RUNNING": "task.resumed", "CANCELLED": "task.cancelled"}.get(status, "task.updated")
    await emit(db, row, event, {"status": status})
    db.add(Audit(user_id=user_id, operation=event, resource_id=row.id))
    await db.commit()
    return TaskView.model_validate(row)


@router.post("/tasks/{task_id}/pause")
async def pause(task_id: str, user: Owner, db: DB) -> TaskView:
    return await control(task_id, user.id, db, "PAUSE_REQUESTED")


@router.post("/tasks/{task_id}/resume")
async def resume(task_id: str, user: Owner, db: DB) -> TaskView:
    return await control(task_id, user.id, db, "RUNNING")


@router.post("/tasks/{task_id}/cancel")
async def cancel(task_id: str, user: Owner, db: DB) -> TaskView:
    return await control(task_id, user.id, db, "CANCEL_REQUESTED")


@router.get("/tasks/{task_id}/result")
async def result(task_id: str, user: Owner, db: DB) -> dict:
    row = await owned(db, user.id, task_id)
    if row.result is None:
        raise HTTPException(404, "Result unavailable")
    return row.result


async def event_page(db: AsyncSession, task_id: str, after: int, limit: int) -> list[EventView]:
    events = await db.scalars(
        select(Event)
        .where(Event.task_id == task_id, Event.sequence > after)
        .order_by(Event.sequence)
        .limit(limit)
    )
    return [EventView.model_validate(event) for event in events]


@router.get("/tasks/{task_id}/events")
async def events(
    task_id: str, user: Owner, db: DB, after: Offset = 0, limit: Limit = 200
) -> list[EventView]:
    await owned(db, user.id, task_id)
    return await event_page(db, task_id, after, limit)


@router.get("/tasks/{task_id}/browser")
async def browser(task_id: str, user: Owner, db: DB) -> Browser:
    return Browser.model_validate((await owned(db, user.id, task_id)).browser or {})


@router.get("/tasks/{task_id}/browser/tabs")
async def tabs(task_id: str, user: Owner, db: DB) -> list[Tab]:
    return (await browser(task_id, user, db)).tabs


@router.get(
    "/tasks/{task_id}/browser/screenshot",
    response_class=Response,
    responses={200: {"content": {"image/jpeg": {}}}},
)
async def screenshot(task_id: str, user: Owner, db: DB) -> Response:
    data = await db.scalar(
        select(Task.screenshot)
        .join(Settings, Settings.user_id == Task.user_id)
        .where(Task.user_id == user.id, Task.id == task_id, Settings.stream)
    )
    if not data:
        raise HTTPException(404, "Screenshot unavailable")
    return Response(data, media_type="image/jpeg")


@router.get("/tasks/{task_id}/approvals")
async def approvals(task_id: str, user: Owner, db: DB) -> list[ApprovalView]:
    await owned(db, user.id, task_id)
    rows = await db.scalars(
        select(Approval)
        .where(Approval.user_id == user.id, Approval.task_id == task_id)
        .order_by(Approval.created_at.desc())
    )
    return [ApprovalView.model_validate(row) for row in rows]
