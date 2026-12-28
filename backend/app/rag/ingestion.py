"""Idempotent processing with a worker claim and atomic chunk replacement."""

import asyncio
import json
import os
import subprocess
import sys
import unicodedata
from pathlib import Path

from sqlalchemy import delete

from app.core.db import Session
from app.rag.embeddings import SECRET, Embeddings
from app.rag.models import Chunk, Document
from app.rag.storage import object_io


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
            provider = Embeddings()
            vectors = await provider.embed([text for _, text in pieces])
        async with Session.begin() as db:
            doc = await db.get(Document, document_id, with_for_update=True)
            if not doc or doc.status != "PROCESSING":
                return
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
