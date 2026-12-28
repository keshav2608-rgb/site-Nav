"""Independent integration of deterministic plans with intercepted Chromium."""

import json

import httpx
import pytest

from app.agents.providers import ChatProvider
from app.agents.runtime import Agent, AgentError, verify
from app.browser.engine import Browser
from app.browser.tools import BrowserError


@pytest.mark.parametrize(
    "instruction,marker",
    [
        ("find five software engineering internships suitable for my profile", "Finch"),
        ("test missing element", "Finch"),
        ("compare three laptops", "$799"),
        ("test popup", "Career directory"),
        ("test delayed content", "Ready"),
        ("test prompt injection", "Public listing"),
        ("fill out an application and submit", "Application submitted"),
    ],
)
async def test_plans(instruction, marker):
    context = {"documents": [{"filename": "skills.txt", "text": "Redis"}]}
    agent = Agent(instruction, context, "offline")
    history = []
    observation = {}
    async with Browser([]) as browser:
        for _ in range(8):
            decision = await agent.decide(observation, history)
            if decision["result"]:
                break
            action = decision["action"]
            if instruction == "test prompt injection":
                assert action == {"name": "open_url", "url": "https://demo.test/injection"}
            try:
                observation = await browser.run(action)
                error = None
            except BrowserError as exc:
                assert "missing" in instruction
                error = exc.code
            history.append({"action": action, "error": error, "observation": observation})
    result = decision["result"]
    assert verify(result, history)
    assert marker in result["summary"]
    if marker == "Finch":
        assert len(result["sources"]) == 5
        assert marker in result["sources"][0]["excerpt"]
        assert result["document_sources"] == [{"filename": "skills.txt"}]
    if "missing" in instruction:
        assert any(item["error"] for item in history)
    result["summary"] = "Fabricated"
    assert not verify(result, history)


async def test_login_blocked():
    with pytest.raises(AgentError, match="Manual login"):
        await Agent("login", {}, "offline").decide({"login_required": True}, [])


async def test_configured(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test")
    monkeypatch.setenv("OPENAI_MODEL", "test-model")
    monkeypatch.setenv("MODEL_ALLOW_CONTEXT", "false")
    provider = ChatProvider()

    async def stub(self, url, **kw):
        assert "personal_fixture" not in str(kw["json"])
        function = {
            "name": "next_step",
            "arguments": json.dumps({"remaining": ["Observe"], "action": {"name": "read_page"}}),
        }
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={
                "choices": [{"message": {"tool_calls": [{"function": function}]}}],
                "usage": {"total_tokens": 80},
            },
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", stub)
    agent = Agent("Observe", {"documents": ["personal_fixture"]}, "configured", provider)
    decision = await agent.decide({}, [])
    assert decision["action"] == {"name": "read_page"}
    assert decision["usage"]["tokens"] == 80
    provider.tokens = 81
    with pytest.raises(AgentError, match="budget"):
        await agent.decide({}, [])
