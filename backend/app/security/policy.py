"""Authority is local. Only known fixture interactions are exempt from consent."""

from urllib.parse import urlsplit

from app.browser.tools import Action
from app.security.privacy import check_sensitive


def proposed(raw: dict, current: str, fields: dict) -> dict | None:
    action = Action.model_validate(raw)
    for value in raw.values():
        if isinstance(value, str):
            check_sensitive(value)
    destination = action.url or current
    parts = urlsplit(destination)
    if action.name in {
        "read_page",
        "get_page_state",
        "take_screenshot",
        "inspect_dom",
        "extract_links",
        "scroll_page",
        "wait_for_element",
        "switch_tab",
        "close_tab",
    }:
        return None
    if parts.hostname == "demo.test" and parts.scheme == "https":
        if action.name in {"open_url", "open_tab"} and parts.path in {
            "",
            "/",
            "/search",
            "/apply",
            "/injection",
            "/popup",
            "/delayed",
            "/login",
            "/products",
        }:
            return None
        if action.name == "type_text" and action.target in {"Search", "Keywords", "Full name"}:
            return None
        if parts.path in {"", "/", "/popup", "/search"} and action.x is None:
            if action.name == "click_element" and action.target in {"Search", "Next", "Dismiss"}:
                return None
            if action.name == "press_key" and action.value == "Enter" and action.target == "Search":
                return None
    return {
        **raw,
        "fields": dict(fields),
        "origin_page": current,
        "consequence": "Simulate this action on the local fixture."
        if parts.hostname == "demo.test"
        else "Send an HTTPS request to this destination, including the path and query.",
    }
