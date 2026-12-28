from fastapi.testclient import TestClient

from app.main import app


def test_probes():
    with TestClient(app) as client:
        assert client.get("/api/v1/health").json() == {"status": "ok"}
        assert client.get("/api/v1/ready").json() == {"status": "ready"}
