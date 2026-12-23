from __future__ import annotations


def test_spa_static_serving_fallback_and_security(tmp_path, test_client_factory):
    # Create a self-contained SPA fixture (works in CI and fresh clones without frontend/dist)
    outside_secret = tmp_path / "secret.txt"
    outside_secret.write_text("DO_NOT_LEAK")

    dist_dir = tmp_path / "static"
    assets_dir = dist_dir / "assets"
    assets_dir.mkdir(parents=True)
    (dist_dir / "index.html").write_text("<!doctype html><html><title>Cookerer</title></html>")
    (dist_dir / "favicon.ico").write_bytes(b"\x00\x00\x01\x00")
    (assets_dir / "app.js").write_text("console.log('cookerer');\n" * 60)

    with test_client_factory(db_name="spa_test.db", static_dir=str(dist_dir)) as (client, _):
        r_root = client.get("/")
        assert r_root.status_code == 200
        assert "Cookerer" in r_root.text
        assert r_root.headers.get("cache-control") == "no-cache"

        # Direct /index.html also sets no-cache
        r_index = client.get("/index.html")
        assert r_index.status_code == 200
        assert r_index.headers.get("cache-control") == "no-cache"

        # Static asset serves immutable cache header and GZip compresses responses >= 500 bytes
        r_asset = client.get("/assets/app.js", headers={"Accept-Encoding": "gzip"})
        assert r_asset.status_code == 200
        assert "cookerer" in r_asset.text
        assert r_asset.headers.get("cache-control") == "public, max-age=31536000, immutable"
        assert r_asset.headers.get("content-encoding") == "gzip"

        r_fav = client.get("/favicon.ico")
        assert r_fav.status_code == 200

        # Client-side route falls back to index.html
        r_nested = client.get("/recipes/some-id")
        assert r_nested.status_code == 200
        assert "Cookerer" in r_nested.text

        # Real API route works; wrong method on real /api/* stays 405; unknown /api/* returns JSON 404
        r_live = client.get("/api/health/live")
        assert r_live.status_code == 200
        assert r_live.json() == {"status": "ok"}

        assert client.post("/api/health/live").status_code == 405
        assert client.post("/api/does-not-exist").status_code == 404

        r_missing_api = client.get("/api/does-not-exist")
        assert r_missing_api.status_code == 404
        assert r_missing_api.headers["content-type"].startswith("application/json")

        r_double_slash_api = client.get("http://testserver//api/does-not-exist")
        assert r_double_slash_api.status_code == 404

        # Encoded path traversal must never serve files outside STATIC_DIR
        r_trav = client.get("/%2e%2e/secret.txt")
        assert "DO_NOT_LEAK" not in r_trav.text

        # Null byte and ENAMETOOLONG (>255 byte segment) must not crash with 500
        r_null = client.get("/foo%00bar")
        assert r_null.status_code == 200
        assert "Cookerer" in r_null.text

        r_long = client.get("/" + ("a" * 300))
        assert r_long.status_code == 200
        assert "Cookerer" in r_long.text


def test_gzip_middleware_does_not_compress_chat_sse_stream(client, monkeypatch):
    from app.services import llm_client
    from tests.conftest import parse_sse_events, seed_recipe

    rid, vid = seed_recipe(client)

    async def fake_long_stream(*, config, messages, temperature=0.6):
        for idx in range(40):
            yield f"Detailed cooking advice chunk #{idx} with enough text to exceed the 500-byte GZip threshold. "

    monkeypatch.setattr(llm_client, "chat_stream", fake_long_stream)
    resp = client.post(
        f"/api/recipes/{rid}/chat",
        json={"version_id": vid, "message": "Give detailed tips"},
        headers={"Accept-Encoding": "gzip"},
    )
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/event-stream")
    assert "content-encoding" not in resp.headers
    assert len(resp.content) > 500
    events = parse_sse_events(resp.text)
    assert any(e["type"] == "done" for e in events)
