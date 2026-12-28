"""Local regression checks. No provider calls or external network requests."""

from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError

from app.agents.providers import AgentError, safe_data
from app.browser.tools import Action
from app.rag.context import clean
from app.schemas.task import Instruction
from app.security.policy import proposed
from app.workers.lease import Denied, Lease


@pytest.mark.parametrize(
    "action",
    [
        {"name": "click_element", "target": "Submit application"},
        {"name": "click_element", "x": 20, "y": 40},
        {"name": "press_key", "value": "Enter"},
        {"name": "open_url", "url": "https://demo.test/submitted"},
        {"name": "open_tab", "url": "https://site.example/"},
        {"name": "open_url", "url": "https://site.example/"},
    ],
)
def test_sensitive_interactions_need_independent_consent(action):
    previous = {"Full name": "Sample profile"}
    page = "https://demo.test/apply"
    approval = proposed(action, page, previous)
    assert approval and approval["origin_page"] == page
    assert all(approval[k] == v for k, v in action.items())
    previous["Full name"] = "Changed profile"
    assert approval["fields"] == {"Full name": "Sample profile"}


@pytest.mark.parametrize("extra", ["approved", "approval_id", "trusted", "script"])
def test_untrusted_tools_cannot_supply_authority(extra):
    with pytest.raises(ValidationError):
        Action.model_validate({"name": "click_element", "target": "Submit", extra: "yes"})


@pytest.mark.parametrize(
    "marker",
    [
        "password: synthetic",
        "api_key=synthetic",
        "Bearer synthetic",
        "AQ." + "x" * 35,
        "AIza" + "y" * 35,
    ],
)
def test_secret_markers_block_storage_and_forwarding(marker):
    with pytest.raises(ValueError):
        clean(marker)
    with pytest.raises(AgentError):
        safe_data({"text": marker}, 500)
    with pytest.raises(ValidationError):
        Instruction(instruction=marker)
    with pytest.raises(ValueError):
        proposed(
            {"name": "type_text", "target": "Search", "value": marker}, "https://demo.test/", {}
        )


def test_secret_in_destination_blocked_before_logging():
    with pytest.raises(ValueError):
        proposed({"name": "open_url", "url": "https://site.example/?token=synthetic"}, "", {})


@pytest.mark.asyncio
@pytest.mark.parametrize("field", ["action", "destination", "task_id", "user_id", "expires_at"])
async def test_changed_or_expired_grant_denied(monkeypatch, field):
    """Check the dispatcher's last consent check, independent of the API."""
    from datetime import timedelta

    from app.core.db import utcnow
    from app.workers import lease as scope

    lease = Lease("owned-task")
    lease.ready = AsyncMock()
    task = SimpleNamespace(status="RUNNING", user_id="owner", id=lease.id)
    grant = SimpleNamespace(
        status="APPROVED",
        user_id=task.user_id,
        task_id=task.id,
        destination="https://demo.test/apply",
        action={"target": "Submit"},
        expires_at=utcnow() + timedelta(minutes=1),
    )
    setattr(grant, field, utcnow() - timedelta(minutes=1) if field == "expires_at" else "changed")
    db = SimpleNamespace(get=AsyncMock(return_value=grant), add=lambda row: None)

    @asynccontextmanager
    async def locked():
        yield db, task

    @asynccontextmanager
    async def session():
        yield db

    monkeypatch.setattr(lease, "locked", locked)
    monkeypatch.setattr(scope, "Session", session)
    monkeypatch.setattr(scope, "emit", AsyncMock())
    with pytest.raises(Denied):
        await lease.authorize({"target": "Submit"}, "https://demo.test/apply")
    assert task.status == "WAITING_FOR_APPROVAL"
