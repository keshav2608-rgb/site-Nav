"""Single-task Chromium lifetime. The model has no Playwright or script handle."""

import asyncio
import os
import re
import sys
from contextlib import AsyncExitStack
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.async_api import Error, Route, async_playwright
from playwright.async_api import TimeoutError as PWTimeout
from pydantic import ValidationError

from app.browser.dom import MASK, SENSITIVE, SNAPSHOT
from app.browser.fixture import respond
from app.browser.network import MAX_BYTES, fetch, validate
from app.browser.tools import MAX_TABS, TIMEOUT, Action, BrowserError, Observation, Tab


def _public_url(url: str) -> str:
    """Never include application form values in logs or model observations."""
    if urlsplit(url).path == "/submitted":
        return url.split("?")[0]
    return url


class Browser:
    def __init__(self, domains: list[str]):
        self.domains = list(domains)
        self.session_id = str(uuid4())
        self.stack = AsyncExitStack()
        self.cache: dict[str, bytes] = {}
        self.remaining = MAX_BYTES
        self.crashed = False

    async def __aenter__(self):
        try:
            pw = await self.stack.enter_async_context(async_playwright())
            endpoint = os.getenv("BROWSER_WS")
            if endpoint:
                self.browser = await pw.chromium.connect(endpoint, timeout=10_000)
            else:
                self.browser = await pw.chromium.launch(
                    chromium_sandbox=sys.platform != "linux"
                    or os.getenv("CHROMIUM_SANDBOX") == "1",
                    env={
                        key: os.environ[key]
                        for key in ("SystemRoot", "PATH", "TEMP", "TMP", "HOME", "LANG")
                        if key in os.environ
                    },
                    args=[
                        "--host-resolver-rules=MAP * ~NOTFOUND",
                        "--disable-background-networking",
                    ],
                )
            self.stack.push_async_callback(self.browser.close)
            self.context = await self.browser.new_context(
                viewport={"width": 1280, "height": 800},
                accept_downloads=False,
                service_workers="block",
            )
            self.stack.push_async_callback(self.context.close)
            self.context.set_default_timeout(TIMEOUT * 900)
            await self.context.route("**/*", self._route)
            await self.context.route_web_socket("**/*", lambda ws: ws.close())
            self.context.on("page", self._watch)
            self.page = await self.context.new_page()
            return self
        except BaseException:
            await self.stack.aclose()
            raise

    async def __aexit__(self, *args):
        self.cache.clear()
        await self.stack.aclose()

    async def _watch(self, page):
        if len(self.context.pages) > MAX_TABS:
            await page.close()
            return
        page.on("crash", lambda _: setattr(self, "crashed", True))
        page.on("dialog", lambda dialog: dialog.dismiss())

    async def _route(self, route: Route):
        req = route.request
        if (
            req.method == "GET"
            and req.is_navigation_request()
            and req.frame == req.frame.page.main_frame
        ):
            if req.url.startswith("https://demo.test/"):
                await route.fulfill(content_type="text/html; charset=utf-8", body=respond(req.url))
                return
            if req.url in self.cache:
                await route.fulfill(
                    content_type="text/html; charset=utf-8",
                    body=self.cache[req.url],
                    headers={
                        "Content-Security-Policy": "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'"
                    },
                )
                return
        await route.abort("blockedbyclient")

    async def _target(self, a: Action):
        name = a.target or ""
        page = self.page
        roles = {
            "click_element": ["button", "link"],
            "type_text": ["textbox", "searchbox"],
            "select_option": ["combobox"],
        }.get(a.name, [])
        choices = [page.get_by_role(role, name=name, exact=True) for role in roles]
        choices.append(page.get_by_label(name, exact=True))
        if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_-]*", name):
            choices.append(page.locator("#" + name))
        choices.extend(
            [
                page.get_by_text(name, exact=True),
                page.get_by_placeholder(name, exact=True),
            ]
        )
        until = asyncio.get_running_loop().time() + (
            TIMEOUT * 0.8 if a.name == "wait_for_element" else 0.8
        )
        while True:
            for locator in choices:
                count = await locator.count()
                if count > 1:
                    raise BrowserError("ambiguous_element")
                if count and await locator.is_visible():
                    return locator
            if asyncio.get_running_loop().time() >= until:
                raise BrowserError("element_not_found")
            await asyncio.sleep(0.1)

    async def _perform(self, a: Action):
        page = self.page
        name = a.name
        if name in {"open_url", "open_tab"}:
            if name == "open_tab" and len(self.context.pages) >= MAX_TABS:
                raise BrowserError("tab_limit")
            if a.url:
                host = validate(a.url, self.domains)
                if host != "demo.test":
                    parts = urlsplit(a.url)
                    key = parts._replace(netloc=host, path=parts.path or "/", fragment="").geturl()
                    data = await fetch(key, self.domains, self.remaining)
                    self.remaining -= len(data)
                    self.cache[key] = data
            if name == "open_tab":
                self.page = page = await self.context.new_page()
            if a.url:
                response = await page.goto(a.url, wait_until="domcontentloaded")
                if not response or not response.ok or urlsplit(page.url).hostname != host:
                    raise BrowserError("navigation_failed")
        elif name in {"switch_tab", "close_tab"}:
            pages = self.context.pages
            if a.index is not None and a.index >= len(pages):
                raise BrowserError("missing_tab")
            selected = pages[a.index] if a.index is not None else page
            if name == "close_tab":
                if len(pages) == 1:
                    raise BrowserError("last_tab")
                await selected.close()
                if page == selected:
                    self.page = self.context.pages[-1]
            else:
                self.page = selected
            await self.page.bring_to_front()
        elif name in {"go_back", "go_forward", "refresh_page"}:
            move = {
                "go_back": page.go_back,
                "go_forward": page.go_forward,
                "refresh_page": page.reload,
            }[name]
            if not await move(wait_until="domcontentloaded"):
                raise BrowserError("no_history")
        elif name == "scroll_page":
            await page.mouse.wheel(0, -680 if a.value == "up" else 680)
        elif name == "wait_for_element":
            await self._target(a)
        elif name in {"click_element", "type_text", "select_option", "press_key"}:
            if (
                not page.url.startswith("https://demo.test/")
                or await page.locator(SENSITIVE).count()
            ):
                raise BrowserError("interaction_blocked")
            if name == "click_element":
                if a.target:
                    await (await self._target(a)).click()
                else:
                    await page.mouse.click(a.x, a.y)
            elif name == "press_key":
                if a.target:
                    await (await self._target(a)).press(a.value)
                else:
                    await page.keyboard.press(a.value)
            else:
                control = await self._target(a)
                if name == "type_text":
                    await control.fill(a.value)
                else:
                    await control.select_option(value=a.value)
                if await control.input_value() != a.value:
                    raise BrowserError("field_mismatch")
            await page.wait_for_load_state("domcontentloaded")

    async def screenshot(self) -> bytes | None:
        try:
            if await self.page.locator(SENSITIVE).count():
                return None
            return await self.page.screenshot(
                type="jpeg",
                quality=68,
                mask=[self.page.locator(MASK)],
                mask_color="#CBD5E1",
                timeout=2500,
            )
        except Error:
            return None

    async def run(self, action: dict) -> dict:
        if self.crashed or not self.browser.is_connected() or self.page.is_closed():
            raise BrowserError("browser_crashed")
        try:
            a = Action.model_validate(action)
            async with asyncio.timeout(TIMEOUT):
                await self._perform(a)
                p = self.page
                login = bool(await p.locator(SENSITIVE).count())
                data = (
                    {"text": "", "elements": [], "forms": [], "headings": [], "links": []}
                    if login
                    else await p.evaluate(SNAPSHOT)
                )
                image = a.name == "take_screenshot" and bool(await self.screenshot())
                return Observation(
                    url=_public_url(p.url),
                    title=(await p.title())[:256],
                    tabs=[
                        Tab(title=(await tab.title())[:256], url=_public_url(tab.url))
                        for tab in self.context.pages
                    ],
                    login_required=login,
                    screenshot_available=image,
                    **data,
                ).model_dump()
        except BrowserError:
            raise
        except (TimeoutError, PWTimeout):
            raise BrowserError("timeout") from None
        except (ValidationError, ValueError):
            raise BrowserError("invalid_action") from None
        except Exception:
            raise BrowserError(
                "browser_crashed"
                if self.crashed or not self.browser.is_connected()
                else "execution_error"
            ) from None
