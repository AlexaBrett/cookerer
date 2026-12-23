from __future__ import annotations

import asyncio
import os
import sqlite3
import time
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

import app.db as db_module
from app.db import init_db, make_engine
from app.schemas import IngredientItem, RecipeData, StepItem
from app.services import image_store, ingest_service, llm_client, mode_parity, safe_http, scraper, social_extractor
from app.services.safe_http import UnsupportedContentTypeError
from tests.conftest import make_fake_public_resolver, seed_recipe

# Minimal valid image byte headers for magic-byte validation tests
SAMPLE_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"
SAMPLE_PNG = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01"
SAMPLE_WEBP = b"RIFF\x1a\x00\x00\x00WEBPVP8 \x0e\x00\x00\x00"
SAMPLE_GIF = b"GIF89a\x01\x00\x01\x00\x00\x00\x00;"


def test_scraper_extracts_jsonld_and_og_images():
    html_jsonld = """
    <html><head>
      <meta property="og:image" content="https://cdn.example.com/fallback-og.jpg" />
      <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "Recipe",
        "name": "Tomato Soup",
        "image": [
          {"@type": "ImageObject", "url": "/img/small.jpg", "width": 300},
          {"@type": "ImageObject", "url": "/img/hero.jpg", "width": 1200}
        ],
        "recipeIngredient": ["1 kg tomatoes"],
        "recipeInstructions": ["Simmer 20 minutes."]
      }
      </script>
    </head><body></body></html>
    """
    _text, node, img_url = scraper.parse_html_content_with_image(
        html_jsonld, "https://recipes.example.com/posts/tomato-soup"
    )
    assert node is not None
    assert img_url == "https://recipes.example.com/img/hero.jpg"

    html_og = """
    <html><head>
      <meta property="og:image" content="/photos/pasta.webp" />
    </head><body><p>A long recipe paragraph that has plenty of readable text for fallback extraction so it passes the minimum character check cleanly.</p></body></html>
    """
    _text2, node2, img_url2 = scraper.parse_html_content_with_image(
        html_og, "https://blog.example.com/pasta"
    )
    assert node2 is None
    assert img_url2 == "https://blog.example.com/photos/pasta.webp"


def test_social_extractor_picks_thumbnail_url():
    assert (
        social_extractor._pick_thumbnail_url(
            {"thumbnail": "https://scontent.cdninstagram.com/thumb.jpg"}
        )
        == "https://scontent.cdninstagram.com/thumb.jpg"
    )
    assert (
        social_extractor._pick_thumbnail_url(
            {
                "thumbnails": [
                    {"url": "https://cdn.example.com/lo.jpg", "width": 320},
                    {"url": "https://cdn.example.com/hi.jpg", "width": 1080},
                ]
            }
        )
        == "https://cdn.example.com/hi.jpg"
    )
    assert social_extractor._pick_thumbnail_url({"thumbnail": "javascript:alert(1)"}) is None


def test_detect_image_extension_rejects_svg_and_html():
    assert image_store.detect_image_extension(SAMPLE_JPEG) == "jpg"
    assert image_store.detect_image_extension(SAMPLE_PNG) == "png"
    assert image_store.detect_image_extension(SAMPLE_WEBP) == "webp"
    assert image_store.detect_image_extension(SAMPLE_GIF) == "gif"
    assert image_store.detect_image_extension(b"<svg xmlns='http://www.w3.org/2000/svg'></svg>") is None
    assert image_store.detect_image_extension(b"<html><body>not an image</body></html>") is None


@pytest.mark.asyncio
async def test_download_and_store_image_blocks_ssrf_and_rejects_oversize(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(image_store, "get_images_dir", lambda *, create=True: tmp_path)

    # Private / loopback addresses must be blocked
    with pytest.raises(ValueError, match="blocked"):
        await image_store.download_and_store_image("http://127.0.0.1/secret.jpg")

    # Oversize image rejected
    monkeypatch.setattr(
        safe_http,
        "resolve_and_pin_public_url",
        make_fake_public_resolver("cdn.example.com", pinned_url="https://93.184.216.34/big.jpg"),
    )
    monkeypatch.setattr(image_store, "MAX_IMAGE_BYTES", 64)

    transport = httpx.MockTransport(
        lambda req: httpx.Response(200, content=SAMPLE_JPEG + b"\x00" * 100)
    )
    with pytest.raises(ValueError, match="5 MB"):
        await image_store.download_and_store_image("https://cdn.example.com/big.jpg", transport=transport)

    # SVG payload rejected even with image URL extension
    svg_transport = httpx.MockTransport(
        lambda req: httpx.Response(200, content=b"<svg xmlns='http://www.w3.org/2000/svg'></svg>")
    )
    with pytest.raises(ValueError, match="supported image format"):
        await image_store.download_and_store_image("https://cdn.example.com/pic.jpg", transport=svg_transport)

    # Non-standard port rejected
    with pytest.raises(ValueError, match="80 or 443"):
        await image_store.download_and_store_image("https://cdn.example.com:8443/pic.jpg")


@pytest.mark.asyncio
async def test_download_image_redirect_ssrf_and_referer_hygiene(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(image_store, "get_images_dir", lambda *, create=True: tmp_path)

    # 1) Referer strips embedded credentials and suppresses HTTPS -> HTTP downgrade
    assert (
        image_store._safe_referer_origin(
            "https://user:secret@blog.example.com/post?a=1", "https://cdn.example.com/img.jpg"
        )
        == "https://blog.example.com/"
    )
    assert (
        image_store._safe_referer_origin(
            "https://blog.example.com/post", "http://cdn.example.com/img.jpg"
        )
        is None
    )

    # 2) Redirect strips Referer and cookies, and Accept does not advertise AVIF
    seen_headers: list[dict[str, str]] = []

    async def fake_pin(url: str):
        if "127.0.0.1" in url:
            raise ValueError("URLs pointing to private, loopback, multicast, or internal network addresses are blocked.")
        if "hop2.example.com" in url:
            return url, ["https://93.184.216.35/final.jpg"], "hop2.example.com", "hop2.example.com"
        return url, ["https://93.184.216.34/start.jpg"], "cdn.example.com", "cdn.example.com"

    monkeypatch.setattr(safe_http, "resolve_and_pin_public_url", fake_pin)

    def handle_redirect(req: httpx.Request) -> httpx.Response:
        seen_headers.append({k.lower(): v for k, v in req.headers.items()})
        if req.headers.get("host") == "cdn.example.com":
            return httpx.Response(
                302,
                headers={
                    "Location": "https://hop2.example.com/final.jpg",
                    "Set-Cookie": "session=secret",
                },
            )
        return httpx.Response(200, content=SAMPLE_JPEG)

    fname = await image_store.download_and_store_image(
        "https://cdn.example.com/start.jpg",
        referer="https://alice:pw@blog.example.com/recipe",
        transport=httpx.MockTransport(handle_redirect),
    )
    assert fname is not None and fname.endswith(".jpg")
    assert len(seen_headers) == 2
    assert "image/avif" not in seen_headers[0]["accept"]
    assert seen_headers[0].get("referer") == "https://blog.example.com/"
    assert "alice" not in seen_headers[0].get("referer", "")
    assert "referer" not in seen_headers[1]
    assert "cookie" not in seen_headers[1]

    # 3) Redirect to loopback IP is blocked
    def redirect_to_loopback(req: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"Location": "http://127.0.0.1/admin.jpg"})

    with pytest.raises(ValueError, match="blocked"):
        await image_store.download_and_store_image(
            "https://cdn.example.com/start.jpg",
            transport=httpx.MockTransport(redirect_to_loopback),
        )


def test_init_db_migrates_legacy_recipes_table_adding_image_path(tmp_path: Path):
    db_file = tmp_path / "legacy.db"
    conn = sqlite3.connect(db_file)
    conn.execute(
        """
        CREATE TABLE recipes (
            id VARCHAR(36) PRIMARY KEY,
            title VARCHAR(255) NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            source_url TEXT,
            source_type VARCHAR(32) NOT NULL DEFAULT 'paste',
            source_raw TEXT NOT NULL DEFAULT '',
            current_version_id VARCHAR(36),
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL
        )
        """
    )
    conn.commit()
    conn.close()

    eng = make_engine(str(db_file))
    try:
        init_db(eng)
    finally:
        eng.dispose()

    conn = sqlite3.connect(db_file)
    cols = {row[1] for row in conn.execute("PRAGMA table_info(recipes)").fetchall()}
    conn.close()
    assert "image_path" in cols


def test_thumbnail_ingest_serve_refresh_and_delete_lifecycle(
    client: TestClient, tmp_path: Path, monkeypatch
):
    img_dir = tmp_path / "images"
    img_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(image_store, "get_images_dir", lambda *, create=True: img_dir)

    async def fake_fetch_url_with_image(url: str, transport=None):
        return (
            "Title: Lemon Pasta\nIngredients:\n- 200 g pasta\nInstructions:\n1. Boil 10 min.",
            None,
            "https://cdn.example.com/lemon-pasta.jpg",
        )

    async def fake_fetch_public_bytes(url: str, **kwargs):
        return (
            b'<html><head><meta property="og:image" content="https://cdn.example.com/lemon-pasta-v2.png"></head></html>',
            url,
            "utf-8",
        )

    stored_payloads = iter([SAMPLE_JPEG, SAMPLE_PNG])

    async def fake_download_and_store(image_url: str, *, referer=None, transport=None):
        raw = next(stored_payloads)
        ext = image_store.detect_image_extension(raw)
        assert ext is not None
        fname = f"{'a' * 31}{'1' if ext == 'jpg' else '2'}.{ext}"
        (img_dir / fname).write_bytes(raw)
        return fname

    async def fake_chat_structured(*, config, messages, response_model, temperature=0.1):
        return RecipeData(
            title="Lemon Pasta",
            description="Bright weeknight pasta.",
            servings="2",
            ingredients=[IngredientItem(id="", item="pasta", amount="200", unit="g")],
            steps=[StepItem(id="", text="Boil pasta for 10 min.", timer_minutes=10)],
            cookbook_steps=[StepItem(id="", text="Boil pasta for 10 min.", timer_minutes=10)],
        )

    async def fake_verify(cfg, data, **kwargs):
        return data, True, []

    monkeypatch.setattr(scraper, "fetch_url_with_image", fake_fetch_url_with_image)
    monkeypatch.setattr(safe_http, "fetch_public_bytes", fake_fetch_public_bytes)
    monkeypatch.setattr(image_store, "download_and_store_image", fake_download_and_store)
    monkeypatch.setattr(llm_client, "chat_structured", fake_chat_structured)
    monkeypatch.setattr(mode_parity, "verify_and_reconcile_modes", fake_verify)

    # URL ingest grabs and stores thumbnail
    r_parse = client.post("/api/ingest/parse", json={"url": "https://recipes.example.com/lemon-pasta"})
    assert r_parse.status_code == 200
    parse_body = r_parse.json()
    first_file = parse_body["image_filename"]
    assert first_file == f"{'a' * 31}1.jpg"
    assert parse_body["image_url"] == f"/api/images/{first_file}"
    assert (img_dir / first_file).is_file()

    # Image endpoint serves cached file with nosniff and blocks path traversal
    r_img = client.get(parse_body["image_url"])
    assert r_img.status_code == 200
    assert r_img.content == SAMPLE_JPEG
    assert r_img.headers["content-type"].startswith("image/jpeg")
    assert r_img.headers["x-content-type-options"] == "nosniff"
    assert "default-src 'none'" in r_img.headers["content-security-policy"]
    assert client.get("/api/images/not-a-valid-file.jpg").status_code == 404

    # Create recipe persists thumbnail and exposes image_url in list & detail
    r_create = client.post(
        "/api/recipes",
        json={
            "source_type": "url",
            "source_url": parse_body["source_url"],
            "source_raw": parse_body["source_raw"],
            "image_filename": first_file,
            "label": "Original",
            "data": parse_body["data"],
        },
    )
    assert r_create.status_code == 201
    recipe_id = r_create.json()["id"]
    assert r_create.json()["image_url"] == f"/api/images/{first_file}"
    assert client.get("/api/recipes").json()[0]["image_url"] == f"/api/images/{first_file}"

    # Refresh thumbnail replaces image and cleans up previous file
    r_refresh = client.post(f"/api/recipes/{recipe_id}/thumbnail/fetch", json={})
    assert r_refresh.status_code == 200
    second_file = f"{'a' * 31}2.png"
    assert r_refresh.json()["image_url"] == f"/api/images/{second_file}"
    assert (img_dir / second_file).is_file()
    assert not (img_dir / first_file).exists()

    # Delete thumbnail clears image_url and removes file
    r_del_thumb = client.delete(f"/api/recipes/{recipe_id}/thumbnail")
    assert r_del_thumb.status_code == 200
    assert r_del_thumb.json()["image_url"] is None
    assert not (img_dir / second_file).exists()

    # Re-attach a file and verify DELETE /recipes/{id} cleans up disk image
    third_file = f"{'b' * 32}.jpg"
    (img_dir / third_file).write_bytes(SAMPLE_JPEG)
    r_create2 = client.post(
        "/api/recipes",
        json={"source_type": "manual", "source_raw": "", "image_filename": third_file, "data": parse_body["data"]},
    )
    assert r_create2.status_code == 201
    assert client.delete(f"/api/recipes/{r_create2.json()['id']}").status_code == 204
    assert not (img_dir / third_file).exists()


def test_ingest_llm_failure_cleans_up_orphan_thumbnail(client: TestClient, tmp_path: Path, monkeypatch):
    img_dir = tmp_path / "images"
    img_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(image_store, "get_images_dir", lambda *, create=True: img_dir)

    async def fake_fetch_url_with_image(url: str, transport=None):
        return "Title: Lemon Pasta\nIngredients:\n- 200 g pasta", None, "https://cdn.example.com/lemon-pasta.jpg"

    orphan_file = f"{'c' * 32}.jpg"
    thumb_task_done = asyncio.Event()
    real_best_effort = ingest_service._fetch_thumbnail_best_effort

    async def tracked_best_effort(*args, **kwargs):
        try:
            return await real_best_effort(*args, **kwargs)
        finally:
            thumb_task_done.set()

    async def fake_download_orphan(image_url: str, *, referer=None, transport=None):
        (img_dir / orphan_file).write_bytes(SAMPLE_JPEG)
        return orphan_file

    async def failing_llm(*, config, messages, response_model, temperature=0.1):
        await asyncio.wait_for(thumb_task_done.wait(), timeout=2.0)
        raise llm_client.LLMError("Upstream unavailable")

    monkeypatch.setattr(scraper, "fetch_url_with_image", fake_fetch_url_with_image)
    monkeypatch.setattr(ingest_service, "_fetch_thumbnail_best_effort", tracked_best_effort)
    monkeypatch.setattr(image_store, "download_and_store_image", fake_download_orphan)
    monkeypatch.setattr(llm_client, "chat_structured", failing_llm)

    r_fail = client.post("/api/ingest/parse", json={"url": "https://recipes.example.com/lemon-pasta"})
    assert r_fail.status_code == 502
    assert thumb_task_done.is_set()
    assert not (img_dir / orphan_file).exists()


def test_thumbnail_traversal_and_fetch_validation_errors(client: TestClient, monkeypatch):
    sample_data = {
        "title": "Lemon Pasta",
        "ingredients": [{"id": "", "item": "pasta", "amount": "200", "unit": "g"}],
        "steps": [{"id": "", "text": "Boil pasta."}],
    }
    r_trav = client.post(
        "/api/recipes",
        json={"source_type": "manual", "source_raw": "", "image_filename": "../../etc/passwd", "data": sample_data},
    )
    assert r_trav.status_code == 201
    trav_id = r_trav.json()["id"]
    assert r_trav.json()["image_url"] is None

    # No source_url -> 400
    assert client.post(f"/api/recipes/{trav_id}/thumbnail/fetch", json={}).status_code == 400

    # SSRF / blocked image URL -> 422
    async def fake_fetch_html(url: str, **kwargs):
        return (
            b'<html><head><meta property="og:image" content="https://cdn.example.com/lemon-pasta.jpg"></head></html>',
            url,
            "utf-8",
        )

    async def fake_ssrf_download(image_url: str, *, referer=None, transport=None):
        raise ValueError("URLs pointing to private, loopback, multicast, or internal network addresses are blocked.")

    monkeypatch.setattr(safe_http, "fetch_public_bytes", fake_fetch_html)
    monkeypatch.setattr(image_store, "download_and_store_image", fake_ssrf_download)
    r_ssrf = client.post(
        f"/api/recipes/{trav_id}/thumbnail/fetch",
        json={"source_url": "https://recipes.example.com/lemon-pasta"},
    )
    assert r_ssrf.status_code == 422


def test_photo_upload_rejects_oversize_content_length_and_chunked_stream(
    client: TestClient, tmp_path: Path, monkeypatch
):
    img_dir = tmp_path / "images"
    img_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(image_store, "get_images_dir", lambda *, create=True: img_dir)
    monkeypatch.setattr(image_store, "MAX_IMAGE_BYTES", 32)

    assert client.post("/api/images/upload", content=SAMPLE_JPEG + b"\x00" * 50).status_code == 413

    def chunked_oversize():
        yield SAMPLE_JPEG
        yield b"\x00" * 50

    assert client.post("/api/images/upload", content=chunked_oversize()).status_code == 413


def test_photo_upload_and_direct_image_url_endpoints(
    client: TestClient, tmp_path: Path, monkeypatch
):
    img_dir = tmp_path / "images"
    img_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(image_store, "get_images_dir", lambda *, create=True: img_dir)

    # 1) Standalone image upload before saving a recipe
    r_up = client.post(
        "/api/images/upload",
        content=SAMPLE_WEBP,
        headers={"Content-Type": "image/webp"},
    )
    assert r_up.status_code == 201
    up_body = r_up.json()
    first_fname = up_body["image_filename"]
    assert first_fname.endswith(".webp")
    assert up_body["image_url"] == f"/api/images/{first_fname}"
    assert (img_dir / first_fname).is_file()

    # Reject SVG and empty uploads on standalone upload
    r_svg = client.post(
        "/api/images/upload",
        content=b"<svg xmlns='http://www.w3.org/2000/svg'></svg>",
        headers={"Content-Type": "image/svg+xml"},
    )
    assert r_svg.status_code == 422
    assert client.post("/api/images/upload", content=b"").status_code == 422

    # Standalone fetch validation: missing URL -> 400
    assert client.post("/api/images/fetch", json={}).status_code == 400

    # 2) Create manual recipe using standalone uploaded photo, then replace via recipe upload
    r_create = client.post(
        "/api/recipes",
        json={
            "source_type": "manual",
            "source_raw": "",
            "image_filename": first_fname,
            "data": {
                "title": "Homemade Focaccia",
                "ingredients": [{"id": "", "item": "flour", "amount": "500", "unit": "g"}],
                "steps": [{"id": "", "text": "Bake until golden."}],
            },
        },
    )
    assert r_create.status_code == 201
    recipe_id = r_create.json()["id"]
    assert r_create.json()["image_url"] == f"/api/images/{first_fname}"

    r_replace = client.post(
        f"/api/recipes/{recipe_id}/thumbnail/upload",
        content=SAMPLE_PNG,
        headers={"Content-Type": "image/png"},
    )
    assert r_replace.status_code == 200
    second_url = r_replace.json()["image_url"]
    assert second_url is not None and second_url.endswith(".png")
    second_fname = second_url.rsplit("/", 1)[-1]
    assert (img_dir / second_fname).is_file()
    assert not (img_dir / first_fname).exists()

    # Unknown recipe upload returns 404 without writing to disk
    before_files = set(img_dir.iterdir())
    assert (
        client.post(
            "/api/recipes/does-not-exist/thumbnail/upload",
            content=SAMPLE_JPEG,
            headers={"Content-Type": "image/jpeg"},
        ).status_code
        == 404
    )
    assert set(img_dir.iterdir()) == before_files

    # 3) Extensionless direct image URL succeeds in a single fetch on both /thumbnail/fetch and /images/fetch
    direct_calls = 0

    async def fake_direct_image_bytes(url: str, **kwargs):
        nonlocal direct_calls
        direct_calls += 1
        return SAMPLE_JPEG, url, "utf-8"

    monkeypatch.setattr(safe_http, "fetch_public_bytes", fake_direct_image_bytes)

    r_direct = client.post(
        f"/api/recipes/{recipe_id}/thumbnail/fetch",
        json={"source_url": "https://images.example.com/focaccia-direct"},
    )
    assert r_direct.status_code == 200
    assert r_direct.json()["image_url"].endswith(".jpg")
    assert direct_calls == 1
    assert not (img_dir / second_fname).exists()

    r_standalone_fetch = client.post(
        "/api/images/fetch",
        json={"source_url": "https://images.example.com/focaccia-direct"},
    )
    assert r_standalone_fetch.status_code == 201
    assert r_standalone_fetch.json()["image_url"].endswith(".jpg")
    assert direct_calls == 2


@pytest.mark.asyncio
async def test_thumbnail_direct_wikimedia_fallback_no_double_fetch_and_prune_throttle(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    db_file = tmp_path / "img.db"
    engine = db_module.make_engine(str(db_file))
    monkeypatch.setattr(db_module, "engine", engine)
    monkeypatch.setattr(safe_http, "resolve_and_pin_public_url", make_fake_public_resolver("cdn.example.com"))
    png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32

    try:
        # 1. Direct PNG URL fetches once without HTML scrape
        seen_direct: list[str] = []

        def direct_handler(req: httpx.Request) -> httpx.Response:
            seen_direct.append(str(req.url))
            return httpx.Response(200, content=png_bytes, headers={"content-type": "image/png"})

        fname = await image_store.fetch_and_store_thumbnail_from_url(
            "https://cdn.example.com/photo.png", transport=httpx.MockTransport(direct_handler)
        )
        assert fname.endswith(".png")
        assert len(seen_direct) == 1

        # 2. HTML page ending in .jpg (e.g. Wikimedia) falls back cleanly to og:image
        def wiki_handler(req: httpx.Request) -> httpx.Response:
            if str(req.url).endswith("/real.png"):
                return httpx.Response(200, content=png_bytes, headers={"content-type": "image/png"})
            return httpx.Response(
                200,
                text='<html><head><meta property="og:image" content="https://cdn.example.com/real.png"></head></html>',
                headers={"content-type": "text/html"},
            )

        wiki_fname = await image_store.fetch_and_store_thumbnail_from_url(
            "https://cdn.example.com/wiki/File:Pasta.jpg", transport=httpx.MockTransport(wiki_handler)
        )
        assert wiki_fname.endswith(".png")

        # 3. Normal imageless HTML page is fetched ONLY ONCE (no redundant fallback download)
        seen_html: list[str] = []

        def imageless_handler(req: httpx.Request) -> httpx.Response:
            seen_html.append(str(req.url))
            return httpx.Response(200, text="<html><body>No image here</body></html>", headers={"content-type": "text/html"})

        with pytest.raises(ValueError, match="No recipe image"):
            await image_store.fetch_and_store_thumbnail_from_url(
                "https://cdn.example.com/plain-post", transport=httpx.MockTransport(imageless_handler)
            )
        assert len(seen_html) == 1

        # 3b. Extensionless URL returning raw PNG bytes with NO Content-Type header succeeds via magic-byte detection
        def headerless_png_handler(req: httpx.Request) -> httpx.Response:
            return httpx.Response(200, content=png_bytes)

        hdrless_fname = await image_store.fetch_and_store_thumbnail_from_url(
            "https://cdn.example.com/media/12345", transport=httpx.MockTransport(headerless_png_handler)
        )
        assert hdrless_fname.endswith(".png")

        # 4. Throttled orphan pruning skips within interval and runs on force=True
        orphan = image_store.get_images_dir() / ("a" * 32 + ".png")
        orphan.write_bytes(png_bytes)
        old_ts = time.time() - 7200
        os.utime(orphan, (old_ts, old_ts))

        assert image_store.maybe_prune_orphaned_images(lambda: set(), force=False, min_interval_seconds=3600) == 1
        orphan.write_bytes(png_bytes)
        os.utime(orphan, (old_ts, old_ts))
        assert image_store.maybe_prune_orphaned_images(lambda: set(), force=False, min_interval_seconds=3600) == 0
        assert image_store.maybe_prune_orphaned_images(lambda: set(), force=True, min_interval_seconds=3600) == 1
    finally:
        engine.dispose()


@pytest.mark.asyncio
async def test_unsupported_content_type_corrupt_jpg_and_best_effort_disk_oserror(
    tmp_path: Path, monkeypatch
):
    img_dir = tmp_path / "images"
    img_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(image_store, "get_images_dir", lambda *, create=True: img_dir)
    monkeypatch.setattr(safe_http, "resolve_and_pin_public_url", make_fake_public_resolver("cdn.example.com"))

    pdf_transport = httpx.MockTransport(
        lambda _req: httpx.Response(200, content=b"%PDF-1.7", headers={"content-type": "application/pdf"})
    )
    with pytest.raises(UnsupportedContentTypeError):
        await safe_http.fetch_public_bytes(
            "https://cdn.example.com/recipe.pdf",
            headers={},
            max_bytes=1024,
            allowed_content_types=("text/html", "application/xhtml+xml"),
            transport=pdf_transport,
        )

    def fail_disk(_raw: bytes, _ext: str) -> str:
        raise OSError(28, "No space left on device", "/secret/internal/data/images/tmp.jpg")

    monkeypatch.setattr(image_store, "_write_image_atomic", fail_disk)

    # download_and_store_image raises StorageError; ingest best-effort degrades cleanly to None
    jpeg_transport = httpx.MockTransport(
        lambda _req: httpx.Response(200, content=SAMPLE_JPEG, headers={"content-type": "image/jpeg"})
    )
    with pytest.raises(image_store.StorageError):
        await image_store.download_and_store_image("https://cdn.example.com/pic.jpg", transport=jpeg_transport)

    async def fail_storage(*_args, **_kwargs):
        raise image_store.StorageError("Could not save recipe image.")

    monkeypatch.setattr(image_store, "download_and_store_image", fail_storage)
    monkeypatch.setattr(image_store, "prune_orphaned_images_from_db", lambda: 0)
    assert (
        await ingest_service._fetch_thumbnail_best_effort("https://cdn.example.com/pic.jpg", None, "url")
        is None
    )

    # Corrupt direct .jpg returning invalid bytes with image/jpeg Content-Type is fetched ONLY ONCE
    corrupt_calls = 0

    def corrupt_jpg_handler(_req: httpx.Request) -> httpx.Response:
        nonlocal corrupt_calls
        corrupt_calls += 1
        return httpx.Response(200, content=b"not-real-jpeg", headers={"content-type": "image/jpeg"})

    with pytest.raises(ValueError, match="supported image format"):
        await image_store.fetch_and_store_thumbnail_from_url(
            "https://cdn.example.com/broken.jpg", transport=httpx.MockTransport(corrupt_jpg_handler)
        )
    assert corrupt_calls == 1


def test_image_route_errors_cookies_read_unicode_width_and_commit_rollback(
    client: TestClient, tmp_path: Path, monkeypatch
):
    img_dir = tmp_path / "images"
    img_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(image_store, "get_images_dir", lambda *, create=True: img_dir)

    # Unicode superscript width in JSON-LD ImageObject must not crash int()
    html_unicode_w = """
    <html><head><script type="application/ld+json">
    {"@type":"Recipe","name":"Soup","image":[{"@type":"ImageObject","url":"https://cdn.example.com/a.jpg","width":"²"}]}
    </script></head><body></body></html>
    """
    _, node, img_url = scraper.parse_html_content_with_image(html_unicode_w, "https://example.com/")
    assert node is not None and img_url == "https://cdn.example.com/a.jpg"

    def fail_disk(_raw: bytes, _ext: str) -> str:
        raise OSError(28, "No space left on device", "/secret/internal/data/images/tmp.jpg")

    with monkeypatch.context() as mp:
        mp.setattr(image_store, "_write_image_atomic", fail_disk)
        resp = client.post("/api/images/upload", content=SAMPLE_JPEG, headers={"content-type": "image/jpeg"})
        assert resp.status_code == 500
        assert "/secret/internal" not in resp.json()["detail"]

    async def missing_ytdlp(*_args, **_kwargs):
        raise social_extractor.DependencyUnavailableError("yt-dlp is not installed in the backend environment.")

    with monkeypatch.context() as mp:
        mp.setattr(social_extractor, "extract_social_thumbnail_url", missing_ytdlp)
        r_missing = client.post("/api/images/fetch", json={"source_url": "https://www.instagram.com/reel/Missing123/"})
        assert r_missing.status_code == 503

    # CookiesReadError maps to 500 on explicit /images/fetch and is suppressed in best-effort paste ingest
    async def bad_cookies(*_args, **_kwargs):
        raise social_extractor.CookiesReadError("Could not read cookies file.")

    with monkeypatch.context() as mp:
        mp.setattr(social_extractor, "extract_social_thumbnail_url", bad_cookies)
        r_cookies = client.post("/api/images/fetch", json={"source_url": "https://www.instagram.com/reel/CookieErr1/"})
        assert r_cookies.status_code == 500

    # DB commit failure during recipe thumbnail save rolls back and deletes the newly written orphan image
    rid, _ = seed_recipe(client)
    rollback_calls = 0
    real_rollback = Session.rollback

    def spy_rollback(self):
        nonlocal rollback_calls
        rollback_calls += 1
        return real_rollback(self)

    def fail_commit(self):
        raise SQLAlchemyError("disk full during commit")

    with monkeypatch.context() as mp:
        mp.setattr(Session, "commit", fail_commit)
        mp.setattr(Session, "rollback", spy_rollback)
        with pytest.raises(SQLAlchemyError):
            client.post(f"/api/recipes/{rid}/thumbnail/upload", content=SAMPLE_PNG, headers={"content-type": "image/png"})
    assert rollback_calls >= 1
    assert list(img_dir.iterdir()) == []


@pytest.mark.asyncio
async def test_best_effort_paste_thumbnail_suppresses_cookies_and_timeout_errors(monkeypatch):
    monkeypatch.setattr(image_store, "prune_orphaned_images_from_db", lambda: 0)

    async def bad_cookies(*_args, **_kwargs):
        raise social_extractor.CookiesReadError("Could not read cookies file.")

    monkeypatch.setattr(social_extractor, "extract_social_thumbnail_url", bad_cookies)
    assert await ingest_service._fetch_thumbnail_best_effort(None, "https://www.instagram.com/reel/CookieErr1/", "paste") is None

    async def slow_img(*_args, **_kwargs):
        raise image_store.ImageDownloadTimeoutError("Timed out while downloading recipe image.")

    monkeypatch.setattr(image_store, "download_and_store_image", slow_img)
    assert await ingest_service._fetch_thumbnail_best_effort("https://cdn.example.com/slow.jpg", None, "url") is None


def test_image_fetch_timeouts_return_504_and_upload_timeout_returns_408(client: TestClient, monkeypatch):
    async def raise_download_timeout(*_args, **_kwargs):
        raise image_store.ImageDownloadTimeoutError("Timed out while downloading recipe image.")

    with monkeypatch.context() as mp:
        mp.setattr(image_store, "fetch_and_store_thumbnail_from_url", raise_download_timeout)
        r_img = client.post("/api/images/fetch", json={"source_url": "https://cdn.example.com/slow.jpg"})
        assert r_img.status_code == 504

    async def raise_social_timeout(*_args, **_kwargs):
        raise social_extractor.SocialTimeoutError("Timed out while fetching social video metadata/audio.")

    with monkeypatch.context() as mp:
        mp.setattr(social_extractor, "extract_social_thumbnail_url", raise_social_timeout)
        r_soc = client.post("/api/images/fetch", json={"source_url": "https://www.instagram.com/reel/SlowReel123/"})
        assert r_soc.status_code == 504

    async def raise_upload_timeout(_chunks, _content_length=None):
        raise TimeoutError("Timed out while uploading photo.")

    with monkeypatch.context() as mp:
        mp.setattr(image_store, "read_limited_upload_bytes", raise_upload_timeout)
        r_up = client.post("/api/images/upload", content=SAMPLE_JPEG, headers={"content-type": "image/jpeg"})
        assert r_up.status_code == 408


@pytest.mark.asyncio
async def test_image_download_content_type_fast_reject_image_jpg_and_timeout_mapping(tmp_path: Path, monkeypatch):
    img_dir = tmp_path / "images"
    img_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(image_store, "get_images_dir", lambda *, create=True: img_dir)
    monkeypatch.setattr(safe_http, "resolve_and_pin_public_url", make_fake_public_resolver("cdn.example.com"))

    # Per-request httpx.ReadTimeout maps to ImageDownloadTimeoutError (not ValueError 422)
    def timeout_handler(_req: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("upstream stalled")

    with pytest.raises(image_store.ImageDownloadTimeoutError):
        await image_store.download_and_store_image(
            "https://cdn.example.com/stalled.jpg", transport=httpx.MockTransport(timeout_handler)
        )

    # Non-standard image/jpg Content-Type is accepted on both direct fetch and download_and_store_image
    jpg_transport = httpx.MockTransport(
        lambda _req: httpx.Response(200, content=SAMPLE_JPEG, headers={"content-type": "image/jpg"})
    )
    fname = await image_store.fetch_and_store_thumbnail_from_url("https://cdn.example.com/photo", transport=jpg_transport)
    assert fname.endswith(".jpg")

    # download_and_store_image rejects text/html via Content-Type before streaming body bytes
    body_read = False

    class _NeverReadStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            nonlocal body_read
            body_read = True
            yield b"<html>not an image</html>"

    html_transport = httpx.MockTransport(
        lambda _req: httpx.Response(200, stream=_NeverReadStream(), headers={"content-type": "text/html"})
    )
    with pytest.raises(ValueError, match="Unsupported content type"):
        await image_store.download_and_store_image("https://cdn.example.com/fake.jpg", transport=html_transport)
    assert body_read is False


def test_prune_orphaned_images_propagates_directory_oserror_to_maybe_prune(tmp_path: Path, monkeypatch):
    img_dir = tmp_path / "images"
    img_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(image_store, "get_images_dir", lambda *, create=True: img_dir)
    monkeypatch.setattr(image_store, "_LAST_PRUNE_MONOTONIC", 0.0)

    real_iterdir = Path.iterdir

    def fail_iterdir(self: Path):
        if self == img_dir:
            raise PermissionError("EACCES on images dir")
        return real_iterdir(self)

    monkeypatch.setattr(Path, "iterdir", fail_iterdir)
    with pytest.raises(PermissionError):
        image_store.prune_orphaned_images(set())

    # maybe_prune_orphaned_images catches the propagated OSError and does NOT arm the 1-hour cooldown
    assert image_store.maybe_prune_orphaned_images(lambda: set()) == 0
    assert image_store._LAST_PRUNE_MONOTONIC == 0.0

    # Per-file unlink OSError is skipped while other orphans are still pruned
    monkeypatch.setattr(Path, "iterdir", real_iterdir)
    locked = img_dir / ("a" * 32 + ".jpg")
    removable = img_dir / ("b" * 32 + ".jpg")
    locked.write_bytes(SAMPLE_JPEG)
    removable.write_bytes(SAMPLE_JPEG)
    real_unlink = Path.unlink

    def fail_one_unlink(self: Path, missing_ok: bool = False):
        if self == locked:
            raise PermissionError("busy file")
        return real_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", fail_one_unlink)
    assert image_store.prune_orphaned_images(set(), max_age_seconds=-10) == 1
    assert locked.exists()
    assert not removable.exists()
