"""Latest-frame transport. One capture at a time, no image backlog."""

import asyncio
import os
from contextlib import asynccontextmanager, suppress

from app.models import Settings
from app.services.events import emit


class Frames:
    def __init__(self, lease, browser):
        self.lease = lease
        self.browser = browser
        self.lock = asyncio.Lock()
        self.interval = max(0.5, min(15, float(os.getenv("SCREENSHOT_INTERVAL", "1.5"))))

    async def capture(self):
        async with self.lock:
            await self.lease.ready()
            frame = await self.browser.screenshot()
            async with self.lease.locked() as (db, t):
                if t.status != "RUNNING" or not (await db.get(Settings, t.user_id)).stream:
                    return None
                t.screenshot = frame
                await emit(db, t, "browser.screenshot", {"available": bool(frame)})
                return frame

    async def periodic(self):
        from app.workers.lease import Stopped

        while True:
            await asyncio.sleep(self.interval)
            if not self.lock.locked():
                with suppress(Stopped):
                    await self.capture()


@asynccontextmanager
async def streaming(lease, browser, enabled):
    frames = Frames(lease, browser)
    job = asyncio.create_task(frames.periodic()) if enabled else None
    try:
        yield frames
    finally:
        if job:
            job.cancel()
            await asyncio.gather(job, return_exceptions=True)
