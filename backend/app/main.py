from asyncio import timeout
from contextlib import asynccontextmanager
from typing import Literal

from arq import create_pool
from arq.connections import RedisSettings
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from sqlalchemy import text

from app.api.v1 import approvals, auth, copilot, stream, tasks
from app.core.config import config
from app.core.db import engine
from app.core.guards import install_guards
from app.observability.telemetry import install
from app.rag.router import router as knowledge


@asynccontextmanager
async def lifespan(app: FastAPI):
    pool = await create_pool(RedisSettings.from_dsn(str(config.redis_url)))
    app.state.queue = pool
    try:
        yield
    finally:
        await pool.aclose()
        await engine.dispose()


app = FastAPI(title="SiteNav API", version="1.0", lifespan=lifespan, max_body_size=12 * 1024 * 1024)
install_guards(app)
install(app)
cors_kwargs: dict = {
    "allow_origins": [config.origin, *sorted(config.allowed_extension_origins)],
    "allow_credentials": True,
    "allow_methods": ["GET", "POST", "PATCH", "DELETE"],
    "allow_headers": ["Content-Type", "Authorization"],
}
if not config.cookie_secure:
    cors_kwargs["allow_origin_regex"] = r"^chrome-extension://[a-p]{32}$"
app.add_middleware(CORSMiddleware, **cors_kwargs)
for router in (auth.router, tasks.router, approvals.router, copilot.router, knowledge):
    app.include_router(router, prefix="/api/v1")
app.include_router(stream.router)


class Probe(BaseModel):
    status: Literal["ok", "ready"]


@app.get("/api/v1/health", tags=["system"])
async def health() -> Probe:
    return Probe(status="ok")


@app.get("/api/v1/ready", tags=["system"])
async def ready(request: Request) -> Probe:
    try:
        async with timeout(3):
            async with engine.connect() as connection:
                await connection.execute(text("SELECT embedding FROM chunks LIMIT 0"))
            await request.app.state.queue.ping()
    except Exception:
        raise HTTPException(503, "Dependencies unavailable") from None
    return Probe(status="ready")
