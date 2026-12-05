from __future__ import annotations

from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from app import config as config_module
from app import db as db_module
from app.main import create_app


def test_spa_static_serving_fallback_and_security(tmp_path, monkeypatch):
    # Create a self-contained SPA fixture (works in CI and fresh clones without frontend/dist)
    outside_secret = tmp_path / "secret.txt"
    outside_secret.write_text("DO_NOT_LEAK")

    dist_dir = tmp_path / "static"
    assets_dir = dist_dir / "assets"
    assets_dir.mkdir(parents=True)
    (dist_dir / "index.html").write_text("<!doctype html><html><title>Cookerer</title></html>")
    (dist_dir / "favicon.ico").write_bytes(b"\x00\x00\x01\x00")
    (assets_dir / "app.js").write_text("console.log('cookerer');")

    test_engine = db_module.make_engine(str(tmp_path / "spa_test.db"))
    TestSessionLocal = sessionmaker(
        bind=test_engine, autoflush=False, autocommit=False, expire_on_commit=False
    )
    db_module.init_db(test_engine)

    monkeypatch.setattr(db_module, "engine", test_engine)
    monkeypatch.setattr(db_module, "SessionLocal", TestSessionLocal)
    monkeypatch.setattr(config_module.settings, "static_dir", str(dist_dir))

    try:
        app = create_app()
        with TestClient(app) as client:
            r_root = client.get("/")
            assert r_root.status_code == 200
            assert "Cookerer" in r_root.text
            assert r_root.headers.get("cache-control") == "no-cache"

            # Direct /index.html also sets no-cache
            r_index = client.get("/index.html")
            assert r_index.status_code == 200
            assert r_index.headers.get("cache-control") == "no-cache"

            # Static asset & root static file resolve directly
            r_asset = client.get("/assets/app.js")
            assert r_asset.status_code == 200
            assert "cookerer" in r_asset.text

            r_fav = client.get("/favicon.ico")
            assert r_fav.status_code == 200

            # Client-side route falls back to index.html
            r_nested = client.get("/recipes/some-id")
            assert r_nested.status_code == 200
            assert "Cookerer" in r_nested.text

            # Real API route works; unknown /api/* returns JSON 404 (not 200 HTML)
            r_live = client.get("/api/health/live")
            assert r_live.status_code == 200
            assert r_live.json() == {"status": "ok"}

            r_missing_api = client.get("/api/does-not-exist")
            assert r_missing_api.status_code == 404
            assert r_missing_api.headers["content-type"].startswith("application/json")

            # Encoded path traversal must never serve files outside STATIC_DIR
            r_trav = client.get("/%2e%2e/secret.txt")
            assert "DO_NOT_LEAK" not in r_trav.text
    finally:
        test_engine.dispose()
