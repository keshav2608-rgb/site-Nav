"""Private source and memory management."""

import asyncio
import re
from datetime import datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request, UploadFile
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import DB, Owner
from app.core.db import new_id, utcnow
from app.models import Audit
from app.rag.context import Hit, Search, clean, search
from app.rag.embeddings import SECRET
from app.rag.ingestion import process_document as process_document
from app.rag.models import Document, Memory
from app.rag.storage import MAX_BYTES, object_io

router = APIRouter(tags=["knowledge"])
Limit = Annotated[int, Query(ge=1, le=200)]
Offset = Annotated[int, Query(ge=0, le=2**31 - 1)]
Kind = Literal["preference", "episodic", "workflow"]


class Doc(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    filename: str
    status: str
    created_at: datetime
    error: str | None


class Edit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Kind | None = None
    content: str | None = Field(None, min_length=1, max_length=2000)

    @field_validator("content")
    @classmethod
    def validate_content(cls, value):
        return clean(value) if value is not None else value


class New(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Kind = "preference"
    content: str = Field(min_length=1, max_length=2000)

    @field_validator("content")
    @classmethod
    def validate_content(cls, value):
        return clean(value)


class Saved(New):
    model_config = ConfigDict(from_attributes=True)
    id: str
    created_at: datetime


async def owned(db: AsyncSession, user_id: str, document_id: str, lock: bool = False) -> Document:
    query = select(Document).where(Document.user_id == user_id, Document.id == document_id)
    doc = await db.scalar(query.with_for_update() if lock else query)
    if not doc:
        raise HTTPException(404, "Document not found")
    return doc


async def schedule(db: AsyncSession, request: Request, doc: Document) -> Doc:
    doc.status = "UPLOADED"
    doc.error = None
    db.add(Audit(user_id=doc.user_id, operation="document.ingest", resource_id=doc.id))
    await db.commit()
    try:
        await request.app.state.queue.enqueue_job("process_document", doc.id)
    except Exception:
        await db.refresh(doc, with_for_update=True)
        if doc.status == "UPLOADED":
            doc.status = "FAILED"
            doc.error = "Queue unavailable. Reprocess this file."
            await db.commit()
    return Doc.model_validate(doc)


@router.post("/documents", status_code=202)
async def upload(file: UploadFile, user: Owner, db: DB, request: Request) -> Doc:
    filename = (file.filename or "").strip()
    if not re.fullmatch(r"[\w ()+.,-]{1,160}\.(txt|pdf|docx)", filename, re.I) or SECRET.search(
        filename
    ):
        raise HTTPException(415, "Choose a TXT, PDF or DOCX file with a simple filename")
    data = await file.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise HTTPException(413, "Maximum file size is 8 MiB")
    ext = filename.rsplit(".", 1)[1].lower()
    if (
        not data
        or (ext == "pdf" and not data.startswith(b"%PDF-"))
        or (ext == "docx" and not data.startswith(b"PK\x03\x04"))
    ):
        raise HTTPException(415, "The file does not match its extension")
    if ext == "txt":
        try:
            clean(data.decode("utf-8-sig"))
        except ValueError:
            raise HTTPException(415, "Use UTF-8 text without credentials") from None
    doc = Document(id=new_id(), filename=filename, user_id=user.id)
    try:
        await asyncio.to_thread(object_io, doc.id, "write", data)
    except Exception:
        raise HTTPException(503, "Private storage unavailable") from None
    db.add(doc)
    return await schedule(db, request, doc)


@router.get("/documents")
async def documents(user: Owner, db: DB, offset: Offset = 0, limit: Limit = 50) -> list[Doc]:
    rows = await db.scalars(
        select(Document)
        .where(Document.user_id == user.id)
        .order_by(Document.created_at.desc())
        .offset(offset)
        .limit(limit)
    )
    return [Doc.model_validate(row) for row in rows]


@router.post("/documents/search")
async def lookup(data: Search, user: Owner, db: DB) -> list[Hit]:
    try:
        return await search(db, user.id, data)
    except Exception:
        raise HTTPException(503, "Retrieval unavailable") from None


@router.get("/documents/{document_id}")
async def document(document_id: str, user: Owner, db: DB) -> Doc:
    return Doc.model_validate(await owned(db, user.id, document_id))


@router.post("/documents/{document_id}/reprocess", status_code=202)
async def reprocess(document_id: str, request: Request, user: Owner, db: DB) -> Doc:
    doc = await owned(db, user.id, document_id, True)
    if doc.status in {"PROCESSING", "UPLOADED"}:
        # A stalled job may be explicitly retried after the 90s worker deadline.
        last = await db.scalar(
            select(Audit.created_at)
            .where(
                Audit.resource_id == doc.id,
                Audit.user_id == user.id,
                Audit.operation == "document.ingest",
            )
            .order_by(Audit.created_at.desc())
            .limit(1)
        )
        if last and last > utcnow() - timedelta(minutes=5):
            raise HTTPException(409, "Already processing")
    return await schedule(db, request, doc)


@router.delete("/documents/{document_id}", status_code=204)
async def remove(document_id: str, user: Owner, db: DB) -> None:
    doc = await owned(db, user.id, document_id, True)
    try:
        await asyncio.to_thread(object_io, doc.id, "delete")
    except Exception:
        raise HTTPException(503, "Private storage unavailable") from None
    db.add(Audit(user_id=user.id, operation="document.delete", resource_id=doc.id))
    await db.delete(doc)
    await db.commit()


@router.get("/memories")
async def memories(
    user: Owner,
    db: DB,
    q: Annotated[str, Query(max_length=500)] = "",
    offset: Offset = 0,
    limit: Limit = 50,
) -> list[Saved]:
    sql = select(Memory).where(Memory.user_id == user.id)
    if q:
        sql = sql.where(Memory.content.icontains(q, autoescape=True))
    rows = await db.scalars(sql.order_by(Memory.created_at.desc()).offset(offset).limit(limit))
    return [Saved.model_validate(m) for m in rows]


@router.post("/memories", status_code=201)
async def create(data: New, user: Owner, db: DB) -> Saved:
    row = Memory(id=new_id(), user_id=user.id, **data.model_dump())
    db.add_all([row, Audit(user_id=user.id, operation="memory.create", resource_id=row.id)])
    await db.commit()
    return Saved.model_validate(row)


async def find_memory(db: AsyncSession, user_id: str, key: str) -> Memory:
    row = await db.scalar(
        select(Memory).where(Memory.user_id == user_id, Memory.id == key).with_for_update()
    )
    if not row:
        raise HTTPException(404, "Memory not found")
    return row


@router.patch("/memories/{memory_id}")
async def edit(memory_id: str, data: Edit, user: Owner, db: DB) -> Saved:
    row = await find_memory(db, user.id, memory_id)
    if not (data.kind or data.content):
        raise HTTPException(422, "Supply content or category")
    row.kind = data.kind or row.kind
    row.content = data.content or row.content
    db.add(Audit(user_id=user.id, operation="memory.edit", resource_id=row.id))
    await db.commit()
    return Saved.model_validate(row)


@router.delete("/memories/{memory_id}", status_code=204)
async def forget(memory_id: str, user: Owner, db: DB) -> None:
    row = await find_memory(db, user.id, memory_id)
    db.add(Audit(user_id=user.id, operation="memory.delete", resource_id=row.id))
    await db.delete(row)
    await db.commit()
