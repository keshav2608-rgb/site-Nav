"""ORM model registry. Task writers lock the task before modifying state or appending events."""

from datetime import datetime

from sqlalchemy import JSON, DateTime, ForeignKey, Index, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, new_id, utcnow


class Created:
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Owned(Created):
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)


class User(Created, Base):
    __tablename__ = "users"
    email: Mapped[str] = mapped_column(String(320), unique=True)
    password_hash: Mapped[str]


class Login(Owned, Base):
    __tablename__ = "sessions"
    digest: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class Settings(Base):
    __tablename__ = "settings"
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    model: Mapped[str] = mapped_column(default="offline")
    max_steps: Mapped[int] = mapped_column(default=20)
    max_seconds: Mapped[int] = mapped_column(default=300)
    allowed_domains: Mapped[list[str]] = mapped_column(JSON, default=list)
    use_memory: Mapped[bool] = mapped_column(default=True)
    share_context: Mapped[bool] = mapped_column(default=False, server_default="false")
    share_frames: Mapped[bool] = mapped_column(default=False, server_default="false")
    external_embeddings: Mapped[bool] = mapped_column(default=False, server_default="false")
    stream: Mapped[bool] = mapped_column(default=True)


class Task(Owned, Base):
    __tablename__ = "tasks"
    __table_args__ = (
        Index("ix_tasks_owner_created", "user_id", "created_at"),
        Index("ix_tasks_status_lease", "status", "lease_until"),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )
    status: Mapped[str] = mapped_column(default="CREATED")
    instruction: Mapped[str]
    plan: Mapped[dict | None] = mapped_column(JSON)
    result: Mapped[dict | None] = mapped_column(JSON)
    error: Mapped[str | None]
    usage: Mapped[dict] = mapped_column(JSON, default=dict)
    browser: Mapped[dict] = mapped_column(JSON, default=dict)
    checkpoint: Mapped[dict] = mapped_column(JSON, default=dict)
    screenshot: Mapped[bytes | None] = mapped_column(deferred=True)
    lease_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    lease_id: Mapped[str | None]
    next_sequence: Mapped[int] = mapped_column(default=1)


class Approval(Owned, Base):
    __tablename__ = "approvals"
    task_id: Mapped[str] = mapped_column(ForeignKey("tasks.id", ondelete="CASCADE"), index=True)
    status: Mapped[str] = mapped_column(default="PENDING")
    action: Mapped[dict] = mapped_column(JSON)
    destination: Mapped[str]
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Event(Base):
    __tablename__ = "events"
    __table_args__ = (UniqueConstraint("task_id", "sequence"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    task_id: Mapped[str] = mapped_column(ForeignKey("tasks.id", ondelete="CASCADE"))
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    sequence: Mapped[int]
    type: Mapped[str]
    version: Mapped[int] = mapped_column(default=1)
    payload: Mapped[dict] = mapped_column(JSON)


class Audit(Owned, Base):
    __tablename__ = "audit"
    operation: Mapped[str]
    resource_id: Mapped[str | None]


class PasswordReset(Owned, Base):
    __tablename__ = "password_resets"
    digest: Mapped[str] = mapped_column(String(64), unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
