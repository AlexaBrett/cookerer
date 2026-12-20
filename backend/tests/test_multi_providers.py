from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

import app.config as config_module
import app.db as db_module
from app.main import create_app
from app.schemas import RecipeData
from app.services import anthropic_client, openai_compat_client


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


def test_settings_and_origin_scoped_openai_test(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_file = tmp_path / "providers.db"
    engine = db_module.make_engine(str(db_file))
    test_session_local = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)
    monkeypatch.setattr(db_module, "engine", engine)
    monkeypatch.setattr(db_module, "SessionLocal", test_session_local)
    monkeypatch.setattr(config_module.settings, "database_path", str(db_file))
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

    with TestClient(create_app()) as client:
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

    engine.dispose()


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
