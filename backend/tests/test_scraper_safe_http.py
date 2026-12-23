from __future__ import annotations

import gzip
import socket
import tracemalloc

import httpx
import pytest
from fastapi.testclient import TestClient

from app.services import chat_url_context, ollama_client, safe_http, scraper, social_extractor
from tests.conftest import make_fake_public_resolver


def test_ingest_parse_deep_jsonld_recursion_cap(client: TestClient, monkeypatch):
    deep_instructions = (
        '{"@type":"HowToSection","itemListElement":' * 1100
        + '{"@type":"HowToStep","text":"Cook."}'
        + "}" * 1100
    )
    deep_image = "[" * 1100 + '"https://example.com/pic.jpg"' + "]" * 1100
    deep_html = (
        '<html><head><script type="application/ld+json">'
        '{"@type":"Recipe","name":"Deep Pasta","recipeIngredient":["200g pasta"],'
        f'"recipeInstructions":{deep_instructions},"image":{deep_image}}}'
        "</script></head><body>Deep pasta recipe</body></html>"
    )

    async def fake_raw_html(_url: str, *, transport=None):
        return deep_html, "https://example.com/deep"

    async def failing_ollama(**_kwargs):
        raise ollama_client.OllamaError("Connection refused")

    monkeypatch.setattr(scraper, "_fetch_raw_html", fake_raw_html)
    monkeypatch.setattr(ollama_client, "chat_structured", failing_ollama)

    r_deep = client.post("/api/ingest/parse", json={"url": "https://example.com/deep"})
    assert r_deep.status_code == 200
    deep_body = r_deep.json()
    assert deep_body["extraction_method"] == "jsonld_fallback"
    assert deep_body["parity_verified"] is False
    assert deep_body["data"]["title"] == "Deep Pasta"


def test_ssrf_blocks_loopback_private_and_multicast(client: TestClient):
    r_loopback = client.post("/api/ingest/parse", json={"url": "http://127.0.0.1:8000/api/settings"})
    assert r_loopback.status_code == 422
    assert "blocked" in r_loopback.json()["detail"].lower()
    assert client.post("/api/ingest/parse", json={"url": "http://169.254.169.254/latest/meta-data/"}).status_code == 422
    assert client.post("/api/ingest/parse", json={"url": "http://224.0.0.1/test"}).status_code == 422


def test_scraper_parses_iso_duration_seconds_and_hours():
    assert scraper._parse_iso_duration_minutes("PT180S") == 3
    assert scraper._parse_iso_duration_minutes("PT1H30M") == 90


@pytest.mark.asyncio
async def test_scraper_transport_sni_is_str_and_ipv4_fallback(monkeypatch):
    captured_requests: list[httpx.Request] = []

    def fake_getaddrinfo(_host, _port, **_kwargs):
        # Return both IPv6 and IPv4 public addresses
        return [
            (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("2606:2800:220:1:248:1893:25c8:1946", 443, 0, 0)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443)),
        ]

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)

    html_page = (
        '<html><head><script type="application/ld+json; charset=utf-8">'
        '{"@type": "https://schema.org/Recipe", "name": "Test Soup", '
        '"recipeIngredient": ["1 cup broth"], "recipeInstructions": "Boil."}'
        "</script></head><body></body></html>"
    )

    def handler(request: httpx.Request) -> httpx.Response:
        captured_requests.append(request)
        # Verify sni_hostname is an ASCII str (never bytes)
        sni = request.extensions.get("sni_hostname")
        assert isinstance(sni, str)
        assert sni == "recipes.example.com"
        assert request.headers.get("host") == "recipes.example.com"
        return httpx.Response(200, headers={"content-type": "text/html"}, text=html_page)

    text, node = await scraper.fetch_url_content(
        "https://recipes.example.com/soup",
        transport=httpx.MockTransport(handler),
    )
    assert node is not None
    assert node["name"] == "Test Soup"
    assert "Test Soup" in text
    assert len(captured_requests) == 1
    assert captured_requests[0].url.host == "93.184.216.34"


@pytest.mark.asyncio
async def test_scraper_idn_connect_timeout_fallback_redirect_ssrf_and_ollama_dns(monkeypatch):
    def fake_getaddrinfo(host, port, **_kwargs):
        if host == "metadata.example":
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("169.254.169.254", port))]
        if host == "127.0.0.1":
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port))]
        # Two public IPv4 addresses for fallback test
        return [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.35", port)),
        ]

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)

    # 1. Port 0 rejected
    with pytest.raises(ValueError, match="port"):
        await scraper.fetch_url_content("http://recipes.example.com:0/soup")

    # 2. IDN URL uses ASCII punycode in both Host and sni_hostname, and falls back after ConnectTimeout
    seen_hosts: list[str] = []
    html_page = (
        '<html><head><script type="application/ld+json">'
        '{"@type": "Recipe", "name": "Bücher Soup", "recipeIngredient": ["water"], "recipeInstructions": "Boil."}'
        "</script></head><body></body></html>"
    )

    def fallback_handler(request: httpx.Request) -> httpx.Response:
        seen_hosts.append(request.url.host)
        assert request.headers["host"] == "xn--bcher-kva.example"
        assert request.extensions["sni_hostname"] == "xn--bcher-kva.example"
        if request.url.host == "93.184.216.34":
            raise httpx.ConnectTimeout("first IP timed out")
        return httpx.Response(200, headers={"content-type": "text/html"}, text=html_page)

    text, node = await scraper.fetch_url_content(
        "https://bücher.example/soup",
        transport=httpx.MockTransport(fallback_handler),
    )
    assert seen_hosts == ["93.184.216.34", "93.184.216.35"]
    assert node is not None and node["name"] == "Bücher Soup"
    assert "Bücher Soup" in text

    # 3. 302 redirect from public URL to loopback 127.0.0.1 blocked as SSRF
    def redirect_to_loopback(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"location": "http://127.0.0.1/secret"})

    with pytest.raises(ValueError, match="blocked"):
        await scraper.fetch_url_content(
            "https://recipes.example.com/start",
            transport=httpx.MockTransport(redirect_to_loopback),
        )

    # 4. Ollama DNS guard blocks hostname resolving to link-local metadata IP
    with pytest.raises(ollama_client.OllamaError, match="blocked"):
        await ollama_client._prepare_request("http://metadata.example:11434")


@pytest.mark.asyncio
async def test_fetch_public_bytes_maps_httpx_invalid_url_to_value_error(monkeypatch):
    monkeypatch.setattr(
        safe_http,
        "resolve_and_pin_public_url",
        make_fake_public_resolver("example.com", pinned_url="https://93.184.216.34/bad\x00path"),
    )

    with pytest.raises(ValueError, match="http:// or https://"):
        await safe_http.fetch_public_bytes(
            "https://example.com/ok",
            headers={},
            max_bytes=1024,
            transport=httpx.MockTransport(lambda _req: httpx.Response(200, content=b"ok")),
        )


def test_scraper_and_social_handle_oversized_ints_and_4300_digit_strings():
    huge = 10**400
    assert isinstance(scraper._parse_width(huge), int) and scraper._parse_width(huge) == huge
    assert scraper._parse_width(True) == 0
    assert scraper._parse_width("9" * 5000) == 0
    assert scraper._parse_iso_duration_minutes("PT" + "9" * 400 + "S") is None
    assert scraper._parse_iso_duration_minutes("PT" + "9" * 5000 + "M") is None
    assert social_extractor._finite_float(huge) is None

    # Untrusted JSON-LD with >4300-digit integer must skip cleanly instead of raising ValueError
    bad_jsonld = (
        '<html><head><script type="application/ld+json">'
        '{"@type":"WebPage","huge":' + ("9" * 5000) + "}"
        '</script></head><body><main><p>'
        + ("Fresh garlic pasta simmered gently in olive oil and butter with plenty of herbs. " * 3)
        + "</p></main></body></html>"
    )
    text, node, _img = scraper.parse_html_content_with_image(bad_jsonld, "https://example.com/")
    assert node is None
    assert "Fresh garlic pasta" in text


@pytest.mark.asyncio
async def test_fetch_public_bytes_bounds_gzip_decompression_bomb_and_valid_gzip(monkeypatch):
    monkeypatch.setattr(safe_http, "resolve_and_pin_public_url", make_fake_public_resolver("cdn.example.com"))
    seen_accept_encoding: list[str] = []

    class _ChunkedStream(httpx.AsyncByteStream):
        def __init__(self, data: bytes, chunk_size: int = 2048):
            self._data = data
            self._chunk_size = chunk_size

        async def __aiter__(self):
            for i in range(0, len(self._data), self._chunk_size):
                yield self._data[i : i + self._chunk_size]

    # 1) 10 MB gzip bomb capped strictly to 4 KB without allocating 10 MB
    bomb = gzip.compress(b"A" * (10 * 1024 * 1024))

    def bomb_handler(req: httpx.Request) -> httpx.Response:
        seen_accept_encoding.append(req.headers.get("accept-encoding", ""))
        return httpx.Response(
            200,
            stream=_ChunkedStream(bomb),
            headers={"content-type": "text/html", "content-encoding": "gzip"},
        )

    tracemalloc.start()
    try:
        with pytest.raises(ValueError, match="4096 byte limit"):
            await safe_http.fetch_public_bytes(
                "https://cdn.example.com/bomb",
                headers={},
                max_bytes=4096,
                transport=httpx.MockTransport(bomb_handler),
            )
        _, peak_bytes = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert seen_accept_encoding == ["identity"]
    assert peak_bytes < 1024 * 1024

    # 2) Valid gzip response within max_bytes decompresses faithfully
    payload = b"<html><body>Garlic Pasta</body></html>" * 20
    gz_payload = gzip.compress(payload)
    ok_transport = httpx.MockTransport(
        lambda _req: httpx.Response(
            200,
            stream=_ChunkedStream(gz_payload, chunk_size=32),
            headers={"content-type": "text/html", "content-encoding": "gzip"},
        )
    )
    raw, _enc, _final_url = await safe_http.fetch_public_bytes(
        "https://cdn.example.com/ok",
        headers={},
        max_bytes=len(payload),
        transport=ok_transport,
    )
    assert raw == payload

    # 3) Giant gzip FCOMMENT header yielding 0 decompressed bytes is stopped by raw wire-byte cap
    fcomment_bomb = b"\x1f\x8b\x08\x10\x00\x00\x00\x00\x00\xff" + (b"x" * (4096 + 80_000)) + b"\x00"
    fcomment_transport = httpx.MockTransport(
        lambda _req: httpx.Response(
            200,
            stream=_ChunkedStream(fcomment_bomb, chunk_size=16384),
            headers={"content-type": "text/html", "content-encoding": "gzip"},
        )
    )
    with pytest.raises(ValueError, match="4096 byte limit"):
        await safe_http.fetch_public_bytes(
            "https://cdn.example.com/fcomment",
            headers={},
            max_bytes=4096,
            transport=fcomment_transport,
        )


@pytest.mark.asyncio
async def test_scraper_timeout_maps_to_scrape_timeout_error_and_chat_url_context(monkeypatch):
    monkeypatch.setattr(safe_http, "resolve_and_pin_public_url", make_fake_public_resolver("slow.example.com"))

    def timeout_handler(_req: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("upstream timed out")

    with pytest.raises(scraper.ScrapeTimeoutError):
        await scraper._fetch_raw_html("https://slow.example.com/recipe", transport=httpx.MockTransport(timeout_handler))

    async def raise_scrape_timeout(_url: str, *, transport=None):
        raise scraper.ScrapeTimeoutError("Timed out while fetching recipe URL.")

    monkeypatch.setattr(scraper, "fetch_url_content", raise_scrape_timeout)
    block = await chat_url_context.fetch_referenced_urls_context(["https://slow.example.com/recipe"])
    assert "Fetch Failed" in block
    assert "timed out" in block.lower()


def test_ingest_parse_scrape_timeout_returns_504(client: TestClient, monkeypatch):
    async def raise_scrape_timeout(_url: str, *, transport=None):
        raise scraper.ScrapeTimeoutError("Timed out while fetching recipe URL.")

    monkeypatch.setattr(scraper, "fetch_url_with_image", raise_scrape_timeout)
    resp = client.post("/api/ingest/parse", json={"url": "https://slow.example.com/recipe"})
    assert resp.status_code == 504
