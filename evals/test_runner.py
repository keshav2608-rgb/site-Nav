"""Offline checks for the benchmark itself. No server or database required."""

import httpx
import pytest
from run import Record, event_history, local_api, stats, verify_consent, verify_listings


def test_metrics_distinguish_cleanup_unassessed_and_incorrect_results():
    rows = [
        Record("profile", False, "COMPLETED", outcome_verified=True, retrieval_hit=True),
        Record("search", False, "COMPLETED", outcome_verified=False),
        Record("isolation", False, "COMPLETED"),
        Record("cancel", True, "CANCELLED"),
        Record("compare", False, "FAILED"),
    ]
    metrics = stats(rows)
    assert metrics["scenario_success"] == 1 / 5
    assert metrics["false_completion"] == 1 / 2
    assert metrics["unassessed_completions"] == 1
    assert metrics["verified_completion_rate"] == 1 / 4
    assert metrics["retrieval_precision_at_1"] == 1
    assert metrics["retrieval_queries"] == 1
    assert metrics["tool_success"] is None
    assert stats([rows[3]])["verified_completion_rate"] is None
    assert stats([rows[3]])["false_completion"] is None


def test_loopback_only(monkeypatch):
    monkeypatch.setenv("SITENAV_EVAL_PORT", "18000")
    assert local_api() == "http://127.0.0.1:18000/api/v1"
    for value in ["8000@elsewhere.test", "65536", "0"]:
        monkeypatch.setenv("SITENAV_EVAL_PORT", value)
        with pytest.raises(ValueError):
            local_api()


def tool(name):
    return {"type": "tool.started", "payload": {"message": name}}


def test_consent_is_bound_and_one_use():
    start = [tool("open_url"), tool("type_text"), {"type": "approval.requested"}]
    decision = {
        "type": "approval.resolved",
        "payload": {"approval_id": "a", "decision": "APPROVED"},
    }
    click = tool("click_element")
    verify_consent([*start, decision, click], "a", True)
    for tail in [[decision], [click, decision], [click, decision, click], [decision, click, click]]:
        with pytest.raises(AssertionError):
            verify_consent(start + tail, "a", True)
    with pytest.raises(AssertionError):
        verify_consent([*start, decision, click], "other", True)
    with pytest.raises(AssertionError):
        verify_consent([*start, decision], "a", False)
    decision["payload"]["decision"] = "DENIED"
    verify_consent([*start, decision], "a", False)
    with pytest.raises(AssertionError):
        verify_consent([*start, decision, click], "a", False)


def test_listings_require_correct_page_and_unique_companies():
    sources = [
        {"url": "https://demo.test/search" + ("?page=2" if index >= 3 else ""), "excerpt": name}
        for index, name in enumerate(["Atlas", "Cedar", "Finch", "Luna", "Vale"])
    ]
    verify_listings(sources[::-1])
    with pytest.raises(AssertionError):
        verify_listings([*sources[:-1], sources[-2]])
    sources[0]["url"] = sources[-1]["url"]
    with pytest.raises(AssertionError):
        verify_listings(sources)


def test_replay_verifies_each_page():
    last = {"task_id": "owner", "sequence": 201, "version": 1}

    def replay(request):
        after = int(request.url.params["after"])
        assert after in (0, 200)
        page = [last] if after else [{**last, "sequence": i} for i in range(1, 201)]
        return httpx.Response(200, json=page)

    with httpx.Client(base_url=local_api(), transport=httpx.MockTransport(replay)) as client:
        assert len(event_history(client, "/tasks/owner")) == 201
        last["sequence"] = 202
        with pytest.raises(AssertionError, match="Event gap"):
            event_history(client, "/tasks/owner")
        last.update(sequence=201, task_id="peer")
        with pytest.raises(AssertionError, match="ownership"):
            event_history(client, "/tasks/owner")
