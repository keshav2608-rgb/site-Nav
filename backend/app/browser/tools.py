"""Structured browser inputs. Targets are accessible names, never executable selectors."""

import os
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

TIMEOUT = max(1, min(60, int(os.getenv("BROWSER_TIMEOUT_SECONDS", "10"))))
MAX_TABS = max(1, min(12, int(os.getenv("BROWSER_MAX_TABS", "4"))))


class Tool(BaseModel):
    description: str
    required: tuple[str, ...] = ()
    risk: Literal["read", "navigation", "interaction"] = "read"
    verification: str = "Fresh page snapshot"
    precondition: str = "Active page"
    timeout_seconds: int = TIMEOUT


REGISTRY = {
    "open_url": Tool(
        description="Open an approved HTTPS address",
        required=("url",),
        risk="navigation",
        verification="Document response and origin",
    ),
    "click_element": Tool(
        description="Click a named control or visual point",
        required=("target",),
        risk="interaction",
    ),
    "type_text": Tool(
        description="Replace plain field text",
        required=("target", "value"),
        risk="interaction",
        verification="Field value matches",
    ),
    "read_page": Tool(description="Read visible content"),
    "scroll_page": Tool(description="Scroll one viewport up or down"),
    "take_screenshot": Tool(description="Capture a masked JPEG", verification="Captured bytes"),
    "extract_links": Tool(description="Read visible links"),
    "wait_for_element": Tool(
        description="Wait for a visible named control",
        required=("target",),
        verification="Visible locator",
    ),
    "inspect_dom": Tool(description="Inspect headings, forms and controls"),
    "get_page_state": Tool(description="Read tab and document state"),
    "go_back": Tool(
        description="Previous history entry", risk="navigation", verification="History response"
    ),
    "go_forward": Tool(
        description="Next history entry", risk="navigation", verification="History response"
    ),
    "refresh_page": Tool(
        description="Reload page", risk="navigation", verification="Document response"
    ),
    "open_tab": Tool(
        description="Create tab, optionally navigating",
        risk="navigation",
        precondition="Below tab limit",
    ),
    "switch_tab": Tool(
        description="Activate tab by zero-based index",
        required=("index",),
        precondition="Existing tab",
    ),
    "close_tab": Tool(
        description="Close tab at index or active tab",
        risk="interaction",
        precondition="More than one tab",
    ),
    "select_option": Tool(
        description="Select option by value",
        required=("target", "value"),
        risk="interaction",
        verification="Field value matches",
    ),
    "press_key": Tool(description="Press a supported key", risk="interaction", required=("value",)),
}


class Action(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    name: Literal[
        "open_url",
        "click_element",
        "type_text",
        "read_page",
        "scroll_page",
        "take_screenshot",
        "extract_links",
        "wait_for_element",
        "inspect_dom",
        "get_page_state",
        "go_back",
        "go_forward",
        "refresh_page",
        "open_tab",
        "switch_tab",
        "close_tab",
        "select_option",
        "press_key",
    ]
    url: str | None = Field(None, max_length=2048, min_length=1)
    target: str | None = Field(None, max_length=160, min_length=1)
    value: str | None = Field(None, max_length=1000)
    index: int | None = Field(None, ge=0, lt=MAX_TABS)
    x: int | None = Field(None, ge=0, lt=1280)
    y: int | None = Field(None, ge=0, lt=800)

    @model_validator(mode="after")
    def check(self):
        required = set(REGISTRY[self.name].required)
        if self.x is not None or self.y is not None:
            if self.name != "click_element":
                raise ValueError("Visual input requires click_element")
            required = {"x", "y"}
        optional = {
            "open_tab": {"url"},
            "close_tab": {"index"},
            "scroll_page": {"value"},
            "press_key": {"target"},
        }
        supplied = {k for k, v in self.model_dump().items() if k != "name" and v is not None}
        if not required <= supplied <= required | optional.get(self.name, set()):
            raise ValueError("Invalid arguments for tool")
        if self.name == "press_key" and self.value not in (
            "Enter",
            "Escape",
            "Tab",
            "ArrowDown",
            "ArrowUp",
            "PageDown",
            "PageUp",
        ):
            raise ValueError("Unsupported key")
        if self.name == "scroll_page" and self.value not in (None, "up", "down"):
            raise ValueError("Unsupported direction")
        return self


class Tab(BaseModel):
    url: str
    title: str


class Observation(Tab):
    status: Literal["ok"] = "ok"
    text: str
    elements: list[dict[str, str]]
    headings: list[str]
    forms: list[str]
    links: list[dict[str, str]]
    tabs: list[Tab]
    login_required: bool
    screenshot_available: bool = False


class BrowserError(RuntimeError):
    """Safe failure category without URLs, filled text or exception traces."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)
