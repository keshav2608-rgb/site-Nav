from io import BytesIO
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from docx import Document as Word
from httpx import ASGITransport, AsyncClient
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from sqlalchemy import delete, select

from app.core.db import Session
from app.main import app
from app.models import User
from app.rag.context import build
from app.rag.ingestion import process_document, split
from app.rag.models import Chunk


def test_parsers(monkeypatch):
    file = BytesIO()
    word = Word()
    word.add_paragraph("Software developer")
    word.save(file)
    assert split("docx", file.getvalue()) == [(None, "Software developer")]
    writer = PdfWriter()
    page = writer.add_blank_page(500, 500)
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    page[NameObject("/Resources")] = DictionaryObject(
        {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
    )
    stream = DecodedStreamObject()
    stream.set_data(b"BT /F1 12 Tf 50 100 Td (Developer) Tj ET")
    page[NameObject("/Contents")] = stream
    pdf = BytesIO()
    writer.write(pdf)
    assert split("pdf", pdf.getvalue()) == [(1, "Developer")]
    monkeypatch.setenv("CHUNK_SIZE", "256")
    assert len(split("txt", b"x" * 500)) == 2
    with pytest.raises(ValueError):
        split("txt", b"api_key: example")


@pytest.mark.asyncio
async def test_sources_and_memory(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("S3_ENDPOINT", "")
    # Server configuration alone must never enable external processing.
    monkeypatch.setenv("EMBEDDING_BASE_URL", "https://model.example")
    monkeypatch.setenv("EMBEDDING_MODEL", "synthetic")
    monkeypatch.setenv("EMBEDDING_API_KEY", "synthetic")
    ids = []
    async with app.router.lifespan_context(app):
        queue = AsyncMock()
        monkeypatch.setattr(app.state.queue, "enqueue_job", queue)

        def client():
            return AsyncClient(
                transport=ASGITransport(app=app), base_url="http://localhost/api/v1/"
            )

        try:
            async with client() as a, client() as b:
                for c in [a, b]:
                    response = await c.post(
                        "auth/register",
                        json={"email": f"{uuid4()}@example.org", "password": uuid4().hex},
                    )
                    ids.append(response.json()["id"])
                assert (
                    await a.post("documents", files={"file": ("bad.pdf", b"invalid")})
                ).status_code == 415
                response = await a.post(
                    "documents",
                    files={"file": ("resume.txt", b"Resume Python programming experience")},
                )
                assert response.status_code == 202
                key = response.json()["id"]
                queue.assert_awaited_once_with("process_document", key)
                await process_document({}, key)
                path = f"documents/{key}"
                assert (await a.get(path)).json()["status"] == "READY"
                assert len((await a.get("documents")).json()) == 1
                assert (await b.get(path)).status_code == 404
                assert (await b.post(path + "/reprocess")).status_code == 404
                assert (await b.delete(path)).status_code == 404
                for mode, q in [
                    ("hybrid", "Python"),
                    ("keyword", "programming"),
                    ("vector", "developer"),
                ]:
                    data = {"query": q, "mode": mode, "rerank": True}
                    hits = await a.post("documents/search", json=data)
                    assert hits.status_code == 200, hits.text
                    assert hits.json()[0]["document_id"] == key
                    assert (await b.post("documents/search", json=data)).json() == []
                assert (await a.post(path + "/reprocess")).status_code == 202
                await process_document({}, key)
                memory = (await a.post("memories", json={"content": "Remote work"})).json()
                ref = "memories/" + memory["id"]
                assert (await a.patch(ref, json={"content": "Remote"})).status_code == 200
                assert (await b.patch(ref, json={"content": "Online"})).status_code == 404
                assert (await b.delete(ref)).status_code == 404
                assert (await b.get("memories")).json() == []
                assert (
                    await a.post("memories", json={"content": "password: xxx"})
                ).status_code == 422
                context = await build(ids[0], "Find internships", True)
                assert context["memories"][0]["content"] == "Remote"
                assert context["documents"][0]["document_id"] == key
                assert not (await build(ids[0], "Find internships", False))["documents"]
                assert (await a.get("settings")).json()["external_embeddings"] is False
                consent = dict(external_embeddings=True, share_context=True, share_frames=True)
                saved = (await a.patch("settings", json=consent)).json()
                other = (await b.get("settings")).json()
                assert all(saved[k] and not other[k] for k in consent)
                from app.rag.embeddings import Embeddings, local

                sent = []

                async def observed(self, texts):
                    if self.endpoint:
                        sent.extend(texts)
                    return [local(t) for t in texts]

                monkeypatch.setattr(Embeddings, "embed", observed)
                assert (await a.post(path + "/reprocess")).status_code == 202
                await process_document({}, key)
                await b.post("documents/search", json={"query": "private"})
                await a.post("documents/search", json={"query": "Python"})
                await a.patch("settings", json={"external_embeddings": False})
                await a.post("documents/search", json={"query": "after revocation"})
                assert sent == ["Resume Python programming experience", "Python"]
                assert (await a.delete(path)).status_code == 204
                assert (await a.delete(ref)).status_code == 204
                assert not (tmp_path / ".local" / "documents" / key).exists()
                async with Session() as db:
                    assert not await db.scalar(select(Chunk.id).where(Chunk.document_id == key))
        finally:
            async with Session.begin() as db:
                await db.execute(delete(User).where(User.id.in_(ids)))
