"""Exercise ingestion with in-memory SQL and synthetic provider responses."""

from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, Mock

import httpx
import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.models import Settings
from app.rag import ingestion
from app.rag.models import Chunk, Document


@pytest.fixture
def sessions(monkeypatch):
    engine = create_engine("sqlite://")
    for model in (Settings, Document, Chunk):
        model.__table__.create(engine)
    factory = sessionmaker(engine)

    @asynccontextmanager
    async def open_session():
        with factory.begin() as db:
            yield Mock(
                get=AsyncMock(wraps=db.get),
                scalar=AsyncMock(wraps=db.scalar),
                execute=AsyncMock(wraps=db.execute),
                add_all=db.add_all,
            )

    monkeypatch.setattr(ingestion, "Session", Mock(side_effect=open_session, begin=open_session))
    monkeypatch.setattr(ingestion, "object_io", lambda *_: b"synthetic")
    pieces = [(None, f"piece {i}") for i in range(65)]
    monkeypatch.setattr(ingestion, "split", lambda *_: pieces)
    monkeypatch.setenv("EMBEDDING_BASE_URL", "https://synthetic.invalid")
    monkeypatch.setenv("EMBEDDING_MODEL", "synthetic")
    monkeypatch.setenv("EMBEDDING_API_KEY", "synthetic")
    with factory.begin() as db:
        db.add(Settings(user_id="owner", external_embeddings=True))
        db.add(Document(id="doc", user_id="owner", filename="test.txt", status="UPLOADED"))
    yield factory
    engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change,after",
    [("revoke", 1), ("delete", 2), ("revoke", 3), ("missing_settings", 1), ("none", 3)],
)
async def test_consent_between_requests(sessions, monkeypatch, change, after):
    batches = []

    async def post(self, url, *, headers, json):
        batches.append(json["input"])
        if len(batches) == after:
            with sessions.begin() as db:
                if change == "revoke":
                    db.get(Settings, "owner").external_embeddings = False
                elif change == "delete":
                    db.delete(db.get(Document, "doc"))
                elif change == "missing_settings":
                    db.delete(db.get(Settings, "owner"))
        rows = [
            {"index": i, "embedding": [float(len(batches))] * 384}
            for i in range(len(json["input"]))
        ]
        return httpx.Response(200, json={"data": rows}, request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    await ingestion.process_document({}, "doc")
    assert [len(batch) for batch in batches] == [32, 32, 1][:after]
    with sessions() as db:
        doc = db.get(Document, "doc")
        chunks = db.scalars(select(Chunk).order_by(Chunk.chunk_index)).all()
        if change == "none":
            assert doc.status == "READY"
            assert [c.text for c in chunks] == [f"piece {i}" for i in range(65)]
            assert {c.model for c in chunks} == {"external:synthetic:384"}
            assert [c.embedding[0] for c in chunks] == [1] * 32 + [2] * 32 + [3]
        else:
            assert not chunks
            if change == "delete":
                assert doc is None
            else:
                assert doc.status == "FAILED"
