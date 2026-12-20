from __future__ import annotations

import asyncio
import json
import sys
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


def test_is_social_video_url_detection_and_ssrf_bypass_rejection():
    # Valid Instagram, TikTok, and YouTube Shorts URLs
    assert social_extractor.is_social_video_url("https://www.instagram.com/reel/C8abc123/")
    assert social_extractor.is_social_video_url("https://instagram.com/reels/C8abc123/")
    assert social_extractor.is_social_video_url("https://www.instagram.com/share/reel/BAcDef123/")
    assert social_extractor.is_social_video_url("https://www.instagram.com/share/BAcDef123/")
    assert social_extractor.is_social_video_url("https://www.instagram.com/chef_demo/reel/C8abc123/")
    assert social_extractor.is_social_video_url("https://www.instagram.com/chef.demo/p/C8xyz/")
    assert social_extractor.is_social_video_url("https://www.instagram.com/p/C8xyz/")
    assert social_extractor.is_social_video_url("https://vm.tiktok.com/ZM8abc/")
    assert social_extractor.is_social_video_url("https://www.tiktok.com/@chef/video/1234567890")
    assert social_extractor.is_social_video_url("https://www.youtube.com/shorts/abc123XYZ")

    # Non-social, malformed, and backslash authority-confusion SSRF URLs must return False
    assert not social_extractor.is_social_video_url("https://seriouseats.com/pasta-recipe")
    assert not social_extractor.is_social_video_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ")
    assert not social_extractor.is_social_video_url("https://evilinstagram.com/reel/abc/")
    assert not social_extractor.is_social_video_url("http://user:pass@instagram.com/reel/abc/")
    assert not social_extractor.is_social_video_url("ftp://instagram.com/reel/abc/")
    assert not social_extractor.is_social_video_url("http://169.254.169.254\\.tiktok.com/latest/meta-data/")
    assert not social_extractor.is_social_video_url("https://169.254.169.254\\.instagram.com/reel/abc/")
    assert not social_extractor.is_social_video_url("https://.instagram.com/reel/abc/")
    assert not social_extractor.is_social_video_url("https://instagram.com:99999/reel/abc/")
    assert not social_extractor.is_social_video_url("https://instagram.com:8080/reel/abc/")


def test_caption_looks_like_recipe_heuristic_handles_hashtags_and_unicode_fractions():
    rich_caption = (
        "Crispy Garlic Pasta Recipe!\n"
        "Ingredients:\n"
        "- 1 lb rigatoni\n"
        "- ½ cup Parmigiano-Reggiano\n"
        "- 2 tbsp olive oil\n"
        "Directions: Simmer the sauce for 12 minutes, then toss with pasta and serve hot."
    )
    thin_caption = "Full recipe in the video! Save this for weeknight dinner #pasta #reels"
    hashtag_spam = (
        "Watch till the end for my favorite dinner! Comment RECIPE and I'll DM you! "
        "So easy and delicious for busy nights. "
        "#recipe #ingredients #bake #roast #simmer #preheat #instructions #directions #cooking #food"
    )

    assert social_extractor.caption_looks_like_recipe(rich_caption) is True
    assert social_extractor.caption_looks_like_recipe(thin_caption) is False
    assert social_extractor.caption_looks_like_recipe(hashtag_spam) is False


@pytest.mark.asyncio
async def test_extract_social_caption_only_and_never_mode():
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

    assert len(calls) == 1
    assert "--ignore-config" in calls[0]
    assert "--skip-download" in calls[0]
    assert "--" in calls[0]
    assert res.extraction_method == "social_caption"
    assert res.used_whisper is False
    assert "3 tbsp peanut butter" in res.text

    # transcribe_mode="never" skips Whisper even on thin caption >= 40 chars
    async def thin_runner(args: list[str], _timeout: float) -> tuple[int, str, str]:
        return (
            0,
            json.dumps(
                {
                    "title": "Quick Salad",
                    "uploader": "Chef",
                    "duration": 30,
                    "description": "Toss arugula, cherry tomatoes, olive oil, and lemon juice together.",
                }
            ),
            "",
        )

    res_never = await social_extractor.extract_social_recipe_text(
        "https://www.instagram.com/reel/C8salad/",
        whisper_base_url="http://192.168.1.50:8001",
        transcribe_mode="never",
        run_cmd=thin_runner,
    )
    assert res_never.used_whisper is False
    assert res_never.extraction_method == "social_caption"

    # transcribe_mode="always" without Whisper configured must fail fast (0 yt-dlp calls)
    fail_fast_calls: list[list[str]] = []

    async def should_not_be_called(args: list[str], _timeout: float) -> tuple[int, str, str]:
        fail_fast_calls.append(args)
        return 0, "{}", ""

    with pytest.raises(ValueError, match="no transcription backend is configured"):
        await social_extractor.extract_social_recipe_text(
            "https://www.instagram.com/reel/C8salad/",
            whisper_base_url="",
            transcribe_mode="always",
            run_cmd=should_not_be_called,
        )
    assert fail_fast_calls == []


@pytest.mark.asyncio
async def test_extract_social_thin_caption_copies_cookies_uses_whisper_and_preserves_transcript(tmp_path):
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
        audio_path = Path(out_template.replace("%(ext)s", "mp3"))
        audio_path.write_bytes(b"FAKE_MP3_AUDIO_BYTES")
        created_temp_files.append(audio_path)
        return 0, "", ""

    captured_whisper: dict[str, object] = {}

    def whisper_handler(request: httpx.Request) -> httpx.Response:
        captured_whisper["url"] = str(request.url)
        return httpx.Response(
            200,
            json={"text": "Melt 3 tablespoons butter, saute 1 pound shrimp with 4 cloves garlic and lemon juice."},
            headers={"content-type": "application/json"},
        )

    res = await social_extractor.extract_social_recipe_text(
        "https://www.instagram.com/share/reel/BAcDef/",
        whisper_base_url="http://192.168.1.50:8001",
        whisper_model="Systran/faster-whisper-small",
        transcribe_mode="auto",
        cookies_path=str(cookies_file),
        run_cmd=fake_runner,
        whisper_transport=httpx.MockTransport(whisper_handler),
    )

    assert len(calls) == 2
    assert "--cookies" in calls[0]
    passed_cookie_path = calls[0][calls[0].index("--cookies") + 1]
    # Must copy cookies.txt to a temp path, never pass the mounted source file directly
    assert passed_cookie_path != str(cookies_file)
    assert not Path(passed_cookie_path).exists()
    assert captured_whisper["url"] == "http://192.168.1.50:8001/v1/audio/transcriptions"
    assert res.used_whisper is True
    assert res.extraction_method == "social_caption+whisper"
    assert "Spoken Audio Transcript:" in res.text
    assert "1 pound shrimp" in res.text
    assert created_temp_files and not created_temp_files[0].exists()

    # Oversized caption (> MAX_SOCIAL_TEXT_CHARS) must be capped so Whisper transcript is preserved
    huge_caption = ("Story time before the recipe! " * 650).strip()
    assert len(huge_caption) > social_extractor.MAX_SOCIAL_TEXT_CHARS

    async def huge_caption_runner(args: list[str], _timeout: float) -> tuple[int, str, str]:
        if "--skip-download" in args:
            return (
                0,
                json.dumps(
                    {
                        "title": "Long Story Reel",
                        "uploader": "Chef",
                        "duration": 50,
                        "description": huge_caption,
                    }
                ),
                "",
            )
        out_path = Path(args[args.index("-o") + 1].replace("%(ext)s", "mp3"))
        out_path.write_bytes(b"FAKE_AUDIO")
        return 0, "", ""

    res_huge = await social_extractor.extract_social_recipe_text(
        "https://www.instagram.com/reel/C8huge/",
        whisper_base_url="http://192.168.1.50:8001",
        transcribe_mode="always",
        run_cmd=huge_caption_runner,
        whisper_transport=httpx.MockTransport(whisper_handler),
    )
    assert "1 pound shrimp" in res_huge.text
    assert len(res_huge.text) <= social_extractor.MAX_SOCIAL_TEXT_CHARS


@pytest.mark.asyncio
async def test_extract_social_max_filesize_stdout_abort_and_teaser_whisper_failure():
    # yt-dlp prints max-filesize aborts to stdout with rc=0
    async def max_size_runner(args: list[str], _timeout: float) -> tuple[int, str, str]:
        if "--skip-download" in args:
            return (
                0,
                json.dumps(
                    {
                        "title": "Big Reel",
                        "uploader": "Chef",
                        "duration": 90,
                        "description": "Full recipe in the video! Save this for weeknight dinner #pasta #reels",
                    }
                ),
                "",
            )
        return 0, "[download] File is larger than max-filesize (26214400 bytes). Aborting.", ""

    with pytest.raises(ValueError, match="25 MB"):
        await social_extractor.extract_social_recipe_text(
            "https://www.instagram.com/reel/Big123/",
            whisper_base_url="http://192.168.1.50:8001",
            transcribe_mode="auto",
            run_cmd=max_size_runner,
        )

    # Teaser caption (60+ chars, not a recipe) + Whisper 503 must raise WhisperError (not silently swallow)
    async def teaser_runner(args: list[str], _timeout: float) -> tuple[int, str, str]:
        if "--skip-download" in args:
            return (
                0,
                json.dumps(
                    {
                        "title": "Teaser Reel",
                        "uploader": "Chef",
                        "duration": 40,
                        "description": "Full recipe is explained in the video! Make sure to save this for later!",
                    }
                ),
                "",
            )
        out_path = Path(args[args.index("-o") + 1].replace("%(ext)s", "m4a"))
        out_path.write_bytes(b"AUDIO")
        return 0, "", ""

    failing_whisper = httpx.MockTransport(lambda _req: httpx.Response(503, text="GPU busy"))
    with pytest.raises(whisper_client.WhisperError, match="HTTP 503"):
        await social_extractor.extract_social_recipe_text(
            "https://www.instagram.com/reel/Teaser123/",
            whisper_base_url="http://192.168.1.50:8001",
            transcribe_mode="auto",
            run_cmd=teaser_runner,
            whisper_transport=failing_whisper,
        )


@pytest.mark.asyncio
async def test_extract_social_duration_cap_bool_nan_and_whisper_validation():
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

    # bool/NaN duration must not crash or bypass checks
    async def odd_duration_runner(args: list[str], _timeout: float) -> tuple[int, str, str]:
        return (
            0,
            json.dumps(
                {
                    "title": "Odd Duration",
                    "uploader": "Chef",
                    "duration": True,
                    "description": (
                        "Ingredients: 1 lb rigatoni pasta, 2 tbsp olive oil, 3 cloves garlic, "
                        "1 cup crushed San Marzano tomatoes, ½ cup grated parmesan, ¼ cup basil. "
                        "Directions: Boil pasta in salted water and simmer the garlic tomato sauce for 12 minutes before tossing together."
                    ),
                }
            ),
            "",
        )

    res = await social_extractor.extract_social_recipe_text(
        "https://www.instagram.com/reel/Odd123/",
        whisper_base_url="http://192.168.1.50:8001",
        transcribe_mode="auto",
        run_cmd=odd_duration_runner,
    )
    assert res.extraction_method == "social_caption"

    with pytest.raises(ValueError):
        whisper_client.validate_whisper_base_url("http://169.254.169.254:8001")
    with pytest.raises(ValueError):
        whisper_client.validate_whisper_base_url("http://169。254。169。254:8001")


@pytest.mark.asyncio
async def test_default_run_ytdlp_kills_subprocess_on_timeout_and_cancel(monkeypatch):
    monkeypatch.setattr(
        social_extractor,
        "_build_ytdlp_command",
        lambda _args: [sys.executable, "-c", "import time; time.sleep(30)"],
    )

    # Timeout cleanly kills subprocess
    with pytest.raises(ValueError, match="Timed out"):
        await social_extractor._default_run_ytdlp([], timeout=0.1)

    # Cancellation cleanly kills subprocess and propagates CancelledError
    task = asyncio.create_task(social_extractor._default_run_ytdlp([], timeout=10.0))
    await asyncio.sleep(0.1)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


@pytest.mark.asyncio
async def test_whisper_check_connection_and_transcribe_errors(tmp_path):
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

    def health_503_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/models":
            return httpx.Response(404)
        if request.url.path == "/health":
            return httpx.Response(503, text="loading")
        return httpx.Response(404)

    ok2, _, err2 = await whisper_client.check_connection(
        "http://192.168.1.50:8001", transport=httpx.MockTransport(health_503_handler)
    )
    assert ok2 is False
    assert err2 is not None and "503" in err2

    audio = tmp_path / "clip.mp3"
    audio.write_bytes(b"DATA")
    redirect_transport = httpx.MockTransport(
        lambda _req: httpx.Response(302, headers={"location": "http://169.254.169.254/"})
    )
    with pytest.raises(whisper_client.WhisperError, match="HTTP 302"):
        await whisper_client.transcribe_audio(
            "http://192.168.1.50:8001", "small", audio, transport=redirect_transport
        )


def test_api_whisper_settings_env_override_and_social_ingest_routing(tmp_path, monkeypatch):
    db_file = tmp_path / "social_api.db"
    test_engine = db_module.make_engine(str(db_file))
    TestSessionLocal = sessionmaker(bind=test_engine, autoflush=False, autocommit=False)
    db_module.init_db(test_engine)

    monkeypatch.setattr(db_module, "engine", test_engine)
    monkeypatch.setattr(db_module, "SessionLocal", TestSessionLocal)
    monkeypatch.setattr(config_module.settings, "static_dir", "")
    # Start with a NON-EMPTY env default so clearing via PUT "" truly proves DB override disables Whisper
    monkeypatch.setattr(config_module.settings, "whisper_base_url", "http://192.168.1.99:8001")
    monkeypatch.setattr(config_module.settings, "ytdlp_cookies_path", str(tmp_path / "cookies.txt"))

    app = create_app()
    try:
        with TestClient(app) as client:
            r_get = client.get("/api/settings")
            assert r_get.status_code == 200
            body = r_get.json()
            assert body["whisper_base_url"] == "http://192.168.1.99:8001"
            assert body["cookies_file_present"] is False

            assert (
                client.put("/api/settings", json={"whisper_base_url": "http://169.254.169.254:8001"}).status_code
                == 422
            )

            # Explicit empty string disables Whisper even when env default is non-empty
            r_clear = client.put("/api/settings", json={"whisper_base_url": ""})
            assert r_clear.status_code == 200
            assert r_clear.json()["whisper_base_url"] == ""
            assert client.get("/api/settings").json()["whisper_base_url"] == ""
            # Testing Whisper without a base_url when disabled returns 422
            assert client.get("/api/settings/whisper/test").status_code == 422

            # Re-enable with a different Whisper URL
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

            # Route-level tests for GET /api/settings/whisper/test (200 ok & 502 unreachable)
            async def ok_check(_url: str):
                return True, ["Systran/faster-whisper-medium"], None

            monkeypatch.setattr(whisper_client, "check_connection", ok_check)
            r_wtest = client.get("/api/settings/whisper/test")
            assert r_wtest.status_code == 200
            assert r_wtest.json()["reachable"] is True
            assert r_wtest.json()["models"] == ["Systran/faster-whisper-medium"]

            async def fail_check(_url: str):
                return False, [], "Connection refused"

            monkeypatch.setattr(whisper_client, "check_connection", fail_check)
            assert client.get("/api/settings/whisper/test").status_code == 502

            # Verify WhisperError surfaces as HTTP 502 from /api/ingest/parse
            async def failing_social_extract(url: str, **kwargs):
                raise whisper_client.WhisperError("Whisper server unreachable")

            monkeypatch.setattr(social_extractor, "extract_social_recipe_text", failing_social_extract)
            r_502 = client.post(
                "/api/ingest/parse",
                json={"url": "https://www.instagram.com/reel/C8down/", "transcribe_mode": "auto"},
            )
            assert r_502.status_code == 502

            # Verify successful social ingest routing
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
                json={"url": "https://www.instagram.com/reel/C8tofu/", "transcribe_mode": "auto"},
            )
            assert r_ingest.status_code == 200
            parsed = r_ingest.json()
            assert parsed["source_type"] == "url"
            assert parsed["extraction_method"] == "social_caption+whisper+ollama"
            assert parsed["data"]["title"] == "Crispy Tofu"
    finally:
        test_engine.dispose()


@pytest.mark.asyncio
async def test_whisper_client_v1_paths_bearer_auth_and_audio_model_filter(tmp_path):
    assert whisper_client.validate_whisper_base_url("https://api.groq.com/openai/v1/audio/transcriptions") == (
        "https://api.groq.com/openai/v1"
    )
    assert whisper_client.validate_whisper_base_url("https://api.openai.com/v1/") == "https://api.openai.com/v1"

    seen_headers: list[str] = []
    seen_paths: list[str] = []

    def groq_handler(request: httpx.Request) -> httpx.Response:
        seen_headers.append(request.headers.get("authorization", ""))
        seen_paths.append(request.url.path)
        if request.url.path == "/openai/v1/models":
            many_models = [{"id": f"llama-chat-{i}"} for i in range(12)] + [
                {"id": "whisper-large-v3-turbo"},
                {"id": "whisper-large-v3"},
            ]
            return httpx.Response(200, json={"data": many_models})
        if request.url.path == "/openai/v1/audio/transcriptions":
            return httpx.Response(200, json={"text": "Simmer the garlic for 3 minutes."})
        return httpx.Response(404)

    ok, models, err = await whisper_client.check_connection(
        "https://api.groq.com/openai/v1",
        api_key="gsk_test_key_123",
        transport=httpx.MockTransport(groq_handler),
    )
    assert ok is True
    assert err is None
    assert models == ["whisper-large-v3", "whisper-large-v3-turbo"]
    assert seen_paths[-1] == "/openai/v1/models"
    assert seen_headers[-1] == "Bearer gsk_test_key_123"

    audio = tmp_path / "reel.mp3"
    audio.write_bytes(b"FAKEAUDIO")
    transcript = await whisper_client.transcribe_audio(
        "https://api.groq.com/openai/v1",
        "whisper-large-v3-turbo",
        audio,
        api_key="gsk_test_key_123",
        transport=httpx.MockTransport(groq_handler),
    )
    assert transcript == "Simmer the garlic for 3 minutes."
    assert seen_paths[-1] == "/openai/v1/audio/transcriptions"
    assert seen_headers[-1] == "Bearer gsk_test_key_123"


def test_whisper_api_key_origin_scoping_and_openai_groq_auto_fallback(tmp_path, monkeypatch):
    from app.routers.ingest import _resolve_social_audio_config

    # Auto-fallback for OpenAI and Groq when active and no explicit Whisper URL is set
    openai_cfg = config_module.LLMConfig(
        provider="openai_compatible",
        ollama_base_url="http://localhost:11434",
        ollama_model="qwen4:32b",
        openai_base_url="https://api.openai.com/v1",
        openai_api_key="sk-openai-test",
        openai_model="gpt-4o-mini",
    )
    assert _resolve_social_audio_config(openai_cfg, "", "", "") == (
        "https://api.openai.com/v1",
        "whisper-1",
        "sk-openai-test",
        "",
    )

    groq_cfg = config_module.LLMConfig(
        provider="openai_compatible",
        ollama_base_url="http://localhost:11434",
        ollama_model="qwen4:32b",
        openai_base_url="https://api.groq.com/openai/v1",
        openai_api_key="gsk-groq-test",
        openai_model="llama-3.3-70b-versatile",
    )
    assert _resolve_social_audio_config(groq_cfg, "", "", "") == (
        "https://api.groq.com/openai/v1",
        "whisper-large-v3-turbo",
        "gsk-groq-test",
        "",
    )

    # Explicit Whisper URL overrides OpenAI/Groq auto-fallback
    assert _resolve_social_audio_config(groq_cfg, "http://192.168.1.50:8001", "small", "") == (
        "http://192.168.1.50:8001",
        "small",
        "",
        "",
    )

    # Insecure HTTP, non-standard port, non-OpenAI/Groq host, or missing key must NOT auto-fallback
    for bad_url, bad_key in (
        ("http://api.openai.com/v1", "sk-test"),
        ("https://api.openai.com:8443/v1", "sk-test"),
        ("https://openrouter.ai/api/v1", "sk-or-test"),
        ("https://api.openai.com/v1", ""),
    ):
        bad_cfg = config_module.LLMConfig(
            provider="openai_compatible",
            ollama_base_url="http://localhost:11434",
            ollama_model="qwen4:32b",
            openai_base_url=bad_url,
            openai_api_key=bad_key,
            openai_model="gpt-4o-mini",
        )
        assert _resolve_social_audio_config(bad_cfg, "", "", "") == ("", "", "", "")

    # API-level origin scoping for whisper_api_key (including env default override & clearing with empty URL)
    db_file = tmp_path / "whisper_key.db"
    test_engine = db_module.make_engine(str(db_file))
    TestSessionLocal = sessionmaker(bind=test_engine, autoflush=False, autocommit=False)
    db_module.init_db(test_engine)
    monkeypatch.setattr(db_module, "engine", test_engine)
    monkeypatch.setattr(db_module, "SessionLocal", TestSessionLocal)
    monkeypatch.setattr(config_module.settings, "static_dir", "")
    monkeypatch.setattr(config_module.settings, "whisper_api_key", "env_secret_key")

    captured: list[tuple[str, str]] = []

    async def fake_check(url: str, *, api_key: str = ""):
        captured.append((url, api_key))
        return True, ["whisper-large-v3-turbo"], None

    monkeypatch.setattr(whisper_client, "check_connection", fake_check)

    app = create_app()
    try:
        with TestClient(app) as client:
            r1 = client.put(
                "/api/settings",
                json={
                    "whisper_base_url": "https://api.groq.com/openai/v1",
                    "whisper_api_key": "gsk_secret_1",
                    "whisper_model": "whisper-large-v3-turbo",
                },
            )
            assert r1.status_code == 200
            assert r1.json()["whisper_api_key_set"] is True
            assert "gsk_secret_1" not in r1.text

            # POST test to matching origin forwards saved key; different origin does NOT
            assert client.post("/api/settings/whisper/test", json={"base_url": "https://api.groq.com/openai/v1"}).status_code == 200
            assert captured[-1] == ("https://api.groq.com/openai/v1", "gsk_secret_1")

            assert client.post("/api/settings/whisper/test", json={"base_url": "https://api.openai.com/v1"}).status_code == 200
            assert captured[-1] == ("https://api.openai.com/v1", "")

            # POST test with explicit pre-save key forwards that explicit key to the target origin
            assert (
                client.post(
                    "/api/settings/whisper/test",
                    json={"base_url": "https://api.openai.com/v1", "api_key": "sk-explicit-test"},
                ).status_code
                == 200
            )
            assert captured[-1] == ("https://api.openai.com/v1", "sk-explicit-test")

            # GET test also enforces origin-scoped key forwarding
            assert client.get("/api/settings/whisper/test?base_url=https://api.groq.com/openai/v1").status_code == 200
            assert captured[-1] == ("https://api.groq.com/openai/v1", "gsk_secret_1")
            assert client.get("/api/settings/whisper/test?base_url=https://api.openai.com/v1").status_code == 200
            assert captured[-1] == ("https://api.openai.com/v1", "")

            # End-to-end ingest forwards explicit whisper_api_key to social_extractor
            ingest_seen: list[dict] = []

            async def fake_extract(url: str, **kwargs):
                ingest_seen.append(kwargs)
                return social_extractor.SocialExtractionResult(
                    text="Title: Pasta\n\nSpoken Audio Transcript:\nBoil pasta 8 min.",
                    extraction_method="social_whisper",
                    caption="",
                    transcript="Boil pasta 8 min.",
                    title="Pasta",
                    uploader="Chef",
                    used_whisper=True,
                )

            async def fake_parse(**kwargs):
                return RecipeData(
                    title="Pasta",
                    ingredients=[{"item": "pasta", "amount": "200", "unit": "g"}],
                    steps=[{"text": "Boil pasta 8 min.", "timer_minutes": 8}],
                )

            monkeypatch.setattr(social_extractor, "extract_social_recipe_text", fake_extract)
            monkeypatch.setattr(ollama_client, "chat_structured", fake_parse)

            r_ing = client.post(
                "/api/ingest/parse",
                json={"url": "https://www.instagram.com/reel/C8key/", "transcribe_mode": "auto"},
            )
            assert r_ing.status_code == 200
            assert ingest_seen[-1]["whisper_base_url"] == "https://api.groq.com/openai/v1"
            assert ingest_seen[-1]["whisper_api_key"] == "gsk_secret_1"

            # Disabling custom transcription via whisper_base_url="" ALWAYS clears key even if env default or payload key is set
            r_disable = client.put(
                "/api/settings",
                json={"whisper_base_url": "", "whisper_api_key": "should_not_persist"},
            )
            assert r_disable.status_code == 200
            assert r_disable.json()["whisper_base_url"] == ""
            assert r_disable.json()["whisper_api_key_set"] is False

            # Changing whisper_base_url origin without a new key clears saved key
            assert (
                client.put(
                    "/api/settings",
                    json={"whisper_base_url": "https://api.groq.com/openai/v1", "whisper_api_key": "gsk_secret_2"},
                ).json()["whisper_api_key_set"]
                is True
            )
            r2 = client.put("/api/settings", json={"whisper_base_url": "https://api.openai.com/v1"})
            assert r2.status_code == 200
            assert r2.json()["whisper_api_key_set"] is False
    finally:
        test_engine.dispose()
