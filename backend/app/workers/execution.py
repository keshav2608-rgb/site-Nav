"""Execute one bounded plan. Browser actions are never invoked by the model directly."""

import asyncio
import json
import os
from contextlib import suppress
from time import monotonic

from opentelemetry import trace

from app.browser.engine import Browser
from app.browser.tools import BrowserError
from app.core.db import Session, utcnow
from app.models import Settings, Task
from app.observability.telemetry import logger
from app.security.policy import proposed
from app.services.events import emit
from app.workers.frames import streaming
from app.workers.lease import Denied, Lease, Stopped


class Failure(Exception):
    pass


async def dispatch(lease, browser, action, observation, fields, index):
    current = observation.get("url", "")
    proposal = proposed(action, current, fields)
    expiry = None
    if proposal:
        expiry = await lease.authorize(proposal, action.get("url") or current)
    name = action["name"]
    while True:
        await lease.ready()
        async with lease.locked() as (db, t):
            if t.status != "RUNNING":
                continue
            if expiry and expiry <= utcnow():
                raise Denied
            await emit(db, t, "step.started", {"index": index})
            await emit(db, t, "tool.started", {"message": name, "index": index})
            break
    start = monotonic()
    error = None
    try:
        observation = await browser.run(action)
        if name == "type_text":
            fields[action["target"]] = action["value"]
    except BrowserError as exc:
        error = exc.code
    duration = round((monotonic() - start) * 1000)
    meta = {k: observation.get(k) for k in ("title", "url", "tabs") if k in observation}
    async with lease.locked() as (db, t):
        t.browser = {**meta, "session_id": browser.session_id}
        t.checkpoint = {"index": index, "action": name, "error": error, "title": meta.get("title")}
        suffix = "failed" if error else "completed"
        await emit(db, t, "tool." + suffix, {"message": error or name, "duration_ms": duration})
        await emit(db, t, "step." + suffix, {"index": index})
        if meta.get("url") != current:
            await emit(db, t, "browser.navigated", {"message": meta.get("title")})
    if error and (proposal or "crash" in error):
        raise Failure("Stopped after uncertain action or browser failure")
    return observation, error


async def run(lease, task, settings):
    from app.agents.runtime import Agent, verify
    from app.rag.context import build

    use_context = settings.use_memory and (
        settings.model == "offline"
        or (settings.share_context and os.getenv("MODEL_ALLOW_CONTEXT") == "true")
    )
    context = await build(task.user_id, task.instruction, use_context)
    agent = Agent(task.instruction, context, settings.model)
    history = []
    fields = {}
    observation = {}
    frame = None
    failures = 0
    async with (
        Browser(settings.allowed_domains) as browser,
        streaming(lease, browser, settings.stream) as frames,
    ):
        async with lease.locked() as (db, t):
            if t.status != "PLANNING":
                raise Stopped
            from app.services.lifecycle import transition

            transition(t, "RUNNING")
            await emit(db, t, "task.updated", {"status": t.status})
        for i in range(settings.max_steps + 1):
            await lease.ready()
            if settings.model == "configured":
                # Never expand an active task's permissions. Stop on revocation because
                # earlier observations and actions may also contain personal references.
                async with Session() as db:
                    current = await db.get(Settings, task.user_id)
                if (
                    not current
                    or current.model != settings.model
                    or (use_context and not (current.use_memory and current.share_context))
                    or (settings.share_frames and not current.share_frames)
                ):
                    raise Failure("Model permissions changed. Start a new task.")
                if not (settings.share_frames and current.stream):
                    frame = None
            decision = await agent.decide(observation, history, frame)
            async with lease.locked() as (db, t):
                t.plan = decision["plan"]
                t.usage = {
                    **decision["usage"],
                    "steps": i,
                    "retries": failures,
                    "provider": settings.model,
                }
                await emit(
                    db,
                    t,
                    "plan.updated" if i else "plan.created",
                    {"message": f"Plan revision {i + 1}"},
                )
                await emit(db, t, "usage.updated", t.usage)
            if decision.get("result"):
                result = decision["result"]
                if not verify(result, history):
                    raise Failure("Insufficient evidence for completion")
                return result
            if i >= settings.max_steps:
                raise Failure("Step budget exhausted")
            action = decision["action"]
            observation, error = await dispatch(lease, browser, action, observation, fields, i)
            history.append({"action": action, "observation": observation, "error": error})
            if error:
                failures += 1
                if failures > int(os.getenv("MAX_FAILURES", "3")):
                    raise Failure("Recovery budget exhausted")
                await asyncio.sleep(0.25 * 2**failures)
            if settings.stream:
                frame = await frames.capture()
            await asyncio.sleep(min(3, max(0.1, float(os.getenv("STEP_SECONDS", "0.65")))))


async def supervise(lease, task, settings):
    work = asyncio.create_task(run(lease, task, settings))
    watchdog = asyncio.create_task(lease.watch())
    try:
        done, _ = await asyncio.wait([work, watchdog], return_when=asyncio.FIRST_COMPLETED)
        if watchdog in done:
            watchdog.result()
        result = work.result()
        while not await lease.finish("COMPLETED", result=result):
            await lease.ready()
    finally:
        for child in (work, watchdog):
            child.cancel()
        await asyncio.gather(work, watchdog, return_exceptions=True)


async def execute_task(ctx, task_id: str):
    from app.agents.providers import AgentError

    lease = Lease(task_id)
    start = monotonic()
    with suppress(Stopped):
        task, settings = await lease.claim()
        try:
            async with asyncio.timeout(settings.max_seconds):
                with ctx.get("tracer", trace.get_tracer(__name__)).start_as_current_span(
                    "task.run", record_exception=False, set_status_on_exception=False
                ) as span:
                    span.set_attribute("task.id", task_id)
                    await supervise(lease, task, settings)
        except TimeoutError:
            await lease.finish("TIMED_OUT", "Time budget exhausted")
        except Stopped:
            await lease.finish("FAILED", "Execution interrupted")
        except Denied:
            await lease.finish("FAILED", "Approval denied or expired. Action withheld.")
        except (Failure, AgentError) as exc:
            await lease.finish("FAILED", str(exc))
        except Exception as exc:
            logger.error(json.dumps({"task_id": task_id, "failure": type(exc).__name__}))
            await lease.finish(
                "FAILED", "Execution stopped safely. Check provider and browser configuration."
            )
        finally:
            async with Session() as db:
                saved = await db.get(Task, task_id)
                if saved:
                    logger.info(
                        json.dumps(
                            {
                                "event": "task.end",
                                "task_id": task_id,
                                "duration_ms": round((monotonic() - start) * 1000),
                                "status": saved.status,
                                "tool_error": saved.checkpoint.get("error"),
                                **saved.usage,
                            }
                        )
                    )
