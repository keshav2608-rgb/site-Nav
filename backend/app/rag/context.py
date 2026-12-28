"""Scoped hybrid lookup and untrusted agent references."""

import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import ColumnElement, func, literal_column, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import Session
from app.models import Settings, Task
from app.rag.embeddings import SECRET, Embeddings
from app.rag.models import Chunk, Document, Memory


def clean(s: str) -> str:
    if not s.strip() or "\x00" in s or SECRET.search(s):
        raise ValueError("Avoid credentials in knowledge")
    return s.strip()


class Search(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(min_length=1, max_length=500)
    k: int = Field(5, ge=1, le=25)
    document_id: str | None = Field(None, max_length=36)
    mode: Literal["hybrid", "vector", "keyword"] = "hybrid"
    rerank: bool = False

    @field_validator("query")
    @classmethod
    def safe(cls, value):
        return clean(value)


class Hit(BaseModel):
    document_id: str
    filename: str
    text: str
    score: float
    chunk_index: int
    page: int | None
    model: str


async def search(db: AsyncSession, user_id: str, s: Search) -> list[Hit]:
    external = await db.scalar(
        select(Settings.external_embeddings).where(Settings.user_id == user_id)
    )
    provider = Embeddings(external=external is True)
    where = [Document.user_id == user_id, Document.status == "READY"]
    if s.document_id:
        where.append(Document.id == s.document_id)
    english: ColumnElement = literal_column("'english'::regconfig")
    tokens = re.findall(r"\w+", s.query)[:32]
    words = func.to_tsquery(english, " | ".join(tokens))
    lexical = func.ts_rank_cd(func.to_tsvector(english, Chunk.text), words, 32)
    score: ColumnElement
    if s.mode == "keyword":
        score = lexical
    else:
        where.append(Chunk.model == provider.version)
        [vector] = await provider.embed([s.query])
        cosine = func.greatest(0, 1 - Chunk.embedding.cosine_distance(vector))
        score = cosine if s.mode == "vector" else (cosine * 0.65 + lexical * 0.35)
    sql = (
        select(Chunk, Document.filename, score.label("score"))
        .join(Document)
        .where(*where, score > 0)
        .order_by(score.desc(), Chunk.id)
        .limit(s.k * 3 if s.rerank else s.k)
    )
    hits = []
    for chunk, name, rank in await db.execute(sql):
        if s.rerank and s.query.casefold() in chunk.text.casefold():
            rank = min(1, rank + 0.2)
        hits.append(
            Hit(
                document_id=chunk.document_id,
                filename=name,
                text=chunk.text,
                score=round(float(rank), 6),
                chunk_index=chunk.chunk_index,
                page=chunk.page,
                model=chunk.model,
            )
        )
    return sorted(hits, key=lambda hit: -hit.score)[: s.k]


async def build(user_id: str, instruction: str, use_memory: bool) -> dict:
    context: dict = {"documents": [], "memories": [], "history": []}
    if not use_memory or SECRET.search(instruction):
        return context
    async with Session() as db:
        prefs = await db.scalars(
            select(Memory)
            .where(Memory.user_id == user_id)
            .order_by(Memory.created_at.desc())
            .limit(12)
        )
        context["memories"] = [
            {"kind": m.kind, "content": m.content[:240], "created_at": m.created_at.isoformat()}
            for m in prefs
        ]
        past = await db.scalars(
            select(Task)
            .where(Task.user_id == user_id, Task.status.in_(["COMPLETED", "FAILED"]))
            .order_by(Task.created_at.desc())
            .limit(10)
        )
        for t in past:
            summary = (t.result or {}).get("summary") or t.error or ""
            if not SECRET.search(t.instruction + summary):
                context["history"].append(
                    {
                        "instruction": t.instruction[:300],
                        "summary": summary[:300],
                        "status": t.status,
                    }
                )
            if len(context["history"]) >= 3:
                break
        if await db.scalar(
            select(Document.id)
            .where(Document.user_id == user_id, Document.status == "READY")
            .limit(1)
        ):
            lookup = instruction[:400]
            if re.search(r"(?i)profile|internship|resume|application", lookup):
                lookup += " resume skills experience software full name"
            hits = await search(db, user_id, Search(query=lookup, k=4, document_id=None))
            context["documents"] = [h.model_dump() for h in hits]
    return context
