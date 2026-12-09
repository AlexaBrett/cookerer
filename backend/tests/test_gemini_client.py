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
from app.services import gemini_client, social_extractor


def test_normalize_model_id_blocks_path_traversal():
    assert gemini_client.normalize_model_id("gemini-2.5-flash") == "gemini-2.5-flash"
    assert gemini_client.normalize_model_id("models/gemini-2.5-pro") == "gemini-2.5-pro"

    for bad in ("", "   ", "../models/secret", "gemini/../../x", "gemini?key=1", "gemini flash"):
        with pytest.raises(ValueError):
            gemini_client.normalize_model_id(bad)


@pytest.mark.asyncio
async def test_gemini_list_models_and_structured_skips_thought_parts():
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
    # API key MUST be sent via header, NEVER in URL query string
    for url in captured_urls:
        assert "AIzaTestSecretKey123" not in url
    assert all(h.get("x-goog-api-key") == "AIzaTestSecretKey123" for h in captured_headers)


@pytest.mark.asyncio
async def test_gemini_chat_stream_sse_filters_thoughts_and_detects_truncation():
    sse_ok = (
        'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"internal"}]}}]}\n\n'
        'data: {"candidates":[{"content":{"parts":[{"text":"Add "}]}}]}\n\n'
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
async def test_gemini_native_audio_transcription_in_social_extractor(tmp_path):
    async def fake_runner(args: list[str], _timeout: float) -> tuple[int, str, str]:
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
        out_path = Path(args[args.index("-o") + 1].replace("%(ext)s", "mp3"))
        out_path.write_bytes(b"FAKE_MP3_BYTES")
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
        run_cmd=fake_runner,
        gemini_transport=httpx.MockTransport(gemini_audio_handler),
    )
    assert res.extraction_method == "social_caption+gemini_audio"
    assert res.used_whisper is False
    assert "whisk chili oil with sesame paste" in res.text
    assert captured_inline["mimeType"] == "audio/mpeg"


def test_api_gemini_settings_health_ingest_chat_and_draft_workflow(tmp_path, monkeypatch):
    db_file = tmp_path / "gemini_api.db"
    test_engine = db_module.make_engine(str(db_file))
    TestSessionLocal = sessionmaker(bind=test_engine, autoflush=False, autocommit=False)
    db_module.init_db(test_engine)

    monkeypatch.setattr(db_module, "engine", test_engine)
    monkeypatch.setattr(db_module, "SessionLocal", TestSessionLocal)
    monkeypatch.setattr(config_module.settings, "static_dir", "")
    monkeypatch.setattr(config_module.settings, "llm_provider", "ollama")
    monkeypatch.setattr(config_module.settings, "gemini_api_key", "AIzaEnvDefaultKey")

    app = create_app()
    try:
        with TestClient(app) as client:
            # GET /api/settings never returns raw API key, only boolean gemini_api_key_set
            r_get = client.get("/api/settings")
            assert r_get.status_code == 200
            data = r_get.json()
            assert data["llm_provider"] == "ollama"
            assert data["gemini_api_key_set"] is True
            assert "AIzaEnvDefaultKey" not in r_get.text

            # Invalid Gemini model traversal rejected
            assert (
                client.put("/api/settings", json={"gemini_model": "../bad-model"}).status_code == 422
            )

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

            # Mock Gemini list/check/structured/stream calls for end-to-end API checks
            async def fake_list_models(api_key: str, **_kwargs):
                assert api_key == "AIzaUserSavedKey"
                return [{"name": "gemini-2.5-flash", "display_name": "Gemini 2.5 Flash"}]

            async def fake_check_conn(api_key: str, **_kwargs):
                assert api_key == "AIzaUserSavedKey"
                return True, ["gemini-2.5-flash"], None

            async def fake_structured(**kwargs):
                assert kwargs["api_key"] == "AIzaUserSavedKey"
                assert kwargs["model"] == "gemini-2.5-flash"
                return RecipeData(
                    title="Lemon Orzo",
                    ingredients=[{"item": "orzo", "amount": "1", "unit": "cup"}],
                    steps=[{"text": "Simmer orzo with lemon zest.", "timer_minutes": 10}],
                )

            async def fake_stream(**kwargs):
                assert kwargs["api_key"] == "AIzaUserSavedKey"
                yield "Try adding toasted pine nuts!"

            monkeypatch.setattr(gemini_client, "list_models", fake_list_models)
            monkeypatch.setattr(gemini_client, "check_connection", fake_check_conn)
            monkeypatch.setattr(gemini_client, "chat_structured", fake_structured)
            monkeypatch.setattr(gemini_client, "chat_stream", fake_stream)

            # POST /api/settings/gemini/test uses stored key when omitted
            r_test = client.post("/api/settings/gemini/test", json={})
            assert r_test.status_code == 200
            assert r_test.json()["reachable"] is True
            assert r_test.json()["models"][0]["name"] == "gemini-2.5-flash"

            # GET /api/health reports active Gemini provider
            r_health = client.get("/api/health")
            assert r_health.status_code == 200
            assert r_health.json()["llm"]["provider"] == "gemini"
            assert r_health.json()["llm"]["reachable"] is True
            assert r_health.json()["llm"]["model_available"] is True

            # POST /api/ingest/parse routes to Gemini
            r_parse = client.post("/api/ingest/parse", json={"text": "1 cup orzo, simmer 10 min"})
            assert r_parse.status_code == 200
            assert r_parse.json()["extraction_method"] == "gemini"
            assert r_parse.json()["data"]["title"] == "Lemon Orzo"

            # Save recipe and stream Chef Chat via Gemini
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
            assert "Try adding toasted pine nuts!" in r_chat.text

            # Explicit empty string clears Gemini API key even with non-empty env default
            r_clear = client.put("/api/settings", json={"gemini_api_key": ""})
            assert r_clear.status_code == 200
            assert r_clear.json()["gemini_api_key_set"] is False
            assert client.post("/api/settings/gemini/test", json={}).status_code == 422
    finally:
        test_engine.dispose()
