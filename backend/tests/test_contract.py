"""Check the published API without entering the application's service lifespan."""

import json
from pathlib import Path

import pytest

from app.main import app
from app.schemas.task import Preferences

OPENAPI = Path(__file__).resolve().parents[2] / "docs/contracts/openapi.json"


def test_published_openapi_matches_app() -> None:
    assert app.openapi() == json.loads(OPENAPI.read_text(encoding="utf-8"))


@pytest.mark.parametrize("field", ["share_context", "share_frames", "external_embeddings"])
def test_settings_require_opt_in(field: str) -> None:
    preferences = app.openapi()["components"]["schemas"]["Preferences"]
    option = preferences["properties"][field]
    assert option["type"] == "boolean"
    assert option["default"] is False
    assert field not in preferences.get("required", [])
    assert Preferences().model_dump()[field] is False
    assert Preferences.model_validate({field: True}).model_dump(exclude_unset=True) == {field: True}
