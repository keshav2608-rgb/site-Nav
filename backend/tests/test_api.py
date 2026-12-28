"""Exercise the real database, cookie store, CORS guards, Redis limiter and WS transport.
Capture only queue delivery so workers cannot race deterministic state assertions.
"""

from datetime import timedelta
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete
from starlette.websockets import WebSocketDisconnect

from app.api.v1 import auth
from app.core.auth import COOKIE
from app.core.config import config
from app.core.db import Session, utcnow
from app.main import app
from app.models import Approval, Task, User
from app.services.lifecycle import TERMINAL, InvalidTransition, transition

API = "/api/v1"
AUTH = API + "/auth"
TASKS = API + "/tasks"


def credentials():
    return {"email": f"{uuid4()}@example.test", "password": str(uuid4())}


@pytest.fixture
def client(monkeypatch):
    with TestClient(app, client=(uuid4().hex, 12345)) as client:
        client.users = []
        monkeypatch.setattr(app.state.queue, "enqueue_job", AsyncMock())
        yield client

        async def cleanup():
            async with Session.begin() as db:
                await db.execute(delete(User).where(User.id.in_(client.users)))

        client.portal.call(cleanup)


def register(client):
    data = credentials()
    response = client.post(AUTH + "/register", json=data)
    assert response.status_code == 201, response.text
    assert "httponly" in response.headers["set-cookie"].lower()
    assert "password" not in response.text
    client.users.append(response.json()["id"])
    return data


def test_identity(client):
    assert client.get(TASKS).status_code == 401
    payload = credentials()
    assert (
        client.post(
            AUTH + "/register", json=payload, headers={"Origin": "https://evil.test"}
        ).status_code
        == 403
    )
    payload["password"] = "short"
    response = client.post(AUTH + "/register", json=payload)
    assert response.status_code == 422 and "short" not in response.text
    data = register(client)
    assert client.post(AUTH + "/register", json=data).status_code == 409
    assert client.get(AUTH + "/me").json()["email"] == data["email"]
    old = client.cookies[COOKIE]
    assert client.post(AUTH + "/refresh").status_code == 200
    assert client.cookies[COOKIE] != old
    assert client.post(AUTH + "/logout").status_code == 204
    client.cookies.set(COOKIE, old)
    assert client.get(AUTH + "/me").status_code == 401
    client.cookies.clear()
    assert client.post(AUTH + "/login", json=data | {"password": str(uuid4())}).status_code == 401
    assert client.post(AUTH + "/login", json=data).status_code == 200
    (session,) = client.get(AUTH + "/sessions").json()
    assert session["current"]
    assert client.delete(AUTH + "/sessions/" + session["id"]).status_code == 204
    assert client.get(AUTH + "/me").status_code == 401


def test_recovery(client, monkeypatch):
    data = register(client)
    delivered = {}
    monkeypatch.setattr(config, "smtp_host", "mail.example.test")
    monkeypatch.setattr(config, "smtp_from", "sender@example.test")
    monkeypatch.setattr(auth, "send_reset", lambda mail, token: delivered.update({mail: token}))
    assert client.get(AUTH + "/options").json()["password_recovery"]
    assert client.post(AUTH + "/forgot", json={"email": data["email"]}).status_code == 204
    data["password"] = str(uuid4())
    reset = {"password": data["password"], "token": delivered[data["email"]]}
    assert client.post(AUTH + "/reset", json=reset).status_code == 204
    assert client.get(AUTH + "/me").status_code == 401
    assert client.post(AUTH + "/reset", json=reset).status_code == 400
    assert client.post(AUTH + "/login", json=data).status_code == 200


def test_settings(client):
    register(client)
    url = API + "/settings"
    assert client.get(url).json()["model"] == "offline"
    assert client.patch(url, json={"max_steps": 0}).status_code == 422
    assert client.patch(url, json={"allowed_domains": ["127.0.0.1"]}).status_code == 422
    assert client.patch(url, json={"allowed_domains": ["Example.org"]}).json()[
        "allowed_domains"
    ] == ["example.org"]
    assert client.patch(url, json={"stream": False}).json()["allowed_domains"] == ["example.org"]
    register(client)
    assert client.get(url).json()["allowed_domains"] == []


def create(client):
    response = client.post(TASKS, json={"instruction": "Search test fixtures"})
    assert response.status_code == 201, response.text
    task = response.json()
    app.state.queue.enqueue_job.assert_awaited_with(
        "execute_task", task["id"], _job_id="task:" + task["id"]
    )
    assert task["status"] == "QUEUED"
    return task["id"]


def test_tasks_and_stream(client):
    register(client)
    task_id = create(client)
    base = TASKS + "/" + task_id
    ws = "/ws/tasks/" + task_id
    assert client.get(TASKS + "?q=Fixtures&status=QUEUED").json()[0]["id"] == task_id
    assert client.get(TASKS + "?offset=1").json() == []
    assert client.get(base + "/result").status_code == 404
    assert client.get(base + "/browser/tabs").json() == []
    assert client.post(base + "/resume").status_code == 409
    assert client.post(base + "/cancel").json()["status"] == "CANCELLED"
    assert client.post(base + "/cancel").status_code == 409
    events = client.get(base + "/events?after=1").json()
    assert [event["sequence"] for event in events] == [2, 3]
    with client.websocket_connect(ws + "?after=2") as socket:
        assert socket.receive_json() == events[-1]
    assert client.post(base + "/repeat").json()["status"] == "QUEUED"
    register(client)
    assert client.get(TASKS).json() == []
    for path in (
        "",
        "/events",
        "/result",
        "/browser",
        "/browser/tabs",
        "/browser/screenshot",
        "/approvals",
    ):
        assert client.get(base + path).status_code == 404
    for path in ("/pause", "/cancel", "/resume", "/repeat"):
        assert client.post(base + path).status_code == 404
    with pytest.raises(WebSocketDisconnect), client.websocket_connect(ws):
        pytest.fail("Cross-user WS accepted")


async def simulate(task_id, status, expired=False):
    async with Session.begin() as db:
        task = await db.get(Task, task_id)
        task.status = status
        task.screenshot = b"test jpeg"
        task.browser = {
            "url": "https://demo.test",
            "title": "Search",
            "tabs": [{"title": "Search", "url": "https://demo.test"}],
        }
        if status == "WAITING_FOR_APPROVAL":
            db.add(
                Approval(
                    task_id=task.id,
                    user_id=task.user_id,
                    destination="https://demo.test",
                    action={"name": "submit"},
                    expires_at=utcnow() + timedelta(seconds=-10 if expired else 120),
                )
            )


def test_controls(client):
    register(client)
    tid = create(client)
    base = TASKS + "/" + tid
    client.portal.call(simulate, tid, "RUNNING")
    assert client.get(base + "/browser/screenshot").content == b"test jpeg"
    assert client.get(base + "/browser").json()["title"] == "Search"
    assert client.get(base + "/browser/tabs").json()[0]["title"] == "Search"
    assert client.post(base + "/pause").json()["status"] == "PAUSE_REQUESTED"
    client.portal.call(simulate, tid, "PAUSED")
    assert client.post(base + "/resume").json()["status"] == "RUNNING"
    assert client.post(base + "/cancel").json()["status"] == "CANCEL_REQUESTED"


@pytest.mark.parametrize(
    "decision,expected", [("approve", "APPROVED"), ("deny", "DENIED"), ("approve", "EXPIRED")]
)
def test_approval(client, decision, expected):
    data = register(client)
    tid = create(client)
    base = TASKS + "/" + tid
    client.portal.call(simulate, tid, "WAITING_FOR_APPROVAL", expected == "EXPIRED")
    (approval,) = client.get(base + "/approvals").json()
    action = API + "/approvals/" + approval["id"] + "/" + decision
    register(client)
    assert client.post(action).status_code == 404
    assert client.post(AUTH + "/login", json=data).status_code == 200
    assert client.post(action).status_code == (409 if expected == "EXPIRED" else 200)
    assert client.get(base + "/approvals").json()[0]["status"] == expected
    assert client.post(action).status_code == 409


@pytest.mark.parametrize("status", TERMINAL)
def test_terminal_states(status):
    with pytest.raises(InvalidTransition):
        transition(Task(status=status), "RUNNING")
