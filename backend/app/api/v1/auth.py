import asyncio
import secrets
from datetime import datetime, timedelta

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from email_validator import validate_email
from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from app.core.auth import COOKIE, DB, Owner, bearer_token, digest, issue, issue_token
from app.core.config import config
from app.core.db import utcnow
from app.models import Audit, Login, PasswordReset, Settings, User
from app.services.mail import send_reset

router = APIRouter(prefix="/auth", tags=["auth"])
hasher = PasswordHasher()
dummy = hasher.hash(secrets.token_urlsafe(24))


class Address(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(max_length=320)

    @field_validator("email")
    @classmethod
    def canonical(cls, value: str) -> str:
        return validate_email(
            value.strip(), check_deliverability=False, test_environment=True
        ).normalized.lower()


class Credentials(Address):
    password: str = Field(min_length=10, max_length=128)


class PublicUser(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    email: str


class ExtensionTokenView(BaseModel):
    token: str
    expires_at: datetime
    user: PublicUser


class SessionInfo(BaseModel):
    id: str
    created_at: datetime
    expires_at: datetime
    current: bool


class Reset(BaseModel):
    token: str = Field(min_length=40, max_length=64)
    password: str = Field(min_length=10, max_length=128)


@router.get("/options")
async def options() -> dict[str, bool]:
    return {"password_recovery": bool(config.smtp_host and config.smtp_from)}


@router.post("/register", status_code=201)
async def register(data: Credentials, response: Response, db: DB) -> PublicUser:
    user = User(email=data.email, password_hash=await asyncio.to_thread(hasher.hash, data.password))
    db.add(user)
    try:
        await db.flush()
    except IntegrityError:
        raise HTTPException(409, "Registration unavailable for this email") from None
    db.add(Settings(user_id=user.id))
    db.add(Audit(user_id=user.id, operation="register"))
    issue(db, response, user)
    await db.commit()
    return PublicUser.model_validate(user)


@router.post("/login")
async def login(data: Credentials, response: Response, db: DB) -> PublicUser:
    user = await db.scalar(select(User).where(User.email == data.email).with_for_update())
    try:
        await asyncio.to_thread(hasher.verify, user.password_hash if user else dummy, data.password)
    except VerifyMismatchError:
        raise HTTPException(401, "Invalid credentials") from None
    if user is None:
        raise HTTPException(401, "Invalid credentials")
    issue(db, response, user)
    db.add(Audit(user_id=user.id, operation="login"))
    await db.commit()
    return PublicUser.model_validate(user)


@router.post("/extension/login")
async def extension_login(data: Credentials, response: Response, db: DB) -> ExtensionTokenView:
    user = await db.scalar(select(User).where(User.email == data.email).with_for_update())
    try:
        await asyncio.to_thread(hasher.verify, user.password_hash if user else dummy, data.password)
    except VerifyMismatchError:
        raise HTTPException(401, "Invalid credentials") from None
    if user is None:
        raise HTTPException(401, "Invalid credentials")
    token, expires_at = issue_token(db, user)
    db.add(Audit(user_id=user.id, operation="extension.login"))
    await db.commit()
    response.headers["Cache-Control"] = "no-store"
    return ExtensionTokenView(
        token=token, expires_at=expires_at, user=PublicUser.model_validate(user)
    )


@router.post("/extension/logout", status_code=204)
async def extension_logout(request: Request, user: Owner, db: DB) -> None:
    token = bearer_token(request)
    if not token:
        raise HTTPException(401, "Bearer token required")
    await db.execute(delete(Login).where(Login.user_id == user.id, Login.digest == digest(token)))
    db.add(Audit(user_id=user.id, operation="extension.logout"))
    await db.commit()


@router.get("/me")
async def me(user: Owner) -> PublicUser:
    return PublicUser.model_validate(user)


@router.post("/logout", status_code=204)
async def logout(request: Request, response: Response, user: Owner, db: DB) -> None:
    await db.execute(
        delete(Login).where(
            Login.user_id == user.id, Login.digest == digest(request.cookies[COOKIE])
        )
    )
    db.add(Audit(user_id=user.id, operation="logout"))
    await db.commit()
    response.delete_cookie(
        COOKIE, path="/", secure=config.cookie_secure, samesite="strict", httponly=True
    )


@router.post("/refresh")
async def refresh(request: Request, response: Response, user: Owner, db: DB) -> PublicUser:
    await db.refresh(user, with_for_update=True)
    removed = await db.scalar(
        delete(Login)
        .where(
            Login.user_id == user.id,
            Login.digest == digest(request.cookies[COOKIE]),
            Login.expires_at > utcnow(),
        )
        .returning(Login.id)
    )
    if not removed:
        raise HTTPException(401, "Session expired")
    issue(db, response, user)
    await db.commit()
    return PublicUser.model_validate(user)


@router.get("/sessions")
async def sessions(request: Request, user: Owner, db: DB) -> list[SessionInfo]:
    rows = await db.scalars(
        select(Login)
        .where(Login.user_id == user.id, Login.expires_at > utcnow())
        .order_by(Login.created_at.desc())
    )
    return [
        SessionInfo(
            id=row.id,
            created_at=row.created_at,
            expires_at=row.expires_at,
            current=row.digest == digest(request.cookies[COOKIE]),
        )
        for row in rows
    ]


@router.delete("/sessions/{session_id}", status_code=204)
async def revoke(session_id: str, user: Owner, db: DB) -> None:
    removed = await db.scalar(
        delete(Login).where(Login.user_id == user.id, Login.id == session_id).returning(Login.id)
    )
    if not removed:
        raise HTTPException(404, "Session not found")
    db.add(Audit(user_id=user.id, operation="revoke", resource_id=session_id))
    await db.commit()


@router.post("/forgot", status_code=204)
async def forgot(data: Address, user_tasks: BackgroundTasks, db: DB) -> None:
    if not (config.smtp_host and config.smtp_from):
        raise HTTPException(503, "Email recovery unavailable")
    user = await db.scalar(select(User).where(User.email == data.email).with_for_update())
    if user:
        token = secrets.token_urlsafe(32)
        await db.execute(delete(PasswordReset).where(PasswordReset.user_id == user.id))
        db.add(
            PasswordReset(
                user_id=user.id, digest=digest(token), expires_at=utcnow() + timedelta(minutes=20)
            )
        )
        await db.commit()
        user_tasks.add_task(send_reset, user.email, token)


@router.post("/reset", status_code=204)
async def reset(data: Reset, db: DB) -> None:
    user = await db.scalar(
        select(User)
        .join(PasswordReset)
        .where(PasswordReset.digest == digest(data.token), PasswordReset.expires_at > utcnow())
        .with_for_update(of=User)
    )
    if not user or not await db.scalar(
        delete(PasswordReset)
        .where(PasswordReset.user_id == user.id, PasswordReset.digest == digest(data.token))
        .returning(PasswordReset.id)
    ):
        raise HTTPException(400, "Expired or invalid recovery code")
    user.password_hash = await asyncio.to_thread(hasher.hash, data.password)
    await db.execute(delete(Login).where(Login.user_id == user.id))
    db.add(Audit(user_id=user.id, operation="password_reset"))
    await db.commit()
