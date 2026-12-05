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
from app.services import ollama_client, social_extractor, whisper_client


def test_is_social_video_url_detection():
    assert social_extractor.is_social_video_url("https://www.instagram.com/reel/C8abc123/")
    assert social_extractor.is_social_video_url("https://instagram.com/reels/C8abc123/")
    assert social_extractor.is_social_video_url("https://www.instagram.com/share/reel/BAcDef123/")
    assert social_extractor.is_social_video_url("https://www.instagram.com/p/C8xyz/")
    assert social_extractor.is_social_video_url("https://vm.tiktok.com/ZM8abc/")
    assert social_extractor.is_social_video_url("https://www.tiktok.com/@chef/video/1234567890")
    assert social_extractor.is_social_video_url("https://www.youtube.com/shorts/abc123XYZ")

    # Non-social / invalid URLs must return False
    assert not social_extractor.is_social_video_url("https://seriouseats.com/pasta-recipe")
    assert not social_extractor.is_social_video_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ")
    assert not social_extractor.is_social_video_url("https://evilinstagram.com/reel/abc/")
    assert not social_extractor.is_social_video_url("http://user:pass@instagram.com/reel/abc/")
    assert not social_extractor.is_social_video_url("ftp://instagram.com/reel/abc/")


def test_caption_looks_like_recipe_heuristic():
    rich_caption = (
        "Crispy Garlic Pasta Recipe!\n"
        "Ingredients:\n"
        "- 1 lb rigatoni\n"
        "- 4 cloves garlic, sliced\n"
        "- 2 tbsp olive oil\n"
        "- 1 cup crushed tomatoes\n"
        "Directions: Simmer the sauce for 12 minutes, then toss with pasta and serve hot."
    )
    thin_caption = "Full recipe in the video! Save this for weeknight dinner #pasta #reels"

    assert social_extractor.caption_looks_like_recipe(rich_caption) is True
    assert social_extractor.caption_looks_like_recipe(thin_caption) is False


@pytest.mark.asyncio
async def test_extract_social_caption_only_skips_audio_download():
    calls: list[list[str]] = []
    rich_caption = (
        "Spicy Peanut Noodles\n"
        "Ingredients: 8 oz rice noodles, 3 tbsp peanut butter, 2 tbsp soy sauce, "
        "1 tbsp chili crisp, 2 cloves garlic, 1 cup scallions.\n"
        "Directions: Whisk sauce, boil noodles, toss and serve."
    )

    async def fake_runner(args: list[str], _timeout: float) -> tuple[int, str, str]:
        calls.append(args)
        payload = {
            "title": "Spicy Peanut Noodles",
            "uploader": "Chef Demo",
            "duration": 42,
            "description": rich_caption,
        }
        return 0, json.dumps(payload), ""

    res = await social_extractor.extract_social_recipe_text(
        "https://www.instagram.com/reel/C8demo/",
        whisper_base_url="http://192.168.1.50:8001",
        transcribe_mode="auto",
        run_cmd=fake_runner,
    )

    assert len(calls) == 1  # metadata only; no download triggered
    assert "--skip-download" in calls[0]
    assert "--" in calls[0]
    assert res.extraction_method == "social_caption"
    assert res.used_whisper is False
    assert "Spicy Peanut Noodles" in res.text
    assert "3 tbsp peanut butter" in res.text


@pytest.mark.asyncio
async def test_extract_social_thin_caption_falls_back_to_whisper_and_cleans_tempdir(tmp_path):
    created_temp_files: list[Path] = []
    cookies_file = tmp_path / "cookies.txt"
    cookies_file.write_text("# Netscape HTTP Cookie File\n")
    calls: list[list[str]] = []

    async def fake_runner(args: list[str], _timeout: float) -> tuple[int, str, str]:
        calls.append(args)
        if "--skip-download" in args:
            return (
                0,
                json.dumps(
                    {
                        "title": "5-Min Garlic Butter Shrimp",
                        "uploader": "QuickChef",
                        "duration": 38,
                        "description": "Recipe in the audio! #shrimp #dinner",
                    }
                ),
                "",
            )
        out_idx = args.index("-o") + 1
        out_template = args[out_idx]
        audio_path = Path(out_template.replace("%(ext)s", "m4a"))
        audio_path.write_bytes(b"FAKE_M4A_AUDIO_BYTES")
        created_temp_files.append(audio_path)
        return 0, "", ""

    captured_whisper: dict[str, object] = {}

    def whisper_handler(request: httpx.Request) -> httpx.Response:
        captured_whisper["url"] = str(request.url)
        captured_whisper["method"] = request.method
        return httpx.Response(
            200,
            json={"text": "Melt 3 tablespoons butter, saute 1 pound shrimp with 4 cloves garlic and lemon juice."},
            headers={"content-type": "application/json"},
        )

    transport = httpx.MockTransport(whisper_handler)
    res = await social_extractor.extract_social_recipe_text(
        "https://www.instagram.com/share/reel/BAcDef/",
        whisper_base_url="http://192.168.1.50:8001",
        whisper_model="Systran/faster-whisper-small",
        transcribe_mode="auto",
        cookies_path=str(cookies_file),
        run_cmd=fake_runner,
        whisper_transport=transport,
    )

    assert len(calls) == 2
    assert "--cookies" in calls[0]
    assert captured_whisper["url"] == "http://192.168.1.50:8001/v1/audio/transcriptions"
    assert res.used_whisper is True
    assert res.extraction_method == "social_caption+whisper"
    assert "Spoken Audio Transcript:" in res.text
    assert "1 pound shrimp" in res.text
    # Temporary downloaded audio must be deleted after transcription
    assert created_temp_files and not created_temp_files[0].exists()


@pytest.mark.asyncio
async def test_extract_social_duration_cap_and_whisper_validation():
    async def long_video_runner(args: list[str], _timeout: float) -> tuple[int, str, str]:
        return (
            0,
            json.dumps(
                {
                    "title": "Long Stream",
                    "uploader": "Chef",
                    "duration": 3600,
                    "description": "Watch the full stream",
                }
            ),
            "",
        )

    with pytest.raises(ValueError, match="too long"):
        await social_extractor.extract_social_recipe_text(
            "https://www.instagram.com/reel/Long123/",
            whisper_base_url="http://192.168.1.50:8001",
            transcribe_mode="always",
            run_cmd=long_video_runner,
        )

    # Blocked metadata IP and IDNA bypass rejected for Whisper URL
    with pytest.raises(ValueError):
        whisper_client.validate_whisper_base_url("http://169.254.169.254:8001")
    with pytest.raises(ValueError):
        whisper_client.validate_whisper_base_url("http://169。254。169。254:8001")


@pytest.mark.asyncio
async def test_whisper_check_connection_models_and_health_fallback():
    def models_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"data": [{"id": "Systran/faster-whisper-small"}]})
        return httpx.Response(404)

    ok, models, err = await whisper_client.check_connection(
        "http://192.168.1.50:8001", transport=httpx.MockTransport(models_handler)
    )
    assert ok is True
    assert models == ["Systran/faster-whisper-small"]
    assert err is None

    def health_only_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/models":
            return httpx.Response(404)
        if request.url.path == "/health":
            return httpx.Response(200, text="ok")
        return httpx.Response(404)

    ok2, models2, err2 = await whisper_client.check_connection(
        "http://192.168.1.50:8001", transport=httpx.MockTransport(health_only_handler)
    )
    assert ok2 is True
    assert models2 == []
    assert err2 is None


def test_api_whisper_settings_and_social_ingest_routing(tmp_path, monkeypatch):
    db_file = tmp_path / "social_api.db"
    test_engine = db_module.make_engine(str(db_file))
    TestSessionLocal = sessionmaker(bind=test_engine, autoflush=False, autocommit=False)
    db_module.init_db(test_engine)

    monkeypatch.setattr(db_module, "engine", test_engine)
    monkeypatch.setattr(db_module, "SessionLocal", TestSessionLocal)
    monkeypatch.setattr(config_module.settings, "static_dir", "")
    monkeypatch.setattr(config_module.settings, "whisper_base_url", "")
    monkeypatch.setattr(config_module.settings, "ytdlp_cookies_path", str(tmp_path / "cookies.txt"))

    app = create_app()
    try:
        with TestClient(app) as client:
            # Default settings report Whisper unconfigured and no cookies file
            r_get = client.get("/api/settings")
            assert r_get.status_code == 200
            body = r_get.json()
            assert body["whisper_base_url"] == ""
            assert body["cookies_file_present"] is False

            # Reject blocked IP for Whisper URL
            assert (
                client.put("/api/settings", json={"whisper_base_url": "http://169.254.169.254:8001"}).status_code
                == 422
            )

            # Save valid Whisper URL & model
            r_put = client.put(
                "/api/settings",
                json={
                    "whisper_base_url": "http://192.168.1.50:8001/",
                    "whisper_model": "Systran/faster-whisper-medium",
                },
            )
            assert r_put.status_code == 200
            assert r_put.json()["whisper_base_url"] == "http://192.168.1.50:8001"
            assert r_put.json()["whisper_model"] == "Systran/faster-whisper-medium"

            # Clearing Whisper URL back to empty string disables it
            r_clear = client.put("/api/settings", json={"whisper_base_url": ""})
            assert r_clear.status_code == 200
            assert r_clear.json()["whisper_base_url"] == ""

            # Test /api/settings/whisper/test with mocked check_connection
            async def fake_check(url: str):
                return True, ["Systran/faster-whisper-small"], None

            monkeypatch.setattr(whisper_client, "check_connection", fake_check)
            r_test = client.get(
                "/api/settings/whisper/test",
                params={"base_url": "http://192.168.1.50:8001"},
            )
            assert r_test.status_code == 200
            assert r_test.json()["reachable"] is True

            # Verify /api/ingest/parse routes Instagram Reel URL to social_extractor
            async def fake_social_extract(url: str, **kwargs):
                return social_extractor.SocialExtractionResult(
                    text="Title: Crispy Tofu\n\nCaption:\nPress tofu...\n\nSpoken Audio Transcript:\nFry 10 min.",
                    extraction_method="social_caption+whisper",
                    caption="Press tofu...",
                    transcript="Fry 10 min.",
                    title="Crispy Tofu",
                    uploader="Chef",
                    used_whisper=True,
                )

            async def fake_ollama_parse(**kwargs):
                return RecipeData(
                    title="Crispy Tofu",
                    ingredients=[{"item": "firm tofu", "amount": "14", "unit": "oz"}],
                    steps=[{"text": "Press and pan-fry tofu until crisp.", "timer_minutes": 10}],
                )

            monkeypatch.setattr(social_extractor, "extract_social_recipe_text", fake_social_extract)
            monkeypatch.setattr(ollama_client, "chat_structured", fake_ollama_parse)

            r_ingest = client.post(
                "/api/ingest/parse",
                json={
                    "url": "https://www.instagram.com/reel/C8tofu/",
                    "transcribe_mode": "auto",
                },
            )
            assert r_ingest.status_code == 200
            parsed = r_ingest.json()
            assert parsed["source_type"] == "url"
            assert parsed["extraction_method"] == "social_caption+whisper+ollama"
            assert parsed["data"]["title"] == "Crispy Tofu"
    finally:
        test_engine.dispose()
