"""Shared pytest fixtures for isolated SQLite-backed FastAPI TestClient runs."""

from __future__ import annotations

import json
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, contextmanager
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

import app.config as config_module
import app.db as db_module
from app.main import create_app
from app.services import image_store


@pytest.fixture(autouse=True)
def _isolate_settings(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Reset runtime Settings, DB globals, and image_store state so local .env or workspace data never leak."""
    for name, info in config_module.Settings.model_fields.items():
        monkeypatch.setattr(config_module.settings, name, info.get_default(call_default_factory=True))
    isolated_db = tmp_path / "isolated_uninit.db"
    monkeypatch.setattr(config_module.settings, "database_path", str(isolated_db))
    monkeypatch.setattr(config_module.settings, "ytdlp_cookies_path", str(tmp_path / "nonexistent-cookies.txt"))
    monkeypatch.setattr(image_store, "_LAST_PRUNE_MONOTONIC", 0.0)
    monkeypatch.setattr(image_store, "_MEMORY_FALLBACK_DIR", None)

    isolated_engine = db_module.make_engine(str(isolated_db))
    isolated_session_local = sessionmaker(
        bind=isolated_engine, autoflush=False, autocommit=False, expire_on_commit=False
    )
    monkeypatch.setattr(db_module, "engine", isolated_engine)
    monkeypatch.setattr(db_module, "SessionLocal", isolated_session_local)
    try:
        yield
    finally:
        isolated_engine.dispose()


@contextmanager
def _build_test_client(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    db_name: str = "test_cookerer.db",
    static_dir: str | None = "",
) -> Iterator[tuple[TestClient, sessionmaker]]:
    db_file = tmp_path / db_name
    test_engine = db_module.make_engine(str(db_file))
    try:
        test_session_local = sessionmaker(
            bind=test_engine, autoflush=False, autocommit=False, expire_on_commit=False
        )
        db_module.init_db(test_engine)

        with monkeypatch.context() as mp:
            mp.setattr(db_module, "engine", test_engine)
            mp.setattr(db_module, "SessionLocal", test_session_local)
            mp.setattr(config_module.settings, "database_path", str(db_file))
            if static_dir is not None:
                mp.setattr(config_module.settings, "static_dir", static_dir)

            app = create_app()
            with TestClient(app) as tc:
                yield tc, test_session_local
    finally:
        test_engine.dispose()


@pytest.fixture()
def test_client_factory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Callable[..., AbstractContextManager[tuple[TestClient, sessionmaker]]]:
    def _factory(*, db_name: str = "test_cookerer.db", static_dir: str | None = ""):
        return _build_test_client(tmp_path, monkeypatch, db_name=db_name, static_dir=static_dir)

    return _factory


@pytest.fixture()
def client_with_session(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    with _build_test_client(tmp_path, monkeypatch) as pair:
        yield pair


@pytest.fixture()
def client(client_with_session):
    tc, _session_local = client_with_session
    yield tc


def sample_recipe_payload() -> dict:
    return {
        "source_type": "paste",
        "source_raw": "IG caption: 2 cloves garlic, 200g pasta, butter. Boil pasta, fry garlic.",
        "label": "Original IG",
        "data": {
            "title": "Garlic Butter Pasta",
            "description": "Simple late night pasta",
            "servings": "2",
            "prep_time_minutes": 5,
            "cook_time_minutes": 12,
            "tags": ["pasta", "quick"],
            "ingredients": [
                {"item": "garlic", "amount": "2", "unit": "cloves", "notes": "sliced", "group": "Sauce"},
                {"item": "spaghetti", "amount": "200", "unit": "g", "notes": "", "group": "Base"},
            ],
            "prep_tasks": [
                {"text": "Thinly slice 2 cloves of garlic", "ingredient_ids": []},
            ],
            "steps": [
                {"text": "Boil spaghetti until al dente.", "timer_minutes": 9},
                {"text": "Gently cook garlic in butter for 1 minute.", "timer_minutes": 1},
            ],
        },
    }


def seed_recipe(tc: TestClient, data: dict | None = None) -> tuple[str, str]:
    resp = tc.post(
        "/api/recipes",
        json={
            "source_type": "manual",
            "data": data or {
                "title": "Tomato Soup",
                "servings": "2 servings",
                "ingredients": [{"item": "tomatoes", "amount": "1", "unit": "can"}],
                "steps": [{"text": "Simmer for 15 minutes", "timer_minutes": 15}],
            },
        },
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    return body["id"], body["active_version"]["id"]


def parse_sse_events(raw_body: str) -> list[dict]:
    return [json.loads(line[5:].strip()) for line in raw_body.splitlines() if line.startswith("data:")]


def make_fake_public_resolver(
    host: str = "example.com",
    *,
    pinned_url: str | None = None,
    block_substrings: tuple[str, ...] = (),
):
    async def _resolve(target_url: str) -> tuple[str, list[str], str, str]:
        for bad in block_substrings:
            if bad in target_url:
                raise ValueError(
                    "URLs pointing to private, loopback, multicast, or internal network addresses are blocked."
                )
        return target_url, [pinned_url or target_url], host, host

    return _resolve
