from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from app import config as config_module
from app import db as db_module
from app.main import create_app


def test_spa_static_serving_and_fallback(tmp_path, monkeypatch):
    dist_dir = Path("/Users/alexa/Documents/cookerer/frontend/dist")
    assert dist_dir.is_dir(), "Run frontend build before testing SPA static serving"

    test_engine = db_module.make_engine(str(tmp_path / "spa_test.db"))
    TestSessionLocal = sessionmaker(
        bind=test_engine, autoflush=False, autocommit=False, expire_on_commit=False
    )
    db_module.init_db(test_engine)

    monkeypatch.setattr(db_module, "engine", test_engine)
    monkeypatch.setattr(db_module, "SessionLocal", TestSessionLocal)
    monkeypatch.setattr(config_module.settings, "static_dir", str(dist_dir))

    app = create_app()
    with TestClient(app) as client:
        r_root = client.get("/")
        assert r_root.status_code == 200
        assert "Cookerer" in r_root.text

        # Client-side route should fall back to index.html
        r_nested = client.get("/recipes/some-id")
        assert r_nested.status_code == 200
        assert "Cookerer" in r_nested.text

        # API routes still resolve cleanly
        r_settings = client.get("/api/settings")
        assert r_settings.status_code == 200
        assert "ollama_base_url" in r_settings.json()
