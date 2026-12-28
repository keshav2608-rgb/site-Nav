import hashlib
import secrets
from datetime import datetime, timedelta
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


def bearer_token(request: Request) -> str | None:
    header = request.headers.get("authorization")
    if not header:
        return None
    scheme, sep, token = header.partition(" ")
    if not sep or scheme.lower() != "bearer":
        return None
    cleaned = token.strip()
    if not cleaned or any(ch.isspace() for ch in cleaned):
        return None
    return cleaned


def issue_token(session: AsyncSession, user: User) -> tuple[str, datetime]:
    token = secrets.token_urlsafe(32)
    expires_at = utcnow() + TTL
    session.add(Login(user_id=user.id, digest=digest(token), expires_at=expires_at))
    return token, expires_at


def issue(session: AsyncSession, response: Response, user: User) -> None:
    token, _ = issue_token(session, user)
    response.set_cookie(
        COOKIE,
        token,
        max_age=int(TTL.total_seconds()),
        path="/",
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
    token = request.cookies.get(COOKIE) or bearer_token(request)
    user = await identify(db, token)
    if user is None:
        raise HTTPException(401, "Authentication required")
    return user


Owner = Annotated[User, Depends(current_user)]
