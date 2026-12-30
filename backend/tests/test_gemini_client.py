from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest

import app.config as config_module
from app.schemas import PrepTaskItem, RecipeData
from app.services import gemini_client, social_extractor
from app.services.llm_http import ThoughtDelta
from tests.conftest import parse_sse_events


def test_normalize_model_id_and_api_key_validation():
    assert gemini_client.normalize_model_id("gemini-2.5-flash") == "gemini-2.5-flash"
    assert gemini_client.normalize_model_id("models/gemini-2.5-pro") == "gemini-2.5-pro"

    for bad in ("", "   ", ".", "..", "../models/secret", "gemini/../../x", "gemini?key=1", "gemini flash"):
        with pytest.raises(ValueError):
            gemini_client.normalize_model_id(bad)

    assert gemini_client.validate_api_key_format("  AIzaValidKey_123-abc  ") == "AIzaValidKey_123-abc"
    for bad_key in ("", "   ", "AIza bad", "AIza\nkey", "AIza“smartquote”"):
        with pytest.raises(ValueError):
            gemini_client.validate_api_key_format(bad_key)

    # LLMConfig.gemini_api_key must not leak in repr()
    cfg = config_module.LLMConfig(
        provider="gemini",
        ollama_base_url="http://localhost:11434",
        ollama_model="qwen4:32b",
        gemini_api_key="SUPER_SECRET_KEY",
        gemini_model="gemini-2.5-flash",
    )
    assert "SUPER_SECRET_KEY" not in repr(cfg)


def test_to_gemini_payload_merges_turns_and_handles_leading_assistant():
    body = gemini_client._to_gemini_payload(
        [
            {"role": "system", "content": "Rule 1"},
            {"role": "system", "content": "Rule 2"},
            {"role": "assistant", "content": "Welcome!"},
            {"role": "user", "content": "First"},
            {"role": "user", "content": "Second"},
            {"role": "assistant", "content": "Reply"},
        ],
        temperature=0.3,
    )
    assert body["systemInstruction"]["parts"][0]["text"] == "Rule 1\n\nRule 2"
    roles = [c["role"] for c in body["contents"]]
    assert roles == ["user", "model", "user", "model"]
    assert [p["text"] for p in body["contents"][2]["parts"]] == ["First", "Second"]
    assert "thinkingConfig" not in body["generationConfig"]

    thought_body = gemini_client._to_gemini_payload(
        [{"role": "user", "content": "Think through this"}], temperature=0.6, include_thoughts=True
    )
    assert thought_body["generationConfig"]["thinkingConfig"] == {"includeThoughts": True}

    schema_body = gemini_client._to_gemini_payload(
        [{"role": "user", "content": "Extract"}],
        temperature=0.1,
        response_schema={"type": "object"},
        include_thoughts=True,
    )
    assert schema_body["generationConfig"]["thinkingConfig"] == {"includeThoughts": True}
    assert schema_body["generationConfig"]["responseMimeType"] == "application/json"

    schema_no_thought = gemini_client._to_gemini_payload(
        [{"role": "user", "content": "Extract"}],
        temperature=0.1,
        response_schema={"type": "object"},
        include_thoughts=False,
    )
    assert "thinkingConfig" not in schema_no_thought["generationConfig"]


@pytest.mark.asyncio
async def test_gemini_list_models_structured_thoughts_and_finish_reason_checks():
    captured_headers: list[dict[str, str]] = []
    captured_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured_urls.append(str(request.url))
        captured_headers.append(dict(request.headers))
        if request.url.path.endswith("/models"):
            return httpx.Response(
                200,
                json={
                    "models": [
                        {
                            "name": "models/gemini-2.5-flash",
                            "displayName": "Gemini 2.5 Flash",
                            "supportedGenerationMethods": ["generateContent"],
                        },
                        {
                            "name": "models/text-embedding-004",
                            "displayName": "Embedding",
                            "supportedGenerationMethods": ["embedContent"],
                        },
                    ]
                },
            )
        if request.url.path.endswith("/models/gemini-2.5-flash:generateContent"):
            body = json.loads(request.content.decode("utf-8"))
            assert body["generationConfig"]["responseMimeType"] == "application/json"
            assert "responseJsonSchema" in body["generationConfig"]
            assert body["systemInstruction"]["parts"][0]["text"] == "Extract recipe JSON."
            return httpx.Response(
                200,
                json={
                    "candidates": [
                        {
                            "finishReason": "STOP",
                            "content": {
                                "role": "model",
                                "parts": [
                                    {"thought": True, "text": "Let me think step by step..."},
                                    {
                                        "text": json.dumps(
                                            {
                                                "title": "Gemini Garlic Pasta",
                                                "ingredients": [
                                                    {"item": "spaghetti", "amount": "1", "unit": "lb"}
                                                ],
                                                "steps": [{"text": "Boil pasta.", "timer_minutes": 9}],
                                            }
                                        )
                                    },
                                ],
                            },
                        }
                    ]
                },
            )
        return httpx.Response(404)

    transport = httpx.MockTransport(handler)
    models = await gemini_client.list_models("AIzaTestSecretKey123", transport=transport)
    assert [m["name"] for m in models] == ["gemini-2.5-flash"]

    recipe = await gemini_client.chat_structured(
        api_key="AIzaTestSecretKey123",
        model="gemini-2.5-flash",
        messages=[
            {"role": "system", "content": "Extract recipe JSON."},
            {"role": "user", "content": "1 lb spaghetti, boil 9 min."},
        ],
        response_model=RecipeData,
        transport=transport,
    )
    assert recipe.title == "Gemini Garlic Pasta"
    for url in captured_urls:
        assert "AIzaTestSecretKey123" not in url
    assert all(h.get("x-goog-api-key") == "AIzaTestSecretKey123" for h in captured_headers)

    # promptFeedback.blockReason raises GeminiError
    blocked_transport = httpx.MockTransport(
        lambda _req: httpx.Response(200, json={"promptFeedback": {"blockReason": "SAFETY"}})
    )
    with pytest.raises(gemini_client.GeminiError, match="blocked the prompt"):
        await gemini_client.chat_structured(
            api_key="AIzaKey",
            model="gemini-2.5-flash",
            messages=[{"role": "user", "content": "test"}],
            response_model=RecipeData,
            transport=blocked_transport,
        )

    # Non-STOP finishReason (e.g. MAX_TOKENS / SAFETY) raises GeminiError instead of JSON parse noise
    max_tok_transport = httpx.MockTransport(
        lambda _req: httpx.Response(
            200,
            json={
                "candidates": [
                    {"finishReason": "MAX_TOKENS", "content": {"parts": [{"text": '{"title":"Cut'}]}}
                ]
            },
        )
    )
    with pytest.raises(gemini_client.GeminiError, match="MAX_TOKENS"):
        await gemini_client.chat_structured(
            api_key="AIzaKey",
            model="gemini-2.5-flash",
            messages=[{"role": "user", "content": "test"}],
            response_model=RecipeData,
            transport=max_tok_transport,
        )


@pytest.mark.asyncio
async def test_gemini_chat_stream_multiline_sse_thoughts_array_error_and_truncation():
    # Multi-line SSE data event + thought filtering + clean STOP
    sse_ok = (
        'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"internal"}]}}]}\n\n'
        'data: {"candidates":[\n'
        'data: {"content":{"parts":[{"text":"Add "}]}}]}\n\n'
        'data: {"candidates":[{"content":{"parts":[{"text":"extra garlic!"}]},"finishReason":"STOP"}]}\n\n'
    )
    ok_transport = httpx.MockTransport(
        lambda _req: httpx.Response(200, text=sse_ok, headers={"content-type": "text/event-stream"})
    )
    tokens: list[str] = []
    async for tok in gemini_client.chat_stream(
        api_key="AIzaKey",
        model="gemini-2.5-flash",
        messages=[{"role": "user", "content": "How to make it punchier?"}],
        transport=ok_transport,
    ):
        tokens.append(tok)
    assert "".join(tokens) == "Add extra garlic!"

    # Google alt=sse error array unwrapping
    arr_err_transport = httpx.MockTransport(
        lambda _req: httpx.Response(403, text='[{"error":{"message":"API key invalid"}}]')
    )
    with pytest.raises(gemini_client.GeminiError, match="API key invalid"):
        async for _ in gemini_client.chat_stream(
            api_key="AIzaKey",
            model="gemini-2.5-flash",
            messages=[{"role": "user", "content": "Hi"}],
            transport=arr_err_transport,
        ):
            pass

    # Truncated stream without finishReason must raise GeminiError
    sse_truncated = 'data: {"candidates":[{"content":{"parts":[{"text":"Halfway"}]}}]}\n\n'
    trunc_transport = httpx.MockTransport(
        lambda _req: httpx.Response(
            200, text=sse_truncated, headers={"content-type": "text/event-stream"}
        )
    )
    with pytest.raises(gemini_client.GeminiError, match="before completion"):
        async for _ in gemini_client.chat_stream(
            api_key="AIzaKey",
            model="gemini-2.5-flash",
            messages=[{"role": "user", "content": "Hello"}],
            transport=trunc_transport,
        ):
            pass


@pytest.mark.asyncio
async def test_gemini_chat_stream_include_thoughts_and_unsupported_model_fallback():
    # 1. include_thoughts=True sends thinkingConfig.includeThoughts and emits ThoughtDelta + text parts in order
    captured_bodies: list[dict] = []
    sse_with_thoughts = (
        'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"**Checking ingredients**\\nLooking at cream."}]}}]}\n\n'
        'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":" Ready."},{"text":"Swap cream "}]}}]}\n\n'
        'data: {"candidates":[{"content":{"parts":[{"text":"for crème fraîche."}]}, "finishReason":"STOP"}]}\n\n'
    )

    def thoughts_handler(request: httpx.Request) -> httpx.Response:
        captured_bodies.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(200, text=sse_with_thoughts, headers={"content-type": "text/event-stream"})

    items = [
        item
        async for item in gemini_client.chat_stream(
            api_key="AIzaKey",
            model="gemini-2.5-flash",
            messages=[{"role": "user", "content": "Cream swap?"}],
            include_thoughts=True,
            transport=httpx.MockTransport(thoughts_handler),
        )
    ]
    assert captured_bodies[0]["generationConfig"]["thinkingConfig"] == {"includeThoughts": True}
    assert items == [
        ThoughtDelta("**Checking ingredients**\nLooking at cream."),
        ThoughtDelta(" Ready."),
        "Swap cream ",
        "for crème fraîche.",
    ]

    # 2. Models that reject thinkingConfig with HTTP 400 retry cleanly without thinkingConfig
    fallback_bodies: list[dict] = []

    def fallback_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        fallback_bodies.append(body)
        if "thinkingConfig" in body.get("generationConfig", {}):
            return httpx.Response(
                400,
                json={"error": {"message": "Thinking is not enabled for this model."}},
            )
        sse_plain = 'data: {"candidates":[{"content":{"parts":[{"text":"Works on 2.0!"}]},"finishReason":"STOP"}]}\n\n'
        return httpx.Response(200, text=sse_plain, headers={"content-type": "text/event-stream"})

    fallback_items = [
        item
        async for item in gemini_client.chat_stream(
            api_key="AIzaKey",
            model="gemini-2.0-flash",
            messages=[{"role": "user", "content": "Hi"}],
            include_thoughts=True,
            transport=httpx.MockTransport(fallback_handler),
        )
    ]
    assert len(fallback_bodies) == 2
    assert fallback_bodies[0]["generationConfig"]["thinkingConfig"] == {"includeThoughts": True}
    assert "thinkingConfig" not in fallback_bodies[1]["generationConfig"]
    assert fallback_items == ["Works on 2.0!"]

    # 3. Unrelated HTTP 400 (not thinking-related) does not retry
    bad_req_calls = 0

    def bad_req_handler(_req: httpx.Request) -> httpx.Response:
        nonlocal bad_req_calls
        bad_req_calls += 1
        return httpx.Response(400, json={"error": {"message": "API key not valid."}})

    with pytest.raises(gemini_client.GeminiError, match="API key not valid"):
        async for _ in gemini_client.chat_stream(
            api_key="AIzaKey",
            model="gemini-2.5-flash",
            messages=[{"role": "user", "content": "Hi"}],
            include_thoughts=True,
            transport=httpx.MockTransport(bad_req_handler),
        ):
            pass
    assert bad_req_calls == 1

    # 4. chat_structured with on_thought streams SSE with both responseJsonSchema and thinkingConfig.includeThoughts
    structured_thoughts: list[str] = []
    structured_bodies: list[dict] = []
    recipe_json = json.dumps({
        "title": "Streamed Lemon Pasta",
        "ingredients": [{"item": "spaghetti", "amount": "1", "unit": "lb"}],
        "steps": [{"text": "Boil pasta.", "timer_minutes": 9}],
    })
    structured_sse = (
        'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"**Parsing ingredients**\\nFound spaghetti."}]}}]}\n\n'
        f'data: {json.dumps({"candidates": [{"content": {"parts": [{"text": recipe_json}]}, "finishReason": "STOP"}]})}\n\n'
    )

    def structured_stream_handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path.endswith(":streamGenerateContent")
        structured_bodies.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(200, text=structured_sse, headers={"content-type": "text/event-stream"})

    async def capture_thought(text: str) -> None:
        structured_thoughts.append(text)

    parsed_recipe = await gemini_client.chat_structured(
        api_key="AIzaKey",
        model="gemini-2.5-flash",
        messages=[{"role": "user", "content": "1 lb spaghetti, boil 9 min"}],
        response_model=RecipeData,
        on_thought=capture_thought,
        transport=httpx.MockTransport(structured_stream_handler),
    )
    assert structured_bodies[0]["generationConfig"]["thinkingConfig"] == {"includeThoughts": True}
    assert structured_bodies[0]["generationConfig"]["responseMimeType"] == "application/json"
    assert structured_thoughts == ["**Parsing ingredients**\nFound spaghetti."]
    assert parsed_recipe.title == "Streamed Lemon Pasta"


@pytest.mark.asyncio
async def test_gemini_native_audio_m4a_mime_cap_finish_reason_and_whisper_precedence(tmp_path):
    # Verify explicit Gemini-compatible MIME mapping for .m4a (never audio/mp4a-latm)
    m4a_file = tmp_path / "audio.m4a"
    m4a_file.write_bytes(b"FAKE_M4A")
    assert gemini_client._resolve_audio_mime_type(m4a_file) == "audio/mp4"
    assert gemini_client._resolve_audio_mime_type(tmp_path / "audio.wav") == "audio/wav"
    assert gemini_client._resolve_audio_mime_type(tmp_path / "audio.webm") == "audio/webm"

    async def m4a_runner(args: list[str], _timeout: float) -> tuple[int, str, str]:
        if "--skip-download" in args:
            return (
                0,
                json.dumps(
                    {
                        "title": "Spicy Ramen Reel",
                        "uploader": "Chef",
                        "duration": 35,
                        "description": "Recipe in audio! #ramen",
                    }
                ),
                "",
            )
        out_path = Path(args[args.index("-o") + 1].replace("%(ext)s", "m4a"))
        out_path.write_bytes(b"FAKE_M4A_BYTES")
        return 0, "", ""

    captured_inline: dict[str, object] = {}

    def gemini_audio_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        parts = body["contents"][0]["parts"]
        captured_inline["mimeType"] = parts[1]["inlineData"]["mimeType"]
        assert request.headers.get("x-goog-api-key") == "AIzaAudioKey"
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "finishReason": "STOP",
                        "content": {
                            "parts": [
                                {"text": "Boil ramen noodles 3 minutes and whisk chili oil with sesame paste."}
                            ]
                        },
                    }
                ]
            },
        )

    res = await social_extractor.extract_social_recipe_text(
        "https://www.instagram.com/reel/C8ramen/",
        whisper_base_url="",
        gemini_api_key="AIzaAudioKey",
        gemini_model="gemini-2.5-flash",
        transcribe_mode="auto",
        run_cmd=m4a_runner,
        gemini_transport=httpx.MockTransport(gemini_audio_handler),
    )
    assert res.extraction_method == "social_caption+gemini_audio"
    assert res.used_whisper is False
    assert "whisk chili oil with sesame paste" in res.text
    assert captured_inline["mimeType"] == "audio/mp4"

    # Partial SAFETY-aborted transcript must raise GeminiError instead of accepting partial text
    safety_audio_transport = httpx.MockTransport(
        lambda _req: httpx.Response(
            200,
            json={
                "candidates": [
                    {"finishReason": "SAFETY", "content": {"parts": [{"text": "Partial"}]}}
                ]
            },
        )
    )
    with pytest.raises(gemini_client.GeminiError, match="SAFETY"):
        await gemini_client.transcribe_audio(
            "AIzaAudioKey", "gemini-2.5-flash", m4a_file, transport=safety_audio_transport
        )

    # Whisper takes precedence over Gemini when both are provided
    whisper_called = {"count": 0}

    def whisper_handler(_req: httpx.Request) -> httpx.Response:
        whisper_called["count"] += 1
        return httpx.Response(
            200,
            json={"text": "Whisper transcript won."},
            headers={"content-type": "application/json"},
        )

    res_whisper = await social_extractor.extract_social_recipe_text(
        "https://www.instagram.com/reel/C8ramen/",
        whisper_base_url="http://192.168.1.50:8001",
        gemini_api_key="AIzaAudioKey",
        transcribe_mode="auto",
        run_cmd=m4a_runner,
        whisper_transport=httpx.MockTransport(whisper_handler),
        gemini_transport=httpx.MockTransport(gemini_audio_handler),
    )
    assert whisper_called["count"] == 1
    assert res_whisper.extraction_method == "social_caption+whisper"

    # >14 MB clip for Gemini raises ValueError (maps to HTTP 422, not 502)
    async def oversized_runner(args: list[str], _timeout: float) -> tuple[int, str, str]:
        if "--skip-download" in args:
            return (
                0,
                json.dumps({"title": "Big", "uploader": "Chef", "duration": 60, "description": "In audio"}),
                "",
            )
        out_path = Path(args[args.index("-o") + 1].replace("%(ext)s", "m4a"))
        out_path.write_bytes(b"\x00" * (gemini_client.MAX_INLINE_AUDIO_BYTES + 1024))
        return 0, "", ""

    with pytest.raises(ValueError, match="14 MB"):
        await social_extractor.extract_social_recipe_text(
            "https://www.instagram.com/reel/C8big/",
            whisper_base_url="",
            gemini_api_key="AIzaAudioKey",
            transcribe_mode="auto",
            run_cmd=oversized_runner,
        )


def test_api_gemini_settings_health_ingest_chat_draft_and_prep_workflow(monkeypatch, test_client_factory):
    monkeypatch.setattr(config_module.settings, "llm_provider", "ollama")
    monkeypatch.setattr(config_module.settings, "gemini_api_key", "AIzaEnvDefaultKey")
    # Verify models/ prefix in GEMINI_MODEL env var is normalized for /api/health matching
    monkeypatch.setattr(config_module.settings, "gemini_model", "models/gemini-2.5-flash")

    with test_client_factory(db_name="gemini_api.db") as (client, _):
        r_get = client.get("/api/settings")
        assert r_get.status_code == 200
        data = r_get.json()
        assert data["llm_provider"] == "ollama"
        assert data["gemini_model"] == "gemini-2.5-flash"
        assert data["gemini_api_key_set"] is True
        assert "AIzaEnvDefaultKey" not in r_get.text

        # Invalid Gemini model traversal & non-ASCII/whitespace API keys return 422
        assert client.put("/api/settings", json={"gemini_model": "../bad-model"}).status_code == 422
        assert client.put("/api/settings", json={"gemini_api_key": "AIza“bad”"}).status_code == 422
        assert client.post("/api/settings/gemini/test", json={"api_key": "AIza bad"}).status_code == 422

        # Switch provider to Gemini and save new key + model
        r_put = client.put(
            "/api/settings",
            json={
                "llm_provider": "gemini",
                "gemini_api_key": "AIzaUserSavedKey",
                "gemini_model": "gemini-2.5-flash",
            },
        )
        assert r_put.status_code == 200
        assert r_put.json()["llm_provider"] == "gemini"
        assert r_put.json()["gemini_api_key_set"] is True
        assert "AIzaUserSavedKey" not in r_put.text

        async def fake_list_models(api_key: str, **_kwargs):
            return [{
                "name": "gemini-2.5-flash",
                "display_name": f"Checked {api_key[:4]}",
                "description": "Fast",
                "input_token_limit": 1000000,
                "output_token_limit": 65536,
            }]

        async def fake_check_conn(api_key: str, **_kwargs):
            assert api_key == "AIzaUserSavedKey"
            return True, ["gemini-2.5-flash"], None

        async def fake_structured(**kwargs):
            assert kwargs["api_key"] == "AIzaUserSavedKey"
            assert kwargs["model"] == "gemini-2.5-flash"
            rm = kwargs["response_model"]
            on_thought = kwargs.get("on_thought")
            if rm is RecipeData:
                if on_thought is not None:
                    await on_thought("**Extracting recipe**\nParsing lemon orzo.")
                return RecipeData(
                    title="Lemon Orzo",
                    ingredients=[{"item": "orzo", "amount": "1", "unit": "cup"}],
                    steps=[{"text": "Simmer orzo with lemon zest.", "timer_minutes": 10}],
                    cookbook_steps=[{"text": "Simmer orzo with lemon zest for 10 minutes.", "timer_minutes": 10}],
                )
            if "matches" in rm.model_fields:
                if on_thought is not None:
                    await on_thought("**Checking parity**\nViews match.")
                return rm(matches=True, discrepancies=[])
            if "proposed_data" in rm.model_fields:
                return rm(
                    change_summary="Added toasted pine nuts for crunch",
                    proposed_data=RecipeData(
                        title="Lemon Orzo",
                        ingredients=[
                            {"item": "orzo", "amount": "1", "unit": "cup"},
                            {"item": "pine nuts", "amount": "2", "unit": "tbsp"},
                        ],
                        steps=[{"text": "Simmer orzo and top with toasted pine nuts.", "timer_minutes": 10}],
                    ),
                )
            return rm(prep_tasks=[PrepTaskItem(text="Zest 1 lemon and measure orzo.")])

        seen_chat_messages: list[list[dict[str, str]]] = []

        async def fake_stream(**kwargs):
            assert kwargs["api_key"] == "AIzaUserSavedKey"
            assert kwargs["include_thoughts"] is True
            seen_chat_messages.append(list(kwargs["messages"]))
            yield ThoughtDelta("**Evaluating toppings**\nChecking lemon orzo pairings.")
            yield "Try adding toasted pine nuts!"

        monkeypatch.setattr(gemini_client, "list_models", fake_list_models)
        monkeypatch.setattr(gemini_client, "check_connection", fake_check_conn)
        monkeypatch.setattr(gemini_client, "chat_structured", fake_structured)
        monkeypatch.setattr(gemini_client, "chat_stream", fake_stream)

        # POST /api/settings/gemini/test works with both explicit body api_key and stored key
        r_test_explicit = client.post("/api/settings/gemini/test", json={"api_key": "AIzaOtherKey"})
        assert r_test_explicit.status_code == 200
        assert r_test_explicit.json()["reachable"] is True

        r_test = client.post("/api/settings/gemini/test", json={})
        assert r_test.status_code == 200
        assert r_test.json()["models"][0]["name"] == "gemini-2.5-flash"

        # GET /api/health reports active Gemini provider
        r_health = client.get("/api/health")
        assert r_health.status_code == 200
        assert r_health.json()["llm"]["provider"] == "gemini"
        assert r_health.json()["llm"]["reachable"] is True
        assert r_health.json()["llm"]["model_available"] is True

        # Ingest parse (both JSON and SSE stream with live thinking), create recipe, stream chat, draft v2, and generate prep
        r_parse = client.post("/api/ingest/parse", json={"text": "1 cup orzo, simmer 10 min"})
        assert r_parse.status_code == 200
        assert r_parse.json()["extraction_method"] == "gemini"

        r_parse_stream = client.post("/api/ingest/parse/stream", json={"text": "1 cup orzo, simmer 10 min"})
        assert r_parse_stream.status_code == 200
        parse_events = parse_sse_events(r_parse_stream.text)
        assert [e["status"] for e in parse_events if e["type"] == "status"] == [
            "Extracting ingredients, prep bowls & steps...",
            "Verifying Mise en Place & Cookbook parity...",
        ]
        assert "".join(e["thought"] for e in parse_events if e["type"] == "thought") == (
            "**Extracting recipe**\nParsing lemon orzo.\n\n**Checking parity**\nViews match."
        )
        res_evt = next(e for e in parse_events if e["type"] == "result")
        assert res_evt["result"]["data"]["title"] == "Lemon Orzo"

        # Empty input surfaces SSE error event cleanly
        r_empty_stream = client.post("/api/ingest/parse/stream", json={"text": "", "url": ""})
        assert r_empty_stream.status_code == 200
        empty_events = parse_sse_events(r_empty_stream.text)
        assert any(e["type"] == "error" and "Provide either" in e["error"] for e in empty_events)

        created = client.post(
            "/api/recipes",
            json={
                "source_type": "paste",
                "source_raw": "1 cup orzo",
                "data": r_parse.json()["data"],
            },
        ).json()
        rid = created["id"]

        r_chat = client.post(f"/api/recipes/{rid}/chat", json={"message": "What topping?"})
        assert r_chat.status_code == 200
        chat_events = parse_sse_events(r_chat.text)
        assert [e["thought"] for e in chat_events if e["type"] == "thought"] == [
            "**Evaluating toppings**\nChecking lemon orzo pairings."
        ]
        assert [e["token"] for e in chat_events if e["type"] == "token"] == ["Try adding toasted pine nuts!"]
        done_evt = next(e for e in chat_events if e["type"] == "done")
        assert done_evt["assistant_message"]["content"] == "Try adding toasted pine nuts!"

        # Thought summaries must never be persisted in DB history or sent back on subsequent turns
        hist = client.get(f"/api/recipes/{rid}/chat").json()
        assert [m["content"] for m in hist["messages"]] == ["What topping?", "Try adding toasted pine nuts!"]
        r_chat2 = client.post(f"/api/recipes/{rid}/chat", json={"message": "Anything else?"})
        assert r_chat2.status_code == 200
        assert all("Evaluating toppings" not in m["content"] for m in seen_chat_messages[-1])

        r_draft = client.post(
            f"/api/recipes/{rid}/versions/draft",
            json={"instruction": "Add pine nuts"},
        )
        assert r_draft.status_code == 200
        assert "pine nuts" in r_draft.json()["change_summary"].lower()

        r_prep = client.post(f"/api/recipes/{rid}/mise-en-place/generate", json={})
        assert r_prep.status_code == 200
        assert r_prep.json()["prep_tasks"][0]["text"] == "Zest 1 lemon and measure orzo."

        # Explicit empty string clears Gemini API key even with non-empty env default
        r_clear = client.put("/api/settings", json={"gemini_api_key": ""})
        assert r_clear.status_code == 200
        assert r_clear.json()["gemini_api_key_set"] is False
        assert client.post("/api/settings/gemini/test", json={}).status_code == 422
