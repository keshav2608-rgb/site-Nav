from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from redis.exceptions import RedisError

from app.core.auth import COOKIE, bearer_token, digest
from app.core.config import EXTENSION_ORIGIN, config
from app.services.lifecycle import InvalidTransition

COOKIE_ONLY_AUTH_PATHS = frozenset(
    {
        "/api/v1/auth/login",
        "/api/v1/auth/register",
        "/api/v1/auth/refresh",
        "/api/v1/auth/logout",
        "/api/v1/auth/forgot",
        "/api/v1/auth/reset",
    }
)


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
        sec_fetch_site = request.headers.get("sec-fetch-site")
        path = request.url.path.rstrip("/")
        has_cookie = COOKIE in request.cookies
        has_bearer = bool(bearer_token(request))
        is_ext_origin = bool(
            origin
            and (
                origin in config.allowed_extension_origins
                or (not config.cookie_secure and EXTENSION_ORIGIN.fullmatch(origin))
            )
        )
        ext_allowed = (
            is_ext_origin
            and not has_cookie
            and (
                path == "/api/v1/auth/extension/login"
                or (has_bearer and path not in COOKIE_ONLY_AUTH_PATHS)
            )
        )
        is_mutation = request.method not in {"GET", "HEAD", "OPTIONS"}
        same_site_cookie_mutation = (
            is_mutation
            and not has_bearer
            and sec_fetch_site == "same-site"
            and origin != config.origin
        )
        if (
            (origin and origin != config.origin and not ext_allowed)
            or (sec_fetch_site == "cross-site" and not ext_allowed)
            or same_site_cookie_mutation
        ):
            return JSONResponse({"detail": "Forbidden origin"}, 403)
        if is_mutation:
            if (
                path.startswith("/api/v1/auth/")
                or path in {"/api/v1/tasks", "/api/v1/documents"}
                or path.startswith("/api/v1/approvals/")
                or path.startswith("/api/v1/copilot/")
                or path.endswith("/repeat")
            ):
                group = (
                    "auth"
                    if "/auth/" in path
                    else (
                        "copilot"
                        if "/copilot/" in path
                        else ("approvals" if "/approvals/" in path else "tasks")
                    )
                )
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
