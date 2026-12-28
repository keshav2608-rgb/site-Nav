import asyncio
import time

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from sqlalchemy import select

from app.api.v1.tasks import Offset, event_page
from app.core.auth import COOKIE, identify
from app.core.config import config
from app.core.db import Session
from app.models import Task

router = APIRouter()


@router.websocket("/ws/tasks/{task_id}")
async def stream(ws: WebSocket, task_id: str, after: Offset = 0):
    if ws.headers.get("origin", config.origin) != config.origin:
        await ws.close(code=1008)
        return
    connected = False
    heartbeat = time.monotonic() + 15
    try:
        while True:
            async with Session() as db:
                user = await identify(db, ws.cookies.get(COOKIE))
                if not user or not await db.scalar(
                    select(Task.id).where(Task.id == task_id, Task.user_id == user.id)
                ):
                    await ws.close(code=1008)
                    return
                batch = await event_page(db, task_id, after, 50)
            if not connected:
                await ws.accept()
                connected = True
            async with asyncio.timeout(10):
                for item in batch:
                    await ws.send_json(item.model_dump(mode="json"))
                    after = item.sequence
                if time.monotonic() >= heartbeat:
                    await ws.send_json({"type": "ping"})
                    heartbeat = time.monotonic() + 15
            if len(batch) < 50:
                await asyncio.sleep(0.4)
    except (OSError, WebSocketDisconnect):
        return
