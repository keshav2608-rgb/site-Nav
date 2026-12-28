"""Regression checks for worker boundaries. Never use a live destination."""

from unittest.mock import patch

import pytest
from playwright.async_api import BrowserType

from app.browser.engine import Browser
from app.rag.storage import object_io


@pytest.mark.asyncio
async def test_browser_launch_excludes_worker_secrets(monkeypatch):
    monkeypatch.setenv("SITENAV_TEST_PRIVATE", "synthetic")

    class LaunchIntercepted(Exception):
        pass

    with patch.object(BrowserType, "launch", side_effect=LaunchIntercepted) as launch:
        with pytest.raises(LaunchIntercepted):
            async with Browser([]):
                pytest.fail("The mock should interrupt launch")
        env = launch.await_args.kwargs.get("env")
        assert env is not None
        forbidden = {
            "SITENAV_TEST_PRIVATE",
            "REDIS_URL",
            "DATABASE_URL",
            "OPENAI_API_KEY",
            "S3_SECRET_KEY",
            "EMBEDDING_API_KEY",
            "SMTP_PASSWORD",
        }
        assert forbidden.isdisjoint(env)


@pytest.mark.asyncio
async def test_discard_browser_storage_on_task_exit():
    action = {"name": "open_url", "url": "https://demo.test/"}
    async with Browser([]) as first:
        await first.run(action)
        await first.page.evaluate("localStorage.setItem('sample', 'synthetic')")
    async with Browser([]) as second:
        assert first.session_id != second.session_id
        await second.run(action)
        assert await second.page.evaluate("localStorage.getItem('sample')") is None


def test_storage_accepts_only_generated_keys_and_tls(monkeypatch):
    from uuid import uuid4

    monkeypatch.setenv("S3_ENDPOINT", "http://storage.invalid")
    with pytest.raises(ValueError):
        object_io("invalid", "read")
    with pytest.raises(ValueError, match="TLS"):
        object_io(str(uuid4()), "read")
