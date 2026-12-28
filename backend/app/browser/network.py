"""Every external document fetch goes to a pre-validated address over verified TLS."""

import asyncio
import os
import re
import socket
from ipaddress import IPv4Address
from urllib.parse import urlsplit

import httpx

from app.browser.tools import BrowserError

MAX_BYTES = max(1024, min(10_000_000, int(os.getenv("BROWSER_MAX_BYTES", "2000000"))))


def validate(url: str, domains: list[str]) -> str:
    if re.search(r"[\x00-\x20\\\x7f]", url) or not url.isascii():
        raise BrowserError("blocked_url")
    parsed = urlsplit(url)
    host = parsed.hostname or ""
    if (
        parsed.scheme != "https"
        or parsed.netloc.lower() != host
        or not re.fullmatch(r"[a-z0-9.-]+", host)
        or host not in ["demo.test", *domains]
    ):
        raise BrowserError("blocked_url")
    return host


async def fetch(url: str, domains: list[str], remaining: int) -> bytes:
    host = validate(url, domains)
    if host == "demo.test" or remaining <= 0:
        raise BrowserError("blocked_request")
    records = await asyncio.get_running_loop().getaddrinfo(
        host, 443, family=socket.AF_INET, type=socket.SOCK_STREAM
    )
    addresses = [IPv4Address(r[4][0]) for r in records]
    if not addresses or any(
        not a.is_global or a.is_multicast or a.is_reserved or str(a) == "168.63.129.16"
        for a in addresses
    ):
        raise BrowserError("blocked_address")
    pinned = httpx.URL(url).copy_with(host=str(addresses[0]))
    async with httpx.AsyncClient(trust_env=False, timeout=6, follow_redirects=False) as client:
        async with client.stream(
            "GET",
            pinned,
            headers={"Host": host, "Accept-Encoding": "identity"},
            extensions={"sni_hostname": host},
        ) as response:
            if (
                response.status_code != 200
                or response.headers.get("content-type", "").split(";")[0].strip().lower()
                != "text/html"
                or response.headers.get("content-encoding", "identity") != "identity"
            ):
                raise BrowserError("blocked_response")
            body = bytearray()
            async for part in response.aiter_raw():
                if len(body) + len(part) > remaining:
                    raise BrowserError("download_limit")
                body.extend(part)
            return bytes(body)
