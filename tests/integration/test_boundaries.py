"""Exercise delivery recovery in PostgreSQL and optional adapters with local doubles."""

import asyncio
from datetime import timedelta
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import delete

from app.browser.network import fetch
from app.browser.tools import BrowserError
from app.core.db import Session, engine, utcnow
from app.models import Task, User
from app.rag.embeddings import Embeddings
from app.rag.storage import object_io
from app.services.mail import send_reset
from app.workers.main import reconcile


async def test_lost_lease_is_terminal():
    async with Session.begin() as db:
        user = User(email=f"{uuid4()}@example.test", password_hash="disabled")
        db.add(user)
        await db.flush()
        task = Task(
            user_id=user.id,
            status="RUNNING",
            instruction="sample",
            lease_id=str(uuid4()),
            lease_until=utcnow() - timedelta(minutes=1),
        )
        db.add(task)
    try:
        redis = AsyncMock()
        redis.zcard.return_value = 0
        await reconcile({"redis": redis})
        async with Session() as db:
            last = await db.get(Task, task.id)
            assert last.status == "FAILED" and last.lease_id is None
            assert not any(task.id in call.args for call in redis.enqueue_job.await_args_list)
    finally:
        async with Session.begin() as db:
            await db.execute(delete(User).where(User.id == user.id))
        await engine.dispose()


@pytest.mark.parametrize(
    "status,budget,expected",
    [(200, 100, None), (302, 100, "blocked_response"), (200, 2, "download_limit")],
)
async def test_pinned_transport(monkeypatch, status, budget, expected):
    monkeypatch.setattr(
        asyncio.get_running_loop(),
        "getaddrinfo",
        AsyncMock(return_value=[(None, None, None, None, ("93.184.216.34", 443))]),
    )

    async def mock(self, request, **kwargs):
        assert request.url.host == "93.184.216.34"
        assert request.headers["Host"] == request.extensions["sni_hostname"] == "sample.example"
        return httpx.Response(
            status, headers={"content-type": "text/html"}, stream=httpx.ByteStream(b"<p>Sample</p>")
        )

    monkeypatch.setattr(httpx.AsyncClient, "send", mock)
    result = fetch("https://sample.example/", ["sample.example"], budget)
    if expected:
        with pytest.raises(BrowserError, match=expected):
            await result
    else:
        assert await result == b"<p>Sample</p>"


async def test_embedding_contract(monkeypatch):
    monkeypatch.setenv("EMBEDDING_BASE_URL", "https://model.example")
    monkeypatch.setenv("EMBEDDING_MODEL", "synthetic")
    monkeypatch.setenv("EMBEDDING_API_KEY", "synthetic")
    values = [0.1] * 384

    async def mock(self, url, **kwargs):
        assert kwargs["json"]["dimensions"] == 384
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={"data": [{"index": 0, "embedding": values}]},
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", mock)
    assert await Embeddings(external=True).embed(["data"]) == [values]
    values.pop()
    with pytest.raises(ValueError):
        await Embeddings(external=True).embed(["data"])


def test_s3_and_smtp_contracts(monkeypatch):
    for key in ["S3_ACCESS_KEY", "S3_SECRET_KEY", "S3_BUCKET"]:
        monkeypatch.setenv(key, "synthetic")
    monkeypatch.setenv("S3_ENDPOINT", "https://storage.example")
    with patch("boto3.client") as client:
        storage = client.return_value
        identifier = str(uuid4())
        object_io(identifier, "write", b"data")
        storage.get_object.return_value["Body"].__enter__.return_value.read.return_value = b"data"
        assert object_io(identifier, "read") == b"data"
        object_io(identifier, "delete")
        storage.delete_object.assert_called_once_with(
            Bucket="synthetic", Key="documents/" + identifier
        )
    with patch("smtplib.SMTP_SSL") as smtp:
        send_reset("user@example.test", "synthetic")
        msg = smtp.return_value.__enter__.return_value.send_message.call_args.args[0]
        assert "#reset=synthetic" in msg.get_content()
