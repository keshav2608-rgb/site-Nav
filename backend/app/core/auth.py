import hashlib
import secrets
from datetime import timedelta
from typing import Annotated

from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import config
from app.core.db import get_db, utcnow
from app.models import Login, User

COOKIE = "__Host-sitenav" if config.cookie_secure else "sitenav"
DB = Annotated[AsyncSession, Depends(get_db)]
TTL = timedelta(hours=12)


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def issue(session: AsyncSession, response: Response, user: User) -> None:
    token = secrets.token_urlsafe(32)
    session.add(Login(user_id=user.id, digest=digest(token), expires_at=utcnow() + TTL))
    response.set_cookie(
        COOKIE,
        token,
        max_age=int(TTL.total_seconds()),
        httponly=True,
        secure=config.cookie_secure,
        samesite="strict",
    )


async def identify(session: AsyncSession, token: str | None) -> User | None:
    if not token:
        return None
    return await session.scalar(
        select(User).join(Login).where(Login.digest == digest(token), Login.expires_at > utcnow())
    )


async def current_user(request: Request, db: DB) -> User:
    user = await identify(db, request.cookies.get(COOKIE))
    if user is None:
        raise HTTPException(401, "Authentication required")
    return user


Owner = Annotated[User, Depends(current_user)]
