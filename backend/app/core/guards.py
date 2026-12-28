from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from redis.exceptions import RedisError

from app.core.auth import digest
from app.core.config import config
from app.services.lifecycle import InvalidTransition


def install_guards(app: FastAPI):
    @app.exception_handler(RequestValidationError)
    async def invalid(request: Request, exc: RequestValidationError):
        # Never echo bodies, secrets or user-supplied validation messages in errors.
        return JSONResponse({"detail": "Invalid request data"}, 422)

    @app.exception_handler(InvalidTransition)
    async def conflict(request: Request, exc: InvalidTransition):
        return JSONResponse({"detail": str(exc)}, 409)

    @app.middleware("http")
    async def guard(request: Request, call_next):
        origin = request.headers.get("origin")
        if (origin and origin != config.origin) or request.headers.get(
            "sec-fetch-site"
        ) == "cross-site":
            return JSONResponse({"detail": "Forbidden origin"}, 403)
        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            path = request.url.path.rstrip("/")
            if (
                path.startswith("/api/v1/auth/")
                or path in {"/api/v1/tasks", "/api/v1/documents"}
                or path.endswith("/repeat")
            ):
                group = "auth" if "/auth/" in path else "tasks"
                client = request.client.host if request.client else "unknown"
                key = f"sitenav:rate:{group}:{digest(client)}"
                try:
                    pipe = request.app.state.queue.pipeline(transaction=True)
                    count, _ = await pipe.incr(key).expire(key, 60, nx=True).execute()
                except (OSError, RedisError):
                    return JSONResponse({"detail": "Rate limiter unavailable"}, 503)
                if count > 60:
                    return JSONResponse(
                        {"detail": "Too many requests"}, 429, headers={"Retry-After": "60"}
                    )
        return await call_next(request)
