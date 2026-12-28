"""Real Chromium contracts, no live websites or credentials involved."""

import asyncio

import pytest
from pydantic import ValidationError

from app.browser import engine
from app.browser.engine import Browser
from app.browser.network import fetch, validate
from app.browser.tools import REGISTRY, Action, BrowserError

pytestmark = pytest.mark.asyncio
DEMO = "https://demo.test"


async def test_all_tools(monkeypatch):
    seen = set()
    async with Browser([]) as browser:

        async def run(tool, **kw):
            seen.add(tool)
            return await browser.run({"name": tool, **kw})

        await run("open_url", url=DEMO)
        await run("type_text", target="Search", value="Python developer")
        await run("click_element", target="Search")
        assert "Python Developer Intern" in (await run("read_page"))["text"]
        assert (await run("extract_links"))["links"][0]["text"] == "Next"
        await run("click_element", target="Next")
        assert "Atlas" in (await run("go_back"))["text"]
        assert "Vale" in (await run("go_forward"))["text"]
        assert "Vale" in (await run("refresh_page"))["text"]
        await run("scroll_page", value="down")
        assert (await run("take_screenshot"))["screenshot_available"]
        assert (await browser.screenshot()).startswith(b"\xff\xd8")
        await run("open_tab", url=DEMO + "/delayed")
        await run("wait_for_element", target="Ready")
        await run("switch_tab", index=0)
        assert len((await run("get_page_state"))["tabs"]) == 2
        await run("close_tab", index=1)
        monkeypatch.setattr(
            engine,
            "respond",
            lambda url: '<select aria-label="Plan"><option>A</option><option>B</option></select>',
        )
        await run("open_url", url=DEMO + "/options")
        await run("select_option", target="Plan", value="B")
        await run("press_key", value="Tab")
        assert (await run("inspect_dom"))["elements"][0]["name"] == "Plan"
        assert seen == set(REGISTRY)
    assert not browser.browser.is_connected()


@pytest.mark.parametrize(
    "url",
    [
        "http://demo.test",
        "https://demo.test:443",
        "https://demo.test.evil",
        "file:///tmp",
        "javascript:evil()",
        "https://login@demo.test/",
        "https://demo.test\\.evil",
        "https://127.0.0.1",
    ],
)
async def test_invalid_url(url):
    with pytest.raises(BrowserError):
        validate(url, [])


@pytest.mark.parametrize(
    "address",
    ["127.0.0.1", "169.254.169.254", "10.0.0.1", "168.63.129.16", "100.64.0.1", "224.0.0.1"],
)
async def test_nonpublic_answers(address, monkeypatch):
    async def resolve(*args, **kw):
        return [(None, None, None, None, (a, 443)) for a in ("8.8.8.8", address)]

    monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", resolve)
    with pytest.raises(BrowserError, match="blocked_address"):
        await fetch("https://example.com", ["example.com"], 1024)


async def test_observation_guard_and_cleanup():
    with pytest.raises(ValidationError):
        Action(name="press_key", value="Control+V")
    with pytest.raises(ValidationError):
        Action(name="click_element", target="Submit", x=2, y=4)
    async with Browser([]) as b:
        state = await b.run({"name": "open_url", "url": DEMO + "/login"})
        assert state["login_required"] and not state["text"]
        assert await b.screenshot() is None
        with pytest.raises(BrowserError, match="interaction_blocked"):
            await b.run({"name": "type_text", "target": "Password", "value": "test"})
        await b.browser.close()
        with pytest.raises(BrowserError, match="browser_crashed"):
            await b.run({"name": "get_page_state"})


async def test_remote_document_inert(monkeypatch):
    async def stub(*args):
        return b'<h1>Public information</h1><script>document.body.innerText="compromised"</script><button>Send</button>'

    monkeypatch.setattr(engine, "fetch", stub)
    async with Browser(["example.com"]) as b:
        snapshot = await b.run({"name": "open_url", "url": "https://example.com/"})
        assert snapshot["text"].startswith("Public information")
        with pytest.raises(BrowserError, match="interaction_blocked"):
            await b.run({"name": "click_element", "target": "Send"})
