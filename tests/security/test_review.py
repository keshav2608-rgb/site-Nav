"""In-process release checks. No service, account or network access required."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

from app.api.v1 import stream
from app.main import app
from app.observability import telemetry
from app.workers import execution


@pytest.mark.parametrize("declared", [True, False])
async def test_body_limit_before_validation(declared):
    async def chunks():
        block = b" " * (1024 * 1024)
        for _ in range(12):
            yield block
        yield b"0"

    headers = {"Content-Type": "application/json"}
    if declared:
        headers["Content-Length"] = str(12 * 1024 * 1024 + 1)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app)) as client:
        response = await client.post(
            "https://api.test/api/v1/memories", headers=headers, content=chunks()
        )
    assert response.status_code == 413


async def test_private_request_metadata_is_not_logged(monkeypatch):
    written = MagicMock()
    monkeypatch.setattr(telemetry.logger, "info", written)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app)) as client:
        response = await client.get("https://api.test/api/v1/memories?q=private-marker")
    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"
    written.assert_called_once()
    assert "private-marker" not in written.call_args.args[0]
    assert response.headers["x-request-id"] in written.call_args.args[0]


async def test_revoked_session_stops_event_replay(monkeypatch):
    ws = SimpleNamespace(
        headers={"origin": stream.config.origin},
        cookies={},
        accept=AsyncMock(),
        close=AsyncMock(),
        send_json=AsyncMock(),
    )
    session = MagicMock()
    session.return_value.__aenter__.return_value.scalar = AsyncMock(return_value="owned")
    monkeypatch.setattr(stream, "Session", session)
    monkeypatch.setattr(
        stream, "identify", AsyncMock(side_effect=[SimpleNamespace(id="owner"), None])
    )
    event = SimpleNamespace(sequence=1, model_dump=lambda **kwargs: {"sequence": 1})
    page = AsyncMock(return_value=[event])
    monkeypatch.setattr(stream, "event_page", page)
    await stream.stream(ws, "owned")
    ws.accept.assert_awaited_once()
    page.assert_awaited_once()
    ws.send_json.assert_awaited_once_with({"sequence": 1})
    ws.close.assert_awaited_once_with(code=1008)


@pytest.mark.parametrize("revoked", ["model", "share_context", "share_frames", "use_memory"])
async def test_worker_checks_revocation_before_model_request(monkeypatch, revoked):
    from app.agents import runtime
    from app.rag import context

    monkeypatch.setenv("MODEL_ALLOW_CONTEXT", "true")
    task = SimpleNamespace(user_id="owner", instruction="search", status="PLANNING")
    settings = SimpleNamespace(
        model="configured",
        use_memory=True,
        share_context=True,
        share_frames=True,
        stream=True,
        max_steps=1,
        allowed_domains=[],
    )
    revised = SimpleNamespace(**vars(settings))
    setattr(revised, revoked, "offline" if revoked == "model" else False)
    session = MagicMock()
    session.return_value.__aenter__.return_value.get = AsyncMock(return_value=revised)
    lease = MagicMock()
    lease.ready = AsyncMock()
    lease.locked.return_value.__aenter__.return_value = (session, task)
    choose = AsyncMock()
    monkeypatch.setattr(runtime, "Agent", MagicMock(return_value=SimpleNamespace(decide=choose)))
    monkeypatch.setattr(context, "build", AsyncMock(return_value={}))
    monkeypatch.setattr(execution, "Session", session)
    monkeypatch.setattr(execution, "Browser", MagicMock())
    monkeypatch.setattr(execution, "streaming", MagicMock())
    monkeypatch.setattr(execution, "emit", AsyncMock())
    with pytest.raises(execution.Failure, match="permissions changed"):
        await execution.run(lease, task, settings)
    choose.assert_not_awaited()
