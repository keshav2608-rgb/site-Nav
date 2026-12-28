"""Chrome Side Panel copilot routes reusing existing Task, Event, Approval, and Audit tables."""

from __future__ import annotations

import json
import os
from collections.abc import AsyncIterator
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.copilot import Citation, copilot_decide
from app.agents.providers import AgentError
from app.browser.executor import (
    ExtensionAction,
    ExtensionBrowserExecutor,
    ExtensionObservation,
    sanitize_url,
)
from app.core.auth import Owner
from app.core.config import config
from app.core.db import Session, utcnow
from app.models import Approval, Audit, Event, Settings, Task
from app.rag.context import build as build_context
from app.schemas.task import ApprovalView
from app.security.privacy import check_sensitive
from app.services.events import emit
from app.services.lifecycle import TERMINAL, transition

router = APIRouter(prefix="/copilot", tags=["copilot"])
executor = ExtensionBrowserExecutor()
Limit = Annotated[int, Query(ge=1, le=100)]
Offset = Annotated[int, Query(ge=0, le=2**31 - 1)]
APPROVAL_TTL = timedelta(seconds=120)
SSE_HEADERS = {"Cache-Control": "no-store", "X-Accel-Buffering": "no"}


class CopilotSessionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(default="", max_length=200)
    tab_id: int | None = Field(default=None, ge=0)
    url: str = Field(default="", max_length=2048)
    mode: Literal["ask", "act"] = "ask"

    @field_validator("title")
    @classmethod
    def safe_title(cls, value: str) -> str:
        return check_sensitive(value) if value else value


class CopilotSessionView(BaseModel):
    id: str
    title: str
    status: str
    mode: Literal["ask", "act"]
    url: str
    tab_id: int | None
    created_at: datetime
    updated_at: datetime
    usage: dict[str, Any]


class CopilotMessage(BaseModel):
    sequence: int
    role: Literal["user", "assistant"]
    text: str
    citations: list[dict[str, Any]] = Field(default_factory=list)
    timestamp: datetime


class CopilotStep(BaseModel):
    sequence: int
    type: str
    payload: dict[str, Any]
    timestamp: datetime


class CopilotSessionDetail(CopilotSessionView):
    messages: list[CopilotMessage]
    steps: list[CopilotStep]
    approvals: list[ApprovalView]


class StepOutcome(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: ExtensionAction | None = None
    ok: bool = True
    error: str | None = Field(default=None, max_length=300)
    status: Literal["completed", "failed", "denied", "expired"] = "completed"
    url: str = Field(default="", max_length=2048)
    title: str = Field(default="", max_length=256)
    summary: str = Field(default="", max_length=500)


class CopilotTurnRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    instruction: str = Field(min_length=1, max_length=4000)
    mode: Literal["ask", "act"] = "ask"
    observation: ExtensionObservation
    history: list[StepOutcome] = Field(default_factory=list, max_length=30)
    approval_id: str | None = Field(default=None, max_length=36)
    form_fields: dict[str, str] = Field(default_factory=dict)
    tab_id: int | None = Field(default=None, ge=0)
    screenshot_data_url: str | None = Field(default=None, max_length=750_000)

    @field_validator("instruction")
    @classmethod
    def safe_instruction(cls, value: str) -> str:
        return check_sensitive(value)

    @field_validator("form_fields")
    @classmethod
    def bounded_fields(cls, value: dict[str, str]) -> dict[str, str]:
        if len(value) > 40:
            raise ValueError("Too many form fields")
        for key, item in value.items():
            if len(key) > 160 or len(item) > 1000 or "\x00" in key or "\x00" in item:
                raise ValueError("Form field entry invalid")
        return value


class CopilotApprovalDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    approved: bool
    observation_url: str | None = Field(default=None, max_length=2048)
    form_fields: dict[str, str] | None = None

    @field_validator("form_fields")
    @classmethod
    def bounded_optional_fields(cls, value: dict[str, str] | None) -> dict[str, str] | None:
        if value is None:
            return None
        if len(value) > 40:
            raise ValueError("Too many form fields")
        for key, item in value.items():
            if len(key) > 160 or len(item) > 1000 or "\x00" in key or "\x00" in item:
                raise ValueError("Form field entry invalid")
        return value


def _sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _session_view(task: Task) -> CopilotSessionView:
    meta = task.browser or {}
    raw_mode = meta.get("mode")
    mode: Literal["ask", "act"] = "act" if raw_mode == "act" else "ask"
    raw_tab = meta.get("tab_id")
    tab_id = raw_tab if isinstance(raw_tab, int) and raw_tab >= 0 else None
    return CopilotSessionView(
        id=task.id,
        title=task.instruction,
        status=task.status,
        mode=mode,
        url=str(meta.get("url") or ""),
        tab_id=tab_id,
        created_at=task.created_at,
        updated_at=task.updated_at,
        usage=dict(task.usage or {}),
    )


async def _owned_session(
    db: AsyncSession, user_id: str, session_id: str, lock: bool = False
) -> Task:
    stmt = select(Task).where(Task.user_id == user_id, Task.id == session_id)
    task = await db.scalar(stmt.with_for_update() if lock else stmt)
    if not task or (task.browser or {}).get("executor") != "extension":
        raise HTTPException(404, "Copilot session not found")
    return task


def _chunk_text(text: str, size: int = 80) -> list[str]:
    if not text:
        return []
    chunks: list[str] = []
    pos = 0
    while pos < len(text):
        end = min(len(text), pos + size)
        if end < len(text):
            split = text.rfind(" ", pos, end)
            if split > pos:
                end = split + 1
        chunks.append(text[pos:end])
        pos = end
    return chunks


def _step_signature(step: StepOutcome, count: int) -> str:
    action_name = step.action.name if step.action else ""
    return f"{count}:{action_name}:{step.status}:{int(step.ok)}:{sanitize_url(step.url)}"


def _update_browser_meta(task: Task, data: CopilotTurnRequest) -> str:
    previous_url = str((task.browser or {}).get("url") or "")
    safe_url = sanitize_url(data.observation.url)
    tab_id = data.tab_id if data.tab_id is not None else data.observation.active_tab_id
    tabs = [
        {"id": t.id, "url": sanitize_url(t.url), "title": t.title}
        for t in data.observation.tabs[:20]
    ]
    task.browser = {
        "executor": "extension",
        "mode": data.mode,
        "tab_id": tab_id,
        "url": safe_url,
        "title": data.observation.title[:256],
        "tabs": tabs,
    }
    return previous_url


async def _record_last_step(
    db: AsyncSession, task: Task, data: CopilotTurnRequest, previous_url: str
) -> None:
    if not data.history:
        return
    last = data.history[-1]
    sig = _step_signature(last, len(data.history))
    checkpoint = dict(task.checkpoint or {})
    if checkpoint.get("last_step_sig") == sig:
        return
    action_name = last.action.name if last.action else "step"
    ok = last.ok and last.status == "completed" and not last.error
    suffix = "completed" if ok else "failed"
    payload: dict[str, Any] = {
        "message": last.error or action_name,
        "action": action_name,
        "status": last.status,
        "index": len(data.history) - 1,
    }
    await emit(db, task, f"tool.{suffix}", payload)
    await emit(db, task, f"step.{suffix}", {"index": len(data.history) - 1, "action": action_name})
    current_url = sanitize_url(data.observation.url)
    if current_url and current_url != previous_url:
        await emit(
            db,
            task,
            "browser.navigated",
            {"message": data.observation.title[:256], "url": current_url},
        )
    checkpoint["last_step_sig"] = sig
    checkpoint["last_action"] = action_name
    checkpoint["last_error"] = last.error
    task.checkpoint = checkpoint


@router.post("/sessions", status_code=201)
async def create_session(data: CopilotSessionCreate, user: Owner) -> CopilotSessionView:
    safe_url = sanitize_url(data.url)
    async with Session() as db:
        await db.refresh(user, with_for_update=True)
        count = await db.scalar(
            select(func.count())
            .select_from(Task)
            .where(Task.user_id == user.id, Task.status.not_in(TERMINAL))
        )
        if count and count >= config.max_active_tasks:
            raise HTTPException(429, "Active task limit reached")
        task = Task(
            user_id=user.id,
            instruction=data.title or "Side panel session",
            status="CREATED",
            browser={
                "executor": "extension",
                "mode": data.mode,
                "tab_id": data.tab_id,
                "url": safe_url,
                "title": "",
                "tabs": [],
            },
        )
        db.add(task)
        await emit(db, task, "task.created", {"status": task.status, "executor": "extension"})
        for next_status in ("QUEUED", "PLANNING", "RUNNING"):
            transition(task, next_status)
            await emit(db, task, "task.updated", {"status": task.status, "executor": "extension"})
        db.add(Audit(user_id=user.id, operation="copilot.session.created", resource_id=task.id))
        await db.commit()
        return _session_view(task)


@router.get("/sessions")
async def list_sessions(
    user: Owner, offset: Offset = 0, limit: Limit = 50
) -> list[CopilotSessionView]:
    async with Session() as db:
        rows = await db.scalars(
            select(Task)
            .where(
                Task.user_id == user.id,
                Task.browser["executor"].as_string() == "extension",
            )
            .order_by(Task.created_at.desc())
            .offset(offset)
            .limit(limit)
        )
        return [_session_view(row) for row in rows]


@router.get("/sessions/{session_id}")
async def get_session(session_id: str, user: Owner) -> CopilotSessionDetail:
    async with Session() as db:
        task = await _owned_session(db, user.id, session_id)
        events = list(
            await db.scalars(
                select(Event).where(Event.task_id == task.id).order_by(Event.sequence).limit(500)
            )
        )
        approvals = list(
            await db.scalars(
                select(Approval)
                .where(Approval.user_id == user.id, Approval.task_id == task.id)
                .order_by(Approval.created_at.desc())
            )
        )
    messages: list[CopilotMessage] = []
    steps: list[CopilotStep] = []
    step_types = {
        "tool.started",
        "tool.completed",
        "tool.failed",
        "approval.requested",
        "approval.resolved",
        "approval.consumed",
        "browser.navigated",
    }
    for event in events:
        if event.type == "copilot.user":
            messages.append(
                CopilotMessage(
                    sequence=event.sequence,
                    role="user",
                    text=str(event.payload.get("text") or ""),
                    timestamp=event.timestamp,
                )
            )
        elif event.type == "copilot.reply":
            messages.append(
                CopilotMessage(
                    sequence=event.sequence,
                    role="assistant",
                    text=str(event.payload.get("text") or ""),
                    citations=list(event.payload.get("citations") or []),
                    timestamp=event.timestamp,
                )
            )
        elif event.type in step_types:
            steps.append(
                CopilotStep(
                    sequence=event.sequence,
                    type=event.type,
                    payload=dict(event.payload or {}),
                    timestamp=event.timestamp,
                )
            )
    view = _session_view(task)
    return CopilotSessionDetail(
        **view.model_dump(),
        messages=messages,
        steps=steps,
        approvals=[ApprovalView.model_validate(row) for row in approvals],
    )


async def _consume_approval(
    db: AsyncSession,
    user_id: str,
    task: Task,
    data: CopilotTurnRequest,
) -> tuple[ExtensionAction, dict[str, Any]]:
    row = await db.scalar(
        select(Approval)
        .where(
            Approval.id == data.approval_id,
            Approval.user_id == user_id,
            Approval.task_id == task.id,
        )
        .with_for_update()
    )
    if not row:
        raise HTTPException(404, "Approval not found")
    if row.status != "APPROVED":
        raise HTTPException(409, "Approval is not approved or was already used")
    if row.expires_at <= utcnow():
        row.status = "EXPIRED"
        await emit(db, task, "approval.resolved", {"approval_id": row.id, "decision": "EXPIRED"})
        await db.commit()
        raise HTTPException(409, "Approval expired")
    stored = row.action or {}
    sorted_fields = dict(sorted(data.form_fields.items()))
    if sanitize_url(data.observation.url) != stored.get("origin_url"):
        raise HTTPException(409, "Page origin changed since approval")
    if sorted_fields != stored.get("form_fields"):
        raise HTTPException(409, "Form fields changed since approval")
    raw_action = stored.get("action")
    if not isinstance(raw_action, dict):
        raise HTTPException(409, "Stored approval action invalid")
    approved_action = ExtensionAction.model_validate(raw_action)
    policy = executor.validate_and_classify(
        approved_action, data.observation, data.mode, sorted_fields
    )
    if policy.kind == "block" or policy.destination != row.destination:
        raise HTTPException(409, "Approved action is no longer permitted")
    row.status = "USED"
    await emit(
        db, task, "approval.consumed", {"approval_id": row.id, "action": approved_action.name}
    )
    await emit(
        db,
        task,
        "tool.started",
        {"message": approved_action.name, "index": len(data.history), "approval_id": row.id},
    )
    db.add(Audit(user_id=user_id, operation="copilot.approval.used", resource_id=row.id))
    return approved_action, {
        "approval_id": row.id,
        "approved": True,
        "destination": policy.destination,
        "target_label": policy.target_label,
        "reason": policy.reason,
    }


@router.post("/sessions/{session_id}/turn")
async def turn(session_id: str, data: CopilotTurnRequest, user: Owner) -> StreamingResponse:
    for key, val in data.form_fields.items():
        try:
            check_sensitive(f"{key}: {val}")
        except ValueError:
            raise HTTPException(422, "Invalid request data") from None

    approved_payload: tuple[ExtensionAction, dict[str, Any]] | None = None
    settings_snapshot: Settings | None = None
    conversation: list[dict[str, str]] = []
    use_context = False

    async with Session() as db:
        task = await _owned_session(db, user.id, session_id, lock=True)
        if task.status in TERMINAL:
            raise HTTPException(409, "Copilot session is already finished")
        if task.status == "PAUSED":
            raise HTTPException(409, "Copilot session is paused")
        if task.status == "WAITING_FOR_APPROVAL":
            raise HTTPException(409, "Resolve pending approval first")

        previous_url = _update_browser_meta(task, data)
        await _record_last_step(db, task, data, previous_url)

        if data.approval_id:
            approved_payload = await _consume_approval(db, user.id, task, data)
            await db.commit()
        else:
            if not data.history:
                await emit(db, task, "copilot.user", {"text": data.instruction, "mode": data.mode})
            saved_settings = await db.get(Settings, user.id)
            settings_snapshot = saved_settings or Settings(user_id=user.id)
            use_context = bool(
                settings_snapshot.use_memory
                and (
                    settings_snapshot.model == "offline"
                    or (
                        settings_snapshot.share_context
                        and os.getenv("MODEL_ALLOW_CONTEXT") == "true"
                    )
                )
            )
            recent_events = list(
                await db.scalars(
                    select(Event)
                    .where(
                        Event.task_id == task.id,
                        Event.type.in_(["copilot.user", "copilot.reply"]),
                    )
                    .order_by(Event.sequence.desc())
                    .limit(10)
                )
            )
            conversation = [
                {
                    "role": "user" if ev.type == "copilot.user" else "assistant",
                    "content": str(ev.payload.get("text") or "")[:1500],
                }
                for ev in reversed(recent_events)
            ]
            await db.commit()

    async def event_stream() -> AsyncIterator[str]:
        if approved_payload is not None:
            action, meta = approved_payload
            yield _sse("plan", {"steps": [f"Execute approved {action.name}"]})
            yield _sse("action", {"action": action.to_dict(), **meta})
            yield _sse("done", {"status": "action"})
            return

        assert settings_snapshot is not None
        try:
            context = await build_context(user.id, data.instruction, use_context)
            history_dicts = [step.model_dump(exclude_none=True) for step in data.history]
            decision = await copilot_decide(
                instruction=data.instruction,
                mode=data.mode,
                observation=data.observation,
                conversation=conversation,
                history=history_dicts,
                context=context,
                settings=settings_snapshot,
                screenshot_data_url=data.screenshot_data_url,
            )
        except AgentError as exc:
            yield _sse("error", {"detail": str(exc)})
            yield _sse("done", {"status": "error"})
            return

        usage = {
            "tokens_used": decision.tokens_used,
            "cost": decision.cost,
            "provider": decision.provider,
        }

        if decision.action is not None:
            policy = executor.validate_and_classify(
                decision.action, data.observation, data.mode, data.form_fields
            )
            async with Session() as db:
                task = await _owned_session(db, user.id, session_id, lock=True)
                if task.status != "RUNNING":
                    yield _sse("done", {"status": "stopped"})
                    return
                task.usage = {
                    **(task.usage or {}),
                    "tokens": int((task.usage or {}).get("tokens", 0)) + decision.tokens_used,
                    "cost": round(float((task.usage or {}).get("cost", 0.0)) + decision.cost, 8),
                    "provider": decision.provider,
                }
                task.plan = {
                    "steps": [{"title": s, "status": "PENDING"} for s in decision.remaining],
                    "provider": decision.provider,
                }
                if policy.kind == "block":
                    await emit(
                        db,
                        task,
                        "tool.failed",
                        {"message": policy.reason, "action": decision.action.name},
                    )
                    await emit(
                        db,
                        task,
                        "copilot.reply",
                        {"text": policy.reason, "citations": [], "provider": decision.provider},
                    )
                    task.result = {"summary": policy.reason, "provider": decision.provider}
                    await db.commit()
                    yield _sse("reply", {"delta": policy.reason, "citations": [], "done": True})
                    yield _sse("usage", usage)
                    yield _sse("done", {"status": "blocked"})
                    return

                if policy.kind == "approve":
                    approval = Approval(
                        user_id=user.id,
                        task_id=task.id,
                        status="PENDING",
                        destination=policy.destination,
                        action={
                            "action": decision.action.to_dict(),
                            "origin_url": policy.origin_url,
                            "form_fields": policy.form_fields,
                            "reason": policy.reason,
                            "target_label": policy.target_label,
                        },
                        expires_at=utcnow() + APPROVAL_TTL,
                    )
                    db.add(approval)
                    await db.flush()
                    transition(task, "WAITING_FOR_APPROVAL")
                    await emit(
                        db,
                        task,
                        "approval.requested",
                        {
                            "approval_id": approval.id,
                            "action": decision.action.name,
                            "destination": policy.destination,
                            "target_label": policy.target_label,
                            "reason": policy.reason,
                        },
                    )
                    await db.commit()
                    yield _sse("plan", {"steps": decision.remaining})
                    yield _sse(
                        "approval",
                        {
                            "approval": ApprovalView.model_validate(approval).model_dump(
                                mode="json"
                            ),
                            "action": decision.action.to_dict(),
                            "reason": policy.reason,
                            "target_label": policy.target_label,
                        },
                    )
                    yield _sse("usage", usage)
                    yield _sse("done", {"status": "waiting_for_approval"})
                    return

                await emit(
                    db,
                    task,
                    "plan.updated",
                    {"message": f"Next: {decision.action.name}"},
                )
                await emit(
                    db,
                    task,
                    "tool.started",
                    {"message": decision.action.name, "index": len(data.history)},
                )
                await db.commit()
            yield _sse("plan", {"steps": decision.remaining})
            yield _sse(
                "action",
                {
                    "action": decision.action.to_dict(),
                    "approved": False,
                    "destination": policy.destination,
                    "target_label": policy.target_label,
                    "reason": policy.reason,
                },
            )
            yield _sse("usage", usage)
            yield _sse("done", {"status": "action"})
            return

        reply_text = decision.reply or ""
        citations_data = [
            c.model_dump(exclude_none=True)
            for c in (decision.citations if isinstance(decision.citations, list) else [])
            if isinstance(c, Citation)
        ]
        async with Session() as db:
            task = await _owned_session(db, user.id, session_id, lock=True)
            if task.status != "RUNNING":
                yield _sse("done", {"status": "stopped"})
                return
            task.usage = {
                **(task.usage or {}),
                "tokens": int((task.usage or {}).get("tokens", 0)) + decision.tokens_used,
                "cost": round(float((task.usage or {}).get("cost", 0.0)) + decision.cost, 8),
                "provider": decision.provider,
            }
            task.result = {
                "summary": reply_text,
                "citations": citations_data,
                "provider": decision.provider,
            }
            await emit(
                db,
                task,
                "copilot.reply",
                {
                    "text": reply_text,
                    "citations": citations_data,
                    "provider": decision.provider,
                },
            )
            await db.commit()

        chunks = _chunk_text(reply_text)
        for idx, chunk in enumerate(chunks):
            is_last = idx == len(chunks) - 1
            payload: dict[str, Any] = {"delta": chunk, "done": is_last}
            if is_last:
                payload["citations"] = citations_data
            yield _sse("reply", payload)
        if not chunks:
            yield _sse("reply", {"delta": "", "citations": citations_data, "done": True})
        yield _sse("usage", usage)
        yield _sse("done", {"status": "reply"})

    return StreamingResponse(event_stream(), media_type="text/event-stream", headers=SSE_HEADERS)


@router.post("/approvals/{approval_id}/decide")
async def decide_approval(
    approval_id: str, data: CopilotApprovalDecision, user: Owner
) -> ApprovalView:
    async with Session() as db:
        task_id = await db.scalar(
            select(Approval.task_id).where(Approval.id == approval_id, Approval.user_id == user.id)
        )
        if not task_id:
            raise HTTPException(404, "Approval not found")
        task = await _owned_session(db, user.id, task_id, lock=True)
        row = await db.scalar(
            select(Approval)
            .where(
                Approval.id == approval_id,
                Approval.user_id == user.id,
                Approval.task_id == task_id,
            )
            .with_for_update()
        )
        if task.status != "WAITING_FOR_APPROVAL" or not row or row.status != "PENDING":
            raise HTTPException(409, "Approval no longer pending")

        if row.expires_at <= utcnow():
            row.status = "EXPIRED"
            transition(task, "RUNNING")
            await emit(
                db, task, "approval.resolved", {"approval_id": row.id, "decision": "EXPIRED"}
            )
            db.add(Audit(user_id=user.id, operation="copilot.approval.expired", resource_id=row.id))
            await db.commit()
            raise HTTPException(409, "Approval expired")

        stored = row.action or {}
        if data.approved:
            if data.observation_url is not None and sanitize_url(
                data.observation_url
            ) != stored.get("origin_url"):
                row.status = "EXPIRED"
                transition(task, "RUNNING")
                await emit(
                    db, task, "approval.resolved", {"approval_id": row.id, "decision": "EXPIRED"}
                )
                await db.commit()
                raise HTTPException(409, "Page changed since approval was requested")
            if data.form_fields is not None and dict(
                sorted(data.form_fields.items())
            ) != stored.get("form_fields"):
                row.status = "EXPIRED"
                transition(task, "RUNNING")
                await emit(
                    db, task, "approval.resolved", {"approval_id": row.id, "decision": "EXPIRED"}
                )
                await db.commit()
                raise HTTPException(409, "Form fields changed since approval was requested")

        row.status = "APPROVED" if data.approved else "DENIED"
        transition(task, "RUNNING")
        await emit(db, task, "approval.resolved", {"approval_id": row.id, "decision": row.status})
        db.add(
            Audit(
                user_id=user.id,
                operation=f"copilot.approval.{row.status.lower()}",
                resource_id=row.id,
            )
        )
        await db.commit()
        return ApprovalView.model_validate(row)


@router.post("/sessions/{session_id}/stop")
async def stop_session(session_id: str, user: Owner) -> CopilotSessionView:
    async with Session() as db:
        task = await _owned_session(db, user.id, session_id, lock=True)
        if task.status in TERMINAL:
            raise HTTPException(409, "Copilot session is already finished")
        await db.execute(
            update(Approval)
            .where(Approval.task_id == task.id, Approval.status == "PENDING")
            .values(status="EXPIRED")
        )
        if task.status != "CANCEL_REQUESTED":
            transition(task, "CANCEL_REQUESTED")
        transition(task, "CANCELLED")
        await emit(db, task, "task.cancelled", {"status": task.status, "executor": "extension"})
        db.add(Audit(user_id=user.id, operation="copilot.session.stopped", resource_id=task.id))
        await db.commit()
        return _session_view(task)


@router.post("/sessions/{session_id}/pause")
async def pause_session(session_id: str, user: Owner) -> CopilotSessionView:
    async with Session() as db:
        task = await _owned_session(db, user.id, session_id, lock=True)
        transition(task, "PAUSE_REQUESTED")
        transition(task, "PAUSED")
        await emit(db, task, "task.updated", {"status": task.status, "executor": "extension"})
        db.add(Audit(user_id=user.id, operation="copilot.session.paused", resource_id=task.id))
        await db.commit()
        return _session_view(task)


@router.post("/sessions/{session_id}/resume")
async def resume_session(session_id: str, user: Owner) -> CopilotSessionView:
    async with Session() as db:
        task = await _owned_session(db, user.id, session_id, lock=True)
        if task.status != "PAUSED":
            raise HTTPException(409, "Only paused sessions can be resumed")
        transition(task, "RUNNING")
        await emit(db, task, "task.resumed", {"status": task.status, "executor": "extension"})
        db.add(Audit(user_id=user.id, operation="copilot.session.resumed", resource_id=task.id))
        await db.commit()
        return _session_view(task)
