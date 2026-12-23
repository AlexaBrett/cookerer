from __future__ import annotations

import asyncio
import json
import socket

import httpx
import pytest
from fastapi.testclient import TestClient

import app.config as config_module
from app.schemas import RecipeData
from app.services import anthropic_client, llm_http, ollama_client, openai_compat_client, safe_http, whisper_client


def test_openai_url_and_key_validation_and_secret_repr():
    assert openai_compat_client.validate_openai_base_url("https://api.openai.com/v1/") == "https://api.openai.com/v1"
    assert openai_compat_client.validate_openai_base_url("https://openrouter.ai/api/v1/chat/completions") == "https://openrouter.ai/api/v1"
    assert openai_compat_client.validate_openai_base_url("http://192.168.1.50:1234/v1/models") == "http://192.168.1.50:1234/v1"
    assert openai_compat_client.validate_openai_base_url("https://api.groq.com/openai/v1") == "https://api.groq.com/openai/v1"

    for bad in (
        "",
        "ftp://api.openai.com/v1",
        "https://user:pass@api.openai.com/v1",
        "https://api.openai.com/v1?x=1",
        "https://api.openai.com/v1/../secret",
        "https://api.openai.com/v1/%2e%2e/secret",
        "https://api.openai.com/v1/%2fadmin",
        "http://169.254.169.254/latest/meta-data",
        "http://0.0.0.0:8000/v1",
        "http://224.0.0.1:8000/v1",
    ):
        with pytest.raises(ValueError):
            openai_compat_client.validate_openai_base_url(bad)

    assert openai_compat_client.validate_api_key_format("") == ""
    assert openai_compat_client.validate_api_key_format("  sk-test-123  ") == "sk-test-123"
    with pytest.raises(ValueError):
        openai_compat_client.validate_api_key_format("sk-bad key")

    assert anthropic_client.normalize_model_id("claude-sonnet-4-5") == "claude-sonnet-4-5"
    for bad_model in ("", "..", "claude/../../x", "claude sonnet"):
        with pytest.raises(ValueError):
            anthropic_client.normalize_model_id(bad_model)
    with pytest.raises(ValueError):
        anthropic_client.validate_api_key_format("")

    cfg = config_module.LLMConfig(
        provider="openai_compatible",
        ollama_base_url="http://localhost:11434",
        ollama_model="qwen4:32b",
        openai_api_key="OPENAI_SUPER_SECRET",
        anthropic_api_key="ANTHROPIC_SUPER_SECRET",
    )
    assert "OPENAI_SUPER_SECRET" not in repr(cfg)
    assert "ANTHROPIC_SUPER_SECRET" not in repr(cfg)


@pytest.mark.asyncio
async def test_openai_compat_list_models_structured_fallback_and_stream():
    calls: list[tuple[str, dict[str, str], dict | None]] = []
    structured_attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal structured_attempts
        body = json.loads(request.content.decode("utf-8")) if request.content else None
        calls.append((str(request.url), dict(request.headers), body))

        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [{"id": "gpt-4o-mini", "owned_by": "openai"}, {"id": "anthropic/claude-sonnet-4.5"}]})

        if request.url.path.endswith("/chat/completions") and body and not body.get("stream"):
            structured_attempts += 1
            if structured_attempts == 1:
                return httpx.Response(400, json={"error": {"message": "response_format json_object is not supported"}})
            assert "response_format" not in body
            return httpx.Response(
                200,
                json={
                    "choices": [{
                        "finish_reason": "stop",
                        "message": {
                            "content": "<think>planning</think>\n```json\n{\"title\":\"Garlic Pasta\",\"ingredients\":[],\"steps\":[]}\n```"
                        },
                    }]
                },
            )

        if request.url.path.endswith("/chat/completions") and body and body.get("stream"):
            sse = (
                'data: {"choices":[{"delta":{"content":"Add "}}]}\n\n'
                'data: {"choices":[{"delta":{"content":"salt."},"finish_reason":"stop"}]}\n\n'
                "data: [DONE]\n\n"
            )
            return httpx.Response(200, content=sse.encode("utf-8"), headers={"content-type": "text/event-stream"})

        return httpx.Response(404)

    transport = httpx.MockTransport(handler)
    models = await openai_compat_client.list_models("https://openrouter.ai/api/v1", "sk-or-123", transport=transport)
    assert [m["name"] for m in models] == ["anthropic/claude-sonnet-4.5", "gpt-4o-mini"]
    assert calls[0][1]["authorization"] == "Bearer sk-or-123"
    assert calls[0][1]["x-title"] == "Cookerer"

    recipe = await openai_compat_client.chat_structured(
        "http://192.168.1.50:1234/v1",
        "",
        "local-qwen",
        [{"role": "user", "content": "Make garlic pasta"}],
        RecipeData,
        transport=transport,
    )
    assert recipe.title == "Garlic Pasta"
    assert structured_attempts == 2
    assert "authorization" not in calls[1][1]

    chunks = [
        tok
        async for tok in openai_compat_client.chat_stream(
            "https://api.openai.com/v1",
            "sk-test",
            "gpt-4o-mini",
            [{"role": "user", "content": "Tip?"}],
            transport=transport,
        )
    ]
    assert "".join(chunks) == "Add salt."


@pytest.mark.asyncio
async def test_anthropic_messages_list_structured_tool_and_stream():
    sys_text, msgs = anthropic_client._to_anthropic_messages([
        {"role": "system", "content": "Be concise."},
        {"role": "assistant", "content": "Hi"},
        {"role": "user", "content": "One"},
        {"role": "user", "content": "Two"},
    ])
    assert sys_text == "Be concise."
    assert [m["role"] for m in msgs] == ["user", "assistant", "user"]
    assert msgs[2]["content"] == "One\n\nTwo"

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["x-api-key"] == "sk-ant-valid"
        assert request.headers["anthropic-version"] == anthropic_client.ANTHROPIC_VERSION
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [{"id": "claude-sonnet-4-5", "display_name": "Claude Sonnet 4.5"}]})
        if request.url.path.endswith("/messages"):
            body = json.loads(request.content.decode("utf-8"))
            if body.get("stream"):
                sse = (
                    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Simmer "}}\n\n'
                    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"gently."}}\n\n'
                    'event: message_stop\ndata: {"type":"message_stop"}\n\n'
                )
                return httpx.Response(200, content=sse.encode("utf-8"), headers={"content-type": "text/event-stream"})
            assert body["tool_choice"] == {"type": "tool", "name": "emit_result"}
            return httpx.Response(
                200,
                json={
                    "stop_reason": "tool_use",
                    "content": [{
                        "type": "tool_use",
                        "name": "emit_result",
                        "input": {"title": "Herb Risotto", "ingredients": [], "steps": []},
                    }],
                },
            )
        return httpx.Response(404)

    transport = httpx.MockTransport(handler)
    models = await anthropic_client.list_models("sk-ant-valid", transport=transport)
    assert models == [{"name": "claude-sonnet-4-5", "display_name": "Claude Sonnet 4.5"}]

    recipe = await anthropic_client.chat_structured(
        "sk-ant-valid",
        "claude-sonnet-4-5",
        [{"role": "system", "content": "Extract."}, {"role": "user", "content": "Risotto"}],
        RecipeData,
        transport=transport,
    )
    assert recipe.title == "Herb Risotto"

    chunks = [
        tok
        async for tok in anthropic_client.chat_stream(
            "sk-ant-valid",
            "claude-sonnet-4-5",
            [{"role": "user", "content": "Help"}],
            transport=transport,
        )
    ]
    assert "".join(chunks) == "Simmer gently."


def test_settings_and_origin_scoped_openai_test(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(config_module.settings, "llm_provider", "ollama")
    monkeypatch.setattr(config_module.settings, "openai_api_key", "")
    monkeypatch.setattr(config_module.settings, "anthropic_api_key", "")

    seen_openai_calls: list[tuple[str, str]] = []

    async def fake_openai_list(base_url: str, api_key: str = "", **_kwargs):
        seen_openai_calls.append((base_url, api_key))
        return [{"name": "gpt-4o-mini", "owned_by": "openai"}]

    async def fake_anthropic_list(api_key: str, **_kwargs):
        return [{"name": "claude-sonnet-4-5-20250929", "display_name": "Claude Sonnet 4.5"}]

    monkeypatch.setattr(openai_compat_client, "list_models", fake_openai_list)
    monkeypatch.setattr(anthropic_client, "list_models", fake_anthropic_list)

    # Save OpenAI-compatible provider + key
    put_resp = client.put(
        "/api/settings",
        json={
            "llm_provider": "openai_compatible",
            "openai_base_url": "https://api.openai.com/v1",
            "openai_api_key": "sk-saved-openai-key",
            "openai_model": "gpt-4o-mini",
        },
    )
    assert put_resp.status_code == 200
    s = put_resp.json()
    assert s["llm_provider"] == "openai_compatible"
    assert s["openai_api_key_set"] is True
    assert "sk-saved-openai-key" not in put_resp.text

    # Testing same origin reuses saved key
    t1 = client.post("/api/settings/openai/test", json={"base_url": "https://api.openai.com/v1"})
    assert t1.status_code == 200
    assert seen_openai_calls[-1] == ("https://api.openai.com/v1", "sk-saved-openai-key")

    # Security: testing a DIFFERENT origin MUST NOT forward the saved API key
    t2 = client.post("/api/settings/openai/test", json={"base_url": "https://evil.example.com/v1"})
    assert t2.status_code == 200
    assert seen_openai_calls[-1] == ("https://evil.example.com/v1", "")

    # Health endpoint reflects OpenAI-compatible provider
    h = client.get("/api/health").json()
    assert h["llm"]["provider"] == "openai_compatible"
    assert h["llm"]["reachable"] is True
    assert h["llm"]["model_available"] is True

    # Security: changing openai_base_url to a different origin on PUT without a new key clears the saved key
    put_switch = client.put(
        "/api/settings",
        json={"llm_provider": "openai_compatible", "openai_base_url": "https://openrouter.ai/api/v1"},
    )
    assert put_switch.status_code == 200
    assert put_switch.json()["openai_api_key_set"] is False
    t3 = client.post("/api/settings/openai/test", json={"base_url": "https://openrouter.ai/api/v1"})
    assert t3.status_code == 200
    assert seen_openai_calls[-1] == ("https://openrouter.ai/api/v1", "")

    # Switch to Anthropic Claude — alias 'claude-sonnet-4-5' matches dated snapshot 'claude-sonnet-4-5-20250929'
    assert client.post("/api/settings/anthropic/test", json={}).status_code == 422
    put_ant = client.put(
        "/api/settings",
        json={"llm_provider": "anthropic", "anthropic_api_key": "sk-ant-secret", "anthropic_model": "claude-sonnet-4-5"},
    )
    assert put_ant.status_code == 200
    assert put_ant.json()["anthropic_api_key_set"] is True
    assert "sk-ant-secret" not in put_ant.text

    h_ant = client.get("/api/health").json()
    assert h_ant["llm"]["provider"] == "anthropic"
    assert h_ant["llm"]["reachable"] is True
    assert h_ant["llm"]["model_available"] is True

    t_ant = client.post("/api/settings/anthropic/test", json={})
    assert t_ant.status_code == 200
    assert t_ant.json()["models"][0]["name"] == "claude-sonnet-4-5-20250929"

    # Clear keys cleanly
    clr = client.put("/api/settings", json={"openai_api_key": "", "anthropic_api_key": ""})
    assert clr.status_code == 200
    assert clr.json()["openai_api_key_set"] is False
    assert clr.json()["anthropic_api_key_set"] is False


@pytest.mark.asyncio
async def test_truncation_and_error_streams_for_openai_and_anthropic():
    # Anthropic max_tokens truncation + legacy Claude 3 max_tokens cap
    seen_max_tokens: list[int] = []

    def ant_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        seen_max_tokens.append(body["max_tokens"])
        if body.get("stream"):
            return httpx.Response(
                200,
                content=b'data: {"type":"error","error":{"message":"overloaded"}}\n\n',
                headers={"content-type": "text/event-stream"},
            )
        return httpx.Response(200, json={"stop_reason": "max_tokens", "content": []})

    ant_transport = httpx.MockTransport(ant_handler)
    with pytest.raises(anthropic_client.AnthropicError, match="max_tokens"):
        await anthropic_client.chat_structured(
            "sk-ant-valid", "claude-3-haiku-20240307", [{"role": "user", "content": "Hi"}], RecipeData, transport=ant_transport
        )
    assert seen_max_tokens[-1] == 4096

    with pytest.raises(anthropic_client.AnthropicError, match="overloaded"):
        async for _ in anthropic_client.chat_stream(
            "sk-ant-valid", "claude-sonnet-4-5", [{"role": "user", "content": "Hi"}], transport=ant_transport
        ):
            pass

    # OpenAI-compatible premature stream EOF and content_filter error
    eof_transport = httpx.MockTransport(
        lambda _req: httpx.Response(
            200,
            content=b'data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n',
            headers={"content-type": "text/event-stream"},
        )
    )
    with pytest.raises(openai_compat_client.OpenAICompatError, match="before completion"):
        async for _ in openai_compat_client.chat_stream(
            "https://api.openai.com/v1", "sk-test", "gpt-4o-mini", [{"role": "user", "content": "Hi"}], transport=eof_transport
        ):
            pass

    filter_transport = httpx.MockTransport(
        lambda _req: httpx.Response(
            200,
            content=b'data: {"choices":[{"delta":{"content":""},"finish_reason":"content_filter"}]}\n\ndata: [DONE]\n\n',
            headers={"content-type": "text/event-stream"},
        )
    )
    with pytest.raises(openai_compat_client.OpenAICompatError, match="content_filter"):
        async for _ in openai_compat_client.chat_stream(
            "https://api.openai.com/v1", "sk-test", "gpt-4o-mini", [{"role": "user", "content": "Hi"}], transport=filter_transport
        ):
            pass


@pytest.mark.asyncio
async def test_anthropic_stream_raises_on_refusal_and_completes_on_max_tokens():
    refusal_sse = (
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Partial"}}\n\n'
        'data: {"type":"message_delta","delta":{"stop_reason":"refusal"}}\n\n'
        'data: {"type":"message_stop"}\n\n'
    )
    refusal_transport = httpx.MockTransport(
        lambda _req: httpx.Response(200, content=refusal_sse.encode("utf-8"), headers={"content-type": "text/event-stream"})
    )
    with pytest.raises(anthropic_client.AnthropicError, match="refused"):
        async for _ in anthropic_client.chat_stream(
            "sk-ant-valid", "claude-sonnet-4-5", [{"role": "user", "content": "Hi"}], transport=refusal_transport
        ):
            pass

    max_tok_sse = (
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Long reply"}}\n\n'
        'data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\n'
        'data: {"type":"message_stop"}\n\n'
    )
    max_tok_transport = httpx.MockTransport(
        lambda _req: httpx.Response(200, content=max_tok_sse.encode("utf-8"), headers={"content-type": "text/event-stream"})
    )
    chunks = [
        tok
        async for tok in anthropic_client.chat_stream(
            "sk-ant-valid", "claude-sonnet-4-5", [{"role": "user", "content": "Hi"}], transport=max_tok_transport
        )
    ]
    assert "".join(chunks) == "Long reply"


@pytest.mark.asyncio
async def test_safe_http_wall_timeout_port_pre_dns_sni_and_pinned_failover(monkeypatch: pytest.MonkeyPatch):
    async def slow_resolver(url: str):
        await asyncio.Event().wait()
        return url, [url], "example.com", "example.com"

    with pytest.raises(TimeoutError):
        await safe_http.fetch_public_bytes(
            "https://example.com/slow",
            headers={},
            max_bytes=1024,
            wall_timeout_seconds=0.02,
            resolver=slow_resolver,
        )

    # Disallowed port must be rejected BEFORE calling DNS resolver
    dns_called = False

    async def fail_if_dns_called(url: str):
        nonlocal dns_called
        dns_called = True
        return url, [url], "attacker.example", "attacker.example"

    with pytest.raises(ValueError, match="standard HTTP/HTTPS ports"):
        await safe_http.fetch_public_bytes(
            "http://attacker.example:22/",
            headers={},
            max_bytes=1024,
            allowed_ports=(80, 443),
            resolver=fail_if_dns_called,
        )
    assert dns_called is False

    # gaierror must reject instead of silently bypassing
    monkeypatch.setattr(socket, "getaddrinfo", lambda *_a, **_k: (_ for _ in ()).throw(socket.gaierror("NXDOMAIN")))
    with pytest.raises(ollama_client.OllamaError, match="Could not resolve"):
        await ollama_client._prepare_request("http://nonexistent.invalid:11434")

    # Multi-IP pinning: returns IPv4 + IPv6, strips default :443 from Host, sets SNI for hostname (omits for IP literal)
    fake_infos = [
        (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("::1", 443, 0, 0)),
        (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443)),
    ]
    monkeypatch.setattr(socket, "getaddrinfo", lambda *_a, **_k: fake_infos)
    bases, hdrs, ext = await safe_http.resolve_pinned_endpoint(
        "https://api.example.com:443/v1", service_label="Endpoint"
    )
    assert bases == ["https://127.0.0.1:443/v1", "https://[::1]:443/v1"]
    assert hdrs == {"Host": "api.example.com"}
    assert ext == {"sni_hostname": "api.example.com"}

    # resolve_and_pin_public_url also strips default :443/:80 from Host while keeping non-default ports
    pub_infos = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]
    monkeypatch.setattr(socket, "getaddrinfo", lambda *_a, **_k: pub_infos)
    _, _, pub_host_443, _ = await safe_http.resolve_and_pin_public_url("https://example.com:443/recipe")
    assert pub_host_443 == "example.com"
    _, _, pub_host_8443, _ = await safe_http.resolve_and_pin_public_url("https://example.com:8443/recipe")
    assert pub_host_8443 == "example.com:8443"

    # IP literal omits sni_hostname in both resolve_pinned_endpoint and public fetch_public_bytes (RFC 6066)
    monkeypatch.setattr(socket, "getaddrinfo", lambda *_a, **_k: fake_infos)
    _, _, ip_ext = await safe_http.resolve_pinned_endpoint("http://127.0.0.1:11434", service_label="Ollama")
    assert ip_ext == {}

    seen_extensions: list[dict] = []

    def capture_ext(req: httpx.Request) -> httpx.Response:
        seen_extensions.append(dict(req.extensions))
        return httpx.Response(200, content=b"ok", headers={"content-type": "text/html"})

    async def ip_resolver(url: str):
        return url, ["https://93.184.216.34/"], "93.184.216.34", "93.184.216.34"

    await safe_http.fetch_public_bytes(
        "https://93.184.216.34/",
        headers={},
        max_bytes=1024,
        resolver=ip_resolver,
        transport=httpx.MockTransport(capture_ext),
    )
    assert "sni_hostname" not in seen_extensions[0]

    # Failover tries second pinned IP on ConnectError
    seen_urls: list[str] = []

    def failover_handler(req: httpx.Request) -> httpx.Response:
        seen_urls.append(str(req.url))
        if "127.0.0.1" in str(req.url):
            raise httpx.ConnectError("IPv4 refused")
        return httpx.Response(200, json={"ok": True})

    async with httpx.AsyncClient(transport=httpx.MockTransport(failover_handler)) as hc:
        resp = await safe_http.request_pinned(hc, "GET", ["http://127.0.0.1:11434", "http://[::1]:11434"], "/api/tags")
        assert resp.status_code == 200
    assert seen_urls == ["http://127.0.0.1:11434/api/tags", "http://[::1]:11434/api/tags"]
    assert safe_http.make_client_kwargs(httpx.Timeout(5.0))["trust_env"] is False


def test_llm_http_and_whisper_handle_binary_non_utf8_and_html_200():
    binary_resp = httpx.Response(200, content=b"\xff\xfe\x80\x81", headers={"content-type": "application/json"})
    with pytest.raises(openai_compat_client.OpenAICompatError, match="invalid JSON"):
        llm_http.parse_json_response(binary_resp, label="OpenAI", error_cls=openai_compat_client.OpenAICompatError)

    with pytest.raises(whisper_client.WhisperError, match="invalid JSON"):
        whisper_client._parse_whisper_response(binary_resp)
    assert whisper_client._extract_models(binary_resp) == []

    html_resp = httpx.Response(200, content=b"<html><body>502 proxy login</body></html>", headers={"content-type": "text/html; charset=utf-8"})
    with pytest.raises(whisper_client.WhisperError, match="unexpected content type"):
        whisper_client._parse_whisper_response(html_resp)

    headerless_html = httpx.Response(200, content=b"<!doctype html><html><body>Login</body></html>")
    with pytest.raises(whisper_client.WhisperError, match="HTML page"):
        whisper_client._parse_whisper_response(headerless_html)

    plain_ok = httpx.Response(200, content=b"Boil pasta for 8 minutes.", headers={"content-type": "text/plain; charset=utf-8"})
    assert whisper_client._parse_whisper_response(plain_ok) == "Boil pasta for 8 minutes."

    json_ok = httpx.Response(200, json={"text": "Simmer gently."}, headers={"content-type": "application/json"})
    assert whisper_client._parse_whisper_response(json_ok) == "Simmer gently."
