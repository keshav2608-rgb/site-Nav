"""Idempotent processing with a worker claim and atomic chunk replacement."""

import asyncio
import json
import os
import subprocess
import sys
import unicodedata
from pathlib import Path

from sqlalchemy import delete, select

from app.core.db import Session
from app.models import Settings
from app.rag.embeddings import SECRET, Embeddings
from app.rag.models import Chunk, Document
from app.rag.storage import object_io

EXTERNAL_BATCH_SIZE = 32


def split(kind: str, data: bytes) -> list[tuple[int | None, str]]:
    env = {
        key: os.environ[key] for key in ("SystemRoot", "TEMP", "TMP", "PATH") if key in os.environ
    }
    raw = subprocess.run(
        [sys.executable, "-I", str(Path(__file__).with_name("parser.py")), kind],
        input=data,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        env=env,
        timeout=15,
        check=True,
    )
    size = max(256, min(2000, int(os.getenv("CHUNK_SIZE", "1000"))))
    result = []
    for number, body in enumerate(json.loads(raw.stdout), 1):
        text = " ".join(unicodedata.normalize("NFKC", body).split())
        if SECRET.search(text) or "\x00" in text:
            raise ValueError()
        while text:
            n = len(text)
            if n > size:
                n = text.rfind(" ", size // 2, size)
                if n < 0:
                    n = size
            result.append((number if kind == "pdf" else None, text[:n]))
            text = text[n:].lstrip()
            if len(result) > 512:
                raise ValueError()
    if not result:
        raise ValueError()
    return result


async def _external_allowed(document_id: str) -> bool | None:
    async with Session() as db:
        return await db.scalar(
            select(Settings.external_embeddings)
            .join(Document, Document.user_id == Settings.user_id)
            .where(Document.id == document_id, Document.status == "PROCESSING")
        )


async def process_document(ctx: dict, document_id: str) -> None:
    async with Session.begin() as db:
        doc = await db.get(Document, document_id, with_for_update=True)
        if not doc or doc.status != "UPLOADED":
            return
        doc.status = "PROCESSING"
        kind = doc.filename.rsplit(".", 1)[1].lower()
    try:
        async with asyncio.timeout(90):
            data = await asyncio.to_thread(object_io, document_id, "read")
            pieces = await asyncio.to_thread(split, kind, data)
            external = await _external_allowed(document_id)
            if external is None:
                raise ValueError("Document or settings unavailable")
            provider = Embeddings(external=external)
            texts = [text for _, text in pieces]
            # Keep one provider for the entire document and recheck before each new request.
            batch_size = EXTERNAL_BATCH_SIZE if provider.endpoint else len(texts)
            vectors = []
            for start in range(0, len(texts), batch_size):
                if start and not await _external_allowed(document_id):
                    raise ValueError("External processing no longer allowed")
                vectors.extend(await provider.embed(texts[start : start + batch_size]))
        async with Session.begin() as db:
            doc = await db.get(Document, document_id, with_for_update=True)
            if not doc or doc.status != "PROCESSING":
                return
            if provider.endpoint and not await db.scalar(
                select(Settings.external_embeddings)
                .where(Settings.user_id == doc.user_id)
                .with_for_update()
            ):
                raise ValueError("External processing no longer allowed")
            await db.execute(delete(Chunk).where(Chunk.document_id == document_id))
            db.add_all(
                [
                    Chunk(
                        document_id=document_id,
                        chunk_index=i,
                        page=p,
                        text=t,
                        model=provider.version,
                        embedding=vectors[i],
                    )
                    for i, (p, t) in enumerate(pieces)
                ]
            )
            doc.status = "READY"
    except Exception:
        async with Session.begin() as db:
            doc = await db.get(Document, document_id, with_for_update=True)
            if doc and doc.status == "PROCESSING":
                doc.status = "FAILED"
                doc.error = "Check file format, size, readable text, sensitive content and embedding availability."
