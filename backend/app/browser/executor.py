"""Shared browser executor contract and deterministic extension policy guard."""

from __future__ import annotations

import ipaddress
import os
import re
from typing import Any, Literal, Protocol, runtime_checkable
from urllib.parse import urljoin, urlsplit, urlunsplit

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.browser.tools import Action
from app.security.policy import proposed
from app.security.privacy import check_sensitive

ExtensionActionName = Literal[
    "read_page",
    "click_element",
    "type_text",
    "select_option",
    "scroll_page",
    "press_key",
    "wait_for_element",
    "navigate",
    "go_back",
    "open_tab",
    "switch_tab",
    "close_tab",
    "extract_links",
    "capture_screenshot",
]

ASK_ALLOWED_ACTIONS = frozenset(
    {
        "read_page",
        "extract_links",
        "scroll_page",
        "capture_screenshot",
        "wait_for_element",
    }
)

SUPPORTED_KEYS = frozenset(
    {
        "Enter",
        "Escape",
        "Tab",
        "ArrowDown",
        "ArrowUp",
        "PageDown",
        "PageUp",
    }
)

SCROLL_DIRECTIONS = frozenset({"up", "down", "top", "bottom"})

BLOCKED_SCHEMES = frozenset(
    {
        "chrome",
        "edge",
        "about",
        "chrome-extension",
        "moz-extension",
        "extension",
        "devtools",
        "view-source",
        "file",
        "data",
        "blob",
        "javascript",
        "ftp",
    }
)

CONSEQUENTIAL_VERBS = re.compile(
    r"(?i)\b(?:"
    r"submit|send|apply|buy|purchase|pay|payment|checkout|check\s*out|order|complete\s+order|"
    r"book|reserve|delete|remove|publish|post|confirm|transfer|sign\s+up|create\s+account|"
    r"register|unsubscribe|upload|save\s+changes|update\s+settings|deactivate|share|"
    r"authorize|accept|agree|proceed|finalize|revoke|refund|terminate|deploy|invite|donate|reset"
    r")\b"
)

SEARCH_TERMS = re.compile(r"(?i)\b(?:search|find|query|keywords|lookup|filter)\b")

NON_SEARCH_CONSEQUENTIAL = re.compile(
    r"(?i)\b(?:"
    r"send|apply|buy|purchase|pay|payment|checkout|check\s*out|order|complete\s+order|"
    r"book|reserve|delete|remove|publish|post|confirm|transfer|sign\s+up|create\s+account|"
    r"register|unsubscribe|upload|save\s+changes|update\s+settings|deactivate|share|"
    r"authorize|accept|agree|proceed|finalize|revoke|refund|terminate|deploy|invite|donate|reset"
    r")\b"
)

SENSITIVE_FIELD = re.compile(
    r"(?i)\b(?:"
    r"password|passcode|passphrase|passwd|one[- ]time[- ]code|otp|2fa|mfa|"
    r"verification[- ]code|security[- ]code|credit[- ]card|card[- ]number|"
    r"cvv|cvc|expiry|expiration|ssn|social[- ]security|routing[- ]number|bank[- ]account"
    r")\b"
)


class TabInfo(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: int | None = Field(default=None, ge=0)
    url: str = Field(default="", max_length=2048)
    title: str = Field(default="", max_length=256)
    active: bool = False


class LinkInfo(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(default="", max_length=200)
    url: str = Field(default="", max_length=2048)


class ExtensionElement(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ref: str = Field(default="", max_length=64)
    role: str = Field(default="", max_length=40)
    name: str = Field(default="", max_length=200)
    label: str = Field(default="", max_length=160)
    aria_label: str = Field(default="", max_length=200)
    title: str = Field(default="", max_length=200)
    value: str = Field(default="", max_length=200)
    text: str = Field(default="", max_length=200)
    id: str = Field(default="", max_length=120)
    tag: str = Field(default="", max_length=32)
    input_type: str = Field(default="", max_length=32)
    autocomplete: str = Field(default="", max_length=64)
    href: str = Field(default="", max_length=2048)
    placeholder: str = Field(default="", max_length=160)
    form_id: str = Field(default="", max_length=100)
    form_action: str = Field(default="", max_length=2048)
    form_method: str = Field(default="", max_length=16)
    disabled: bool = False
    is_search: bool = False


class ExtensionObservation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str = Field(default="", max_length=2048)
    title: str = Field(default="", max_length=256)
    restricted: bool = False
    restriction_reason: str = Field(default="", max_length=200)
    login_required: bool = False
    headings: list[str] = Field(default_factory=list, max_length=100)
    text: str = Field(default="", max_length=16000)
    elements: list[ExtensionElement] = Field(default_factory=list, max_length=150)
    links: list[LinkInfo] = Field(default_factory=list, max_length=150)
    forms: list[str] = Field(default_factory=list, max_length=50)
    active_tab_id: int | None = Field(default=None, ge=0)
    tabs: list[TabInfo] = Field(default_factory=list, max_length=50)


class ExtensionAction(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    name: ExtensionActionName
    url: str | None = Field(default=None, min_length=1, max_length=2048)
    target: str | None = Field(default=None, min_length=1, max_length=200)
    ref: str | None = Field(default=None, min_length=1, max_length=64)
    value: str | None = Field(default=None, max_length=1000)
    tab_id: int | None = Field(default=None, ge=0)
    direction: Literal["up", "down", "top", "bottom"] | None = None
    timeout_ms: int | None = Field(default=None, ge=100, le=30000)

    @model_validator(mode="after")
    def validate_args(self) -> ExtensionAction:
        supplied = {k for k, v in self.model_dump().items() if k != "name" and v is not None}
        no_arg = {"read_page", "extract_links", "capture_screenshot", "go_back"}
        if self.name in no_arg:
            if not supplied <= {"tab_id"}:
                raise ValueError("Unexpected arguments for action")
        elif self.name == "click_element":
            if not (self.target or self.ref) or not supplied <= {"target", "ref", "tab_id"}:
                raise ValueError("click_element requires target or ref")
        elif self.name == "wait_for_element":
            if not (self.target or self.ref) or not supplied <= {
                "target",
                "ref",
                "timeout_ms",
                "tab_id",
            }:
                raise ValueError("wait_for_element requires target or ref")
        elif self.name in {"type_text", "select_option"}:
            if (
                not (self.target or self.ref)
                or self.value is None
                or not supplied <= {"target", "ref", "value", "tab_id"}
            ):
                raise ValueError(f"{self.name} requires target or ref and value")
        elif self.name == "scroll_page":
            if not supplied <= {"direction", "value", "tab_id"}:
                raise ValueError("Unexpected arguments for scroll_page")
            if self.value is not None and self.value not in SCROLL_DIRECTIONS:
                raise ValueError("Unsupported scroll direction")
        elif self.name == "press_key":
            if self.value not in SUPPORTED_KEYS or not supplied <= {
                "value",
                "target",
                "ref",
                "tab_id",
            }:
                raise ValueError("Unsupported key or arguments for press_key")
        elif self.name == "navigate":
            if not self.url or not supplied <= {"url", "tab_id"}:
                raise ValueError("navigate requires url")
        elif self.name == "open_tab":
            if not supplied <= {"url"}:
                raise ValueError("Unexpected arguments for open_tab")
        elif self.name == "switch_tab":
            if self.tab_id is None or supplied != {"tab_id"}:
                raise ValueError("switch_tab requires tab_id")
        elif self.name == "close_tab":
            if not supplied <= {"tab_id"}:
                raise ValueError("Unexpected arguments for close_tab")
        return self

    def to_dict(self) -> dict[str, Any]:
        return self.model_dump(exclude_none=True)


class PolicyResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["allow", "approve", "block"]
    reason: str
    destination: str
    target_label: str
    form_fields: dict[str, str]
    origin_url: str


@runtime_checkable
class BrowserExecutor(Protocol):
    kind: str

    def validate_and_classify(
        self,
        action: ExtensionAction,
        observation: ExtensionObservation,
        mode: Literal["ask", "act"],
        form_fields: dict[str, str] | None = None,
    ) -> PolicyResult: ...


def sanitize_url(url: str) -> str:
    """Drop fragments and embedded credentials before persisting or comparing URLs."""
    if not url:
        return ""
    try:
        parts = urlsplit(url)
    except ValueError:
        return ""
    if parts.scheme.lower() not in {"http", "https"} or not parts.hostname:
        return ""
    if parts.username is not None or parts.password is not None or "@" in parts.netloc:
        return ""
    host = parts.hostname.lower()
    default_port = 443 if parts.scheme.lower() == "https" else 80
    netloc = f"{host}:{parts.port}" if parts.port and parts.port != default_port else host
    path = parts.path or "/"
    return urlunsplit((parts.scheme.lower(), netloc, path, parts.query, ""))


def url_origin(url: str) -> tuple[str, str, int] | None:
    try:
        parts = urlsplit(url)
    except ValueError:
        return None
    scheme = parts.scheme.lower()
    if scheme not in {"http", "https"} or not parts.hostname:
        return None
    port = parts.port or (443 if scheme == "https" else 80)
    return (scheme, parts.hostname.lower(), port)


def url_restriction_reason(url: str) -> str | None:
    if not url or not url.strip():
        return "Empty or unsupported URL."
    if re.search(r"[\x00-\x1f\x7f]", url):
        return "URL contains invalid control characters."
    try:
        parts = urlsplit(url.strip())
    except ValueError:
        return "Malformed URL."
    scheme = parts.scheme.lower()
    if scheme in {"chrome", "edge", "about", "chrome-extension", "moz-extension"}:
        return f"Browser-internal pages ({scheme}:) cannot be accessed."
    if scheme in BLOCKED_SCHEMES or scheme not in {"http", "https"}:
        return "Only standard http:// and https:// pages are supported."
    if parts.username is not None or parts.password is not None or "@" in parts.netloc:
        return "URLs with embedded credentials are blocked."
    host = (parts.hostname or "").lower()
    if not host:
        return "URL is missing a hostname."
    allow_loopback = os.getenv("EXTENSION_ALLOW_LOOPBACK") == "true"
    if not allow_loopback:
        if host == "localhost" or host.endswith((".localhost", ".local", ".internal")):
            return "Local and internal network addresses are blocked."
        try:
            ip = ipaddress.ip_address(host.strip("[]"))
        except ValueError:
            ip = None
        if ip is not None and (
            ip.is_loopback
            or ip.is_private
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        ):
            return "Private, loopback, and link-local addresses are blocked."
    path = parts.path.lower()
    if (
        host == "chromewebstore.google.com"
        or (host == "chrome.google.com" and path.startswith("/webstore"))
        or (host == "microsoftedge.microsoft.com" and path.startswith("/addons"))
        or host == "addons.mozilla.org"
    ):
        return "Extension web stores cannot be automated."
    if path.endswith(".pdf"):
        return "PDF viewer tabs are not supported for live page automation."
    return None


def _find_element(
    action: ExtensionAction, observation: ExtensionObservation
) -> ExtensionElement | None:
    if action.ref:
        for el in observation.elements:
            if el.ref == action.ref:
                return el
    if action.target:
        needle = action.target.strip().casefold()
        for el in observation.elements:
            candidates = (el.name, el.label, el.id, el.placeholder, el.text)
            if any(c and c.strip().casefold() == needle for c in candidates):
                return el
    return None


def _element_label(action: ExtensionAction, element: ExtensionElement | None) -> str:
    if element:
        for value in (
            element.aria_label,
            element.name,
            element.label,
            element.text,
            element.title,
            element.value,
            element.placeholder,
            element.id,
        ):
            if value.strip():
                return value.strip()
    if action.target:
        return action.target.strip()
    if action.ref:
        return action.ref.strip()
    return action.name


def _all_element_labels(
    action: ExtensionAction, element: ExtensionElement | None, target_label: str
) -> str:
    parts = [target_label, action.target or ""]
    if element:
        parts.extend(
            (
                element.name,
                element.label,
                element.aria_label,
                element.text,
                element.title,
                element.value,
                element.placeholder,
                element.id,
            )
        )
    return " ".join(part for part in parts if part)


def _is_sensitive_element(action: ExtensionAction, element: ExtensionElement | None) -> bool:
    if element:
        input_type = element.input_type.strip().lower()
        autocomplete = element.autocomplete.strip().lower()
        if input_type == "password":
            return True
        if (
            "password" in autocomplete
            or "one-time-code" in autocomplete
            or autocomplete.startswith("cc-")
        ):
            return True
        haystack = _all_element_labels(action, element, "")
        if SENSITIVE_FIELD.search(haystack):
            return True
    if action.target and SENSITIVE_FIELD.search(action.target):
        return True
    return False


def _is_search_element(
    action: ExtensionAction,
    element: ExtensionElement | None,
    label: str,
    observation: ExtensionObservation,
) -> bool:
    if observation.login_required:
        return False
    if element:
        if element.form_method.strip().lower() not in {"", "get"}:
            return False
        if element.form_action.strip():
            resolved = urljoin(observation.url, element.form_action.strip())
            if url_restriction_reason(resolved) is not None:
                return False
            current_origin = url_origin(observation.url)
            action_origin = url_origin(resolved)
            if current_origin is not None and action_origin != current_origin:
                return False
        if element.form_id:
            for sibling in observation.elements:
                if sibling.form_id == element.form_id and _is_sensitive_element(
                    ExtensionAction(name="read_page"), sibling
                ):
                    return False
        haystack = _all_element_labels(action, element, label)
        if NON_SEARCH_CONSEQUENTIAL.search(haystack):
            return False
        if (
            element.is_search
            or element.role.strip().lower() == "searchbox"
            or element.input_type.strip().lower() == "search"
        ):
            return True
    else:
        haystack = label or (action.target or "")
    if not haystack:
        return False
    return bool(SEARCH_TERMS.search(haystack)) and not bool(
        NON_SEARCH_CONSEQUENTIAL.search(haystack)
    )


class PlaywrightBrowserExecutor:
    """Thin adapter around the existing headless Playwright worker browser."""

    kind: Literal["playwright"] = "playwright"

    def __init__(self, browser: Any):
        self.browser = browser

    async def execute(self, action: Action | ExtensionAction) -> ExtensionObservation:
        if isinstance(action, ExtensionAction):
            payload = self._to_playwright_action(action)
        else:
            payload = action.model_dump(exclude_none=True)
        raw = await self.browser.run(payload)
        return ExtensionObservation(
            url=raw.get("url", ""),
            title=raw.get("title", ""),
            login_required=bool(raw.get("login_required", False)),
            headings=list(raw.get("headings", []))[:100],
            text=str(raw.get("text", ""))[:16000],
            elements=[
                ExtensionElement(
                    role=str(el.get("role", ""))[:40],
                    name=str(el.get("name", ""))[:200],
                    id=str(el.get("id", ""))[:120],
                )
                for el in raw.get("elements", [])[:150]
            ],
            links=[
                LinkInfo(
                    text=str(link.get("text", ""))[:200],
                    url=str(link.get("url", ""))[:2048],
                )
                for link in raw.get("links", [])[:150]
            ],
            forms=list(raw.get("forms", []))[:50],
            tabs=[
                TabInfo(url=str(t.get("url", ""))[:2048], title=str(t.get("title", ""))[:256])
                for t in raw.get("tabs", [])[:50]
            ],
        )

    def _to_playwright_action(self, action: ExtensionAction) -> dict[str, Any]:
        mapping: dict[str, str] = {
            "navigate": "open_url",
            "capture_screenshot": "take_screenshot",
        }
        name = mapping.get(action.name, action.name)
        payload: dict[str, Any] = {"name": name}
        if action.url is not None:
            payload["url"] = action.url
        if action.target is not None:
            payload["target"] = action.target
        if action.value is not None:
            payload["value"] = action.value
        elif action.name == "scroll_page" and action.direction in {"up", "down"}:
            payload["value"] = action.direction
        if action.tab_id is not None and action.name in {"switch_tab", "close_tab"}:
            payload["index"] = action.tab_id
        return payload

    def validate_and_classify(
        self,
        action: ExtensionAction,
        observation: ExtensionObservation,
        mode: Literal["ask", "act"],
        form_fields: dict[str, str] | None = None,
    ) -> PolicyResult:
        sorted_fields = dict(sorted((form_fields or {}).items()))
        destination = sanitize_url(action.url or observation.url)
        origin_url = sanitize_url(observation.url)
        if mode == "ask" and action.name not in ASK_ALLOWED_ACTIONS:
            return PolicyResult(
                kind="block",
                reason="Ask mode is read-only.",
                destination=destination,
                target_label=action.target or action.name,
                form_fields=sorted_fields,
                origin_url=origin_url,
            )
        try:
            proposal = proposed(self._to_playwright_action(action), observation.url, sorted_fields)
        except ValueError:
            return PolicyResult(
                kind="block",
                reason="Action blocked by privacy policy.",
                destination=destination,
                target_label=action.target or action.name,
                form_fields=sorted_fields,
                origin_url=origin_url,
            )
        if proposal is None:
            return PolicyResult(
                kind="allow",
                reason="Allowed by Playwright fixture policy.",
                destination=destination,
                target_label=action.target or action.name,
                form_fields=sorted_fields,
                origin_url=origin_url,
            )
        return PolicyResult(
            kind="approve",
            reason=str(proposal.get("consequence", "Approval required.")),
            destination=destination,
            target_label=action.target or action.name,
            form_fields=sorted_fields,
            origin_url=origin_url,
        )


class ExtensionBrowserExecutor:
    """Deterministic policy classifier for Chrome Side Panel live-tab actions."""

    kind: Literal["extension"] = "extension"

    def validate_and_classify(
        self,
        action: ExtensionAction,
        observation: ExtensionObservation,
        mode: Literal["ask", "act"],
        form_fields: dict[str, str] | None = None,
    ) -> PolicyResult:
        validated = ExtensionAction.model_validate(action)
        sorted_fields = dict(sorted((form_fields or {}).items()))
        safe_origin = sanitize_url(observation.url)
        raw_dest = (
            validated.url
            if validated.name in {"navigate", "open_tab"} and validated.url
            else observation.url
        )
        safe_dest = sanitize_url(raw_dest)
        element = _find_element(validated, observation)
        target_label = _element_label(validated, element)

        def result(kind: Literal["allow", "approve", "block"], reason: str) -> PolicyResult:
            return PolicyResult(
                kind=kind,
                reason=reason,
                destination=safe_dest,
                target_label=target_label,
                form_fields=sorted_fields,
                origin_url=safe_origin,
            )

        # 1. Credential and secret screening (outside the LLM).
        for value in (validated.url, validated.target, validated.ref, validated.value):
            if value:
                try:
                    check_sensitive(value)
                except ValueError:
                    return result("block", "Credential or secret material is not allowed.")
        for key, val in sorted_fields.items():
            try:
                check_sensitive(f"{key}: {val}")
            except ValueError:
                return result("block", "Credential or secret material is not allowed in form data.")

        # 2. Restricted URLs.
        if validated.name in {"navigate", "open_tab"} and validated.url:
            reason = url_restriction_reason(validated.url)
            if reason:
                return result("block", reason)
        if validated.name not in {"navigate", "open_tab", "switch_tab", "close_tab", "go_back"}:
            if observation.restricted:
                return result("block", observation.restriction_reason or "This page is restricted.")
            if observation.url:
                reason = url_restriction_reason(observation.url)
                if reason:
                    return result("block", reason)

        # 3. Ask mode read-only enforcement.
        if mode == "ask" and validated.name not in ASK_ALLOWED_ACTIONS:
            return result("block", "Ask mode is read-only. Switch to Act mode to perform actions.")

        # 4. Fail closed if a ref is supplied but absent from the observation.
        interactive = {"click_element", "type_text", "select_option", "press_key"}
        if validated.ref and validated.name in (interactive | {"wait_for_element"}):
            if element is None:
                return result(
                    "block",
                    "Referenced element is missing from the current page observation.",
                )

        # 4b. Login-required, unsafe href, and sensitive-field blocks.
        if observation.login_required and validated.name in (interactive | {"capture_screenshot"}):
            return result(
                "block",
                "Manual login required. Credential and login-page interactions are blocked.",
            )
        if validated.name == "click_element" and element and element.href.strip():
            raw_href = element.href.strip()
            if not raw_href.startswith("#"):
                resolved_href = urljoin(observation.url, raw_href)
                href_issue = url_restriction_reason(resolved_href)
                if href_issue:
                    return result("block", f"Unsafe link blocked: {href_issue}")
        if validated.name in interactive and _is_sensitive_element(validated, element):
            return result(
                "block",
                "Password, OTP, and payment fields cannot be read or filled automatically.",
            )

        # 5. Consequential action approval gates.
        if validated.name in {"navigate", "open_tab"} and validated.url:
            current_origin = url_origin(observation.url)
            target_origin = url_origin(validated.url)
            if current_origin is not None and target_origin != current_origin:
                return result("approve", "Navigating to a different origin requires approval.")

        if (
            element
            and element.input_type.strip().lower() == "file"
            and validated.name
            in {
                "click_element",
                "type_text",
                "select_option",
            }
        ):
            return result("approve", "File upload input requires explicit approval.")

        if validated.name == "click_element":
            is_submit = bool(element and element.input_type.strip().lower() in {"submit", "image"})
            is_search = _is_search_element(validated, element, target_label, observation)
            if is_submit and not is_search:
                return result("approve", "Submitting this form requires explicit approval.")
            verb_text = _all_element_labels(validated, element, target_label)
            if CONSEQUENTIAL_VERBS.search(verb_text) and not (
                is_search and not NON_SEARCH_CONSEQUENTIAL.search(verb_text)
            ):
                return result(
                    "approve",
                    f"Consequential action on '{target_label}' requires explicit approval.",
                )

        if validated.name == "press_key" and validated.value == "Enter":
            if not _is_search_element(validated, element, target_label, observation):
                return result(
                    "approve", "Pressing Enter outside a search field requires explicit approval."
                )

        return result("allow", f"Allowed {validated.name} in {mode} mode.")
