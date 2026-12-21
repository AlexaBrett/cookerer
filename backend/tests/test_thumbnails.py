from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

import app.db as db_module
from app.db import init_db, make_engine
from app.main import create_app
from app.schemas import IngredientItem, RecipeData, StepItem
from app.services import image_store, llm_client, mode_parity, safe_http, scraper, social_extractor


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_file = tmp_path / "test_thumbnails.db"
    test_engine = make_engine(str(db_file))
    TestSessionLocal = sessionmaker(
        bind=test_engine, autoflush=False, autocommit=False, expire_on_commit=False
    )
    init_db(test_engine)

    monkeypatch.setattr(db_module, "engine", test_engine)
    monkeypatch.setattr(db_module, "SessionLocal", TestSessionLocal)

    app = create_app()

    def override_get_db():
        db = TestSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[db_module.get_db] = override_get_db
    try:
        with TestClient(app) as tc:
            yield tc
    finally:
        test_engine.dispose()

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
    _text, node, img_url = scraper._parse_html_content_with_image(
        html_jsonld, "https://recipes.example.com/posts/tomato-soup"
    )
    assert node is not None
    assert img_url == "https://recipes.example.com/img/hero.jpg"

    html_og = """
    <html><head>
      <meta property="og:image" content="/photos/pasta.webp" />
    </head><body><p>A long recipe paragraph that has plenty of readable text for fallback extraction so it passes the minimum character check cleanly.</p></body></html>
    """
    _text2, node2, img_url2 = scraper._parse_html_content_with_image(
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


def test_download_and_store_image_blocks_ssrf_and_rejects_oversize(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(image_store, "get_images_dir", lambda *, create=True: tmp_path)

    # Private / loopback addresses must be blocked
    with pytest.raises(ValueError, match="blocked"):
        asyncio.run(
            image_store.download_and_store_image(
                "http://127.0.0.1/secret.jpg", raise_on_error=True
            )
        )

    # Oversize image rejected
    async def fake_pin(url: str):
        return url, ["https://93.184.216.34/big.jpg"], "cdn.example.com", "cdn.example.com"

    monkeypatch.setattr(safe_http, "resolve_and_pin_public_url", fake_pin)
    monkeypatch.setattr(image_store, "MAX_IMAGE_BYTES", 64)

    transport = httpx.MockTransport(
        lambda req: httpx.Response(200, content=SAMPLE_JPEG + b"\x00" * 100)
    )
    with pytest.raises(ValueError, match="5 MB"):
        asyncio.run(
            image_store.download_and_store_image(
                "https://cdn.example.com/big.jpg", transport=transport, raise_on_error=True
            )
        )

    # SVG payload rejected even with image URL extension
    svg_transport = httpx.MockTransport(
        lambda req: httpx.Response(200, content=b"<svg xmlns='http://www.w3.org/2000/svg'></svg>")
    )
    with pytest.raises(ValueError, match="supported image format"):
        asyncio.run(
            image_store.download_and_store_image(
                "https://cdn.example.com/pic.jpg", transport=svg_transport, raise_on_error=True
            )
        )

    # Non-standard port rejected
    with pytest.raises(ValueError, match="80 or 443"):
        asyncio.run(
            image_store.download_and_store_image(
                "https://cdn.example.com:8443/pic.jpg", raise_on_error=True
            )
        )


def test_download_image_redirect_ssrf_and_referer_hygiene(tmp_path: Path, monkeypatch):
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

    fname = asyncio.run(
        image_store.download_and_store_image(
            "https://cdn.example.com/start.jpg",
            referer="https://alice:pw@blog.example.com/recipe",
            transport=httpx.MockTransport(handle_redirect),
            raise_on_error=True,
        )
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
        asyncio.run(
            image_store.download_and_store_image(
                "https://cdn.example.com/start.jpg",
                transport=httpx.MockTransport(redirect_to_loopback),
                raise_on_error=True,
            )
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
    init_db(eng)

    conn = sqlite3.connect(db_file)
    cols = {row[1] for row in conn.execute("PRAGMA table_info(recipes)").fetchall()}
    conn.close()
    assert "image_path" in cols


def test_thumbnail_end_to_end_ingest_serve_refresh_and_cleanup(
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

    async def fake_fetch_image_url_from_page(url: str, transport=None):
        return "https://cdn.example.com/lemon-pasta-v2.png"

    stored_payloads = iter([SAMPLE_JPEG, SAMPLE_PNG])

    async def fake_download_and_store(image_url: str, *, referer=None, transport=None, raise_on_error=False):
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
    monkeypatch.setattr(scraper, "fetch_image_url_from_page", fake_fetch_image_url_from_page)
    monkeypatch.setattr(image_store, "download_and_store_image", fake_download_and_store)
    monkeypatch.setattr(llm_client, "chat_structured", fake_chat_structured)
    monkeypatch.setattr(mode_parity, "verify_and_reconcile_modes", fake_verify)

    # 1) URL ingest grabs and stores thumbnail
    r_parse = client.post(
        "/api/ingest/parse",
        json={"url": "https://recipes.example.com/lemon-pasta"},
    )
    assert r_parse.status_code == 200
    parse_body = r_parse.json()
    first_file = parse_body["image_filename"]
    assert first_file == f"{'a' * 31}1.jpg"
    assert parse_body["image_url"] == f"/api/images/{first_file}"
    assert (img_dir / first_file).is_file()

    # 2) Image endpoint serves cached file with nosniff and blocks path traversal
    r_img = client.get(parse_body["image_url"])
    assert r_img.status_code == 200
    assert r_img.content == SAMPLE_JPEG
    assert r_img.headers["content-type"].startswith("image/jpeg")
    assert r_img.headers["x-content-type-options"] == "nosniff"
    assert "default-src 'none'" in r_img.headers["content-security-policy"]
    assert client.get("/api/images/not-a-valid-file.jpg").status_code == 404

    # 3) Create recipe persists thumbnail and exposes image_url in list & detail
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

    r_list = client.get("/api/recipes")
    assert r_list.status_code == 200
    assert r_list.json()[0]["image_url"] == f"/api/images/{first_file}"

    # 4) Refresh thumbnail replaces image and cleans up the previous file
    r_refresh = client.post(f"/api/recipes/{recipe_id}/thumbnail/fetch", json={})
    assert r_refresh.status_code == 200
    second_file = f"{'a' * 31}2.png"
    assert r_refresh.json()["image_url"] == f"/api/images/{second_file}"
    assert (img_dir / second_file).is_file()
    assert not (img_dir / first_file).exists()

    # 5) Delete thumbnail clears image_url and removes file
    r_del_thumb = client.delete(f"/api/recipes/{recipe_id}/thumbnail")
    assert r_del_thumb.status_code == 200
    assert r_del_thumb.json()["image_url"] is None
    assert not (img_dir / second_file).exists()

    # 6) Re-attach a file and verify DELETE /recipes/{id} cleans up disk image
    third_file = f"{'b' * 32}.jpg"
    (img_dir / third_file).write_bytes(SAMPLE_JPEG)
    r_create2 = client.post(
        "/api/recipes",
        json={
            "source_type": "manual",
            "source_raw": "",
            "image_filename": third_file,
            "data": parse_body["data"],
        },
    )
    assert r_create2.status_code == 201
    recipe2_id = r_create2.json()["id"]
    assert client.delete(f"/api/recipes/{recipe2_id}").status_code == 204
    assert not (img_dir / third_file).exists()

    # 7) Ingest LLM failure cleans up any already-downloaded orphan thumbnail
    orphan_file = f"{'c' * 32}.jpg"

    async def fake_download_orphan(image_url: str, *, referer=None, transport=None, raise_on_error=False):
        (img_dir / orphan_file).write_bytes(SAMPLE_JPEG)
        return orphan_file

    async def failing_llm(*, config, messages, response_model, temperature=0.1):
        await asyncio.sleep(0)
        raise llm_client.LLMError("Upstream unavailable")

    monkeypatch.setattr(image_store, "download_and_store_image", fake_download_orphan)
    monkeypatch.setattr(llm_client, "chat_structured", failing_llm)

    r_fail = client.post(
        "/api/ingest/parse",
        json={"url": "https://recipes.example.com/lemon-pasta"},
    )
    assert r_fail.status_code == 502
    assert not (img_dir / orphan_file).exists()

    # 8) Traversal image_filename on create_recipe is safely ignored, and thumbnail/fetch validates source_url & errors
    r_trav = client.post(
        "/api/recipes",
        json={
            "source_type": "manual",
            "source_raw": "",
            "image_filename": "../../etc/passwd",
            "data": parse_body["data"],
        },
    )
    assert r_trav.status_code == 201
    trav_id = r_trav.json()["id"]
    assert r_trav.json()["image_url"] is None

    # No source_url -> 400
    r_no_url = client.post(f"/api/recipes/{trav_id}/thumbnail/fetch", json={})
    assert r_no_url.status_code == 400

    # SSRF / blocked image URL -> 422
    async def fake_ssrf_download(image_url: str, *, referer=None, transport=None, raise_on_error=False):
        raise ValueError("URLs pointing to private, loopback, multicast, or internal network addresses are blocked.")

    monkeypatch.setattr(image_store, "download_and_store_image", fake_ssrf_download)
    r_ssrf = client.post(
        f"/api/recipes/{trav_id}/thumbnail/fetch",
        json={"source_url": "https://recipes.example.com/lemon-pasta"},
    )
    assert r_ssrf.status_code == 422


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

    # Reject oversize upload with 413 (both Content-Length fast-reject and chunked stream cap)
    monkeypatch.setattr(image_store, "MAX_IMAGE_BYTES", 32)
    r_big = client.post("/api/images/upload", content=SAMPLE_JPEG + b"\x00" * 50)
    assert r_big.status_code == 413

    def chunked_oversize():
        yield SAMPLE_JPEG
        yield b"\x00" * 50

    r_stream_big = client.post("/api/images/upload", content=chunked_oversize())
    assert r_stream_big.status_code == 413
    monkeypatch.setattr(image_store, "MAX_IMAGE_BYTES", 5 * 1024 * 1024)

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

    # 3) Direct image URL (non-HTML Content-Type: image/jpeg) works on both /thumbnail/fetch and /images/fetch
    async def fake_direct_image_page(url: str, transport=None):
        raise ValueError("Unsupported content type 'image/jpeg'. Expected an HTML recipe page.")

    async def fake_download_direct(image_url: str, *, referer=None, transport=None, raise_on_error=False):
        fname = f"{'d' * 32}.jpg"
        (img_dir / fname).write_bytes(SAMPLE_JPEG)
        return fname

    monkeypatch.setattr(scraper, "fetch_image_url_from_page", fake_direct_image_page)
    monkeypatch.setattr(image_store, "download_and_store_image", fake_download_direct)

    r_direct = client.post(
        f"/api/recipes/{recipe_id}/thumbnail/fetch",
        json={"source_url": "https://images.example.com/focaccia-direct"},
    )
    assert r_direct.status_code == 200
    assert r_direct.json()["image_url"] == f"/api/images/{'d' * 32}.jpg"
    assert not (img_dir / second_fname).exists()

    r_standalone_fetch = client.post(
        "/api/images/fetch",
        json={"source_url": "https://images.example.com/focaccia-direct"},
    )
    assert r_standalone_fetch.status_code == 201
    assert r_standalone_fetch.json()["image_url"] == f"/api/images/{'d' * 32}.jpg"
