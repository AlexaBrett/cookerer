from __future__ import annotations

import asyncio
import socket
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

import app.db as db_module
from app.config import LLMConfig
from app.main import create_app
from app.models import ChatMessage, RecipeVersion
from app.schemas import IngredientItem, PrepTaskItem, RecipeData, StepItem
from app.services import (
    anthropic_client,
    image_store,
    kitchen_math,
    llm_client,
    mode_parity,
    ollama_client,
    safe_http,
    scraper,
)


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_file = tmp_path / "test_p1.db"
    engine = db_module.make_engine(str(db_file))
    TestSessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)
    db_module.init_db(engine)
    monkeypatch.setattr(db_module, "engine", engine)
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
            yield tc, TestSessionLocal
    finally:
        engine.dispose()


def _create_recipe(tc: TestClient) -> tuple[str, str, str, str]:
    resp = tc.post(
        "/api/recipes",
        json={
            "source_type": "manual",
            "data": {
                "title": "Tomato Soup",
                "servings": "4",
                "ingredients": [{"id": "ing_tom", "item": "tomatoes", "amount": "500", "unit": "g"}],
                "steps": [{"id": "step_sim", "text": "Simmer tomatoes.", "timer_minutes": 15}],
            },
        },
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    return body["id"], body["active_version"]["id"], "ing_tom", "step_sim"


def test_settings_rejects_blank_ollama_and_openai_base_url(client):
    tc, _ = client
    assert tc.put("/api/settings", json={"ollama_base_url": ""}).status_code == 422
    assert tc.put("/api/settings", json={"openai_base_url": ""}).status_code == 422


def test_recipe_schema_coerces_llm_timers_and_times():
    data = RecipeData(
        title="Roast Chicken",
        prep_time_minutes="15 min",  # type: ignore[arg-type]
        cook_time_minutes=45.6,  # type: ignore[arg-type]
        steps=[
            StepItem(text="Preheat oven", timer_minutes=0),
            StepItem(text="Roast chicken", timer_minutes="1h 15m"),  # type: ignore[arg-type]
        ],
    )
    assert data.prep_time_minutes == 15
    assert data.cook_time_minutes == 46
    assert data.steps[0].timer_minutes is None
    assert data.steps[1].timer_minutes == 75


@pytest.mark.asyncio
async def test_anthropic_stream_raises_on_refusal_and_max_tokens():
    for reason in ("refusal", "max_tokens"):
        sse = (
            'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Partial"}}\n\n'
            f'data: {{"type":"message_delta","delta":{{"stop_reason":"{reason}"}}}}\n\n'
            'data: {"type":"message_stop"}\n\n'
        )
        transport = httpx.MockTransport(
            lambda _req, body=sse: httpx.Response(200, content=body.encode("utf-8"), headers={"content-type": "text/event-stream"})
        )
        with pytest.raises(anthropic_client.AnthropicError, match="refused|max_tokens"):
            async for _ in anthropic_client.chat_stream(
                "sk-ant-valid", "claude-sonnet-4-5", [{"role": "user", "content": "Hi"}], transport=transport
            ):
                pass


@pytest.mark.asyncio
async def test_safe_http_wall_timeout_and_gaierror_rejection(monkeypatch: pytest.MonkeyPatch):
    async def slow_resolver(url: str):
        await asyncio.sleep(0.1)
        return url, [url], "example.com", "example.com"

    with pytest.raises(TimeoutError):
        await safe_http.fetch_public_bytes(
            "https://example.com/slow",
            headers={},
            max_bytes=1024,
            wall_timeout_seconds=0.02,
            resolver=slow_resolver,
        )

    def fail_dns(*_args, **_kwargs):
        raise socket.gaierror("NXDOMAIN")

    monkeypatch.setattr(socket, "getaddrinfo", fail_dns)
    with pytest.raises(ollama_client.OllamaError, match="Could not resolve"):
        await ollama_client._ensure_ollama_host_safe("http://nonexistent.invalid:11434")

    assert safe_http.make_client_kwargs(httpx.Timeout(5.0))["trust_env"] is False


@pytest.mark.asyncio
async def test_mode_parity_preserves_step_ids_across_length_change_and_allows_empty_prep(monkeypatch: pytest.MonkeyPatch):
    cfg = LLMConfig(provider="ollama", ollama_base_url="http://localhost:11434", ollama_model="llama3")
    candidate = RecipeData(
        title="Pasta",
        ingredients=[IngredientItem(id="ing_1", item="pasta", amount="200", unit="g")],
        prep_tasks=[PrepTaskItem(id="prep_1", text="Boil water")],
        steps=[
            StepItem(id="step_boil", text="Boil pasta for 8 minutes.", timer_minutes=8),
            StepItem(id="step_serve", text="Serve warm."),
        ],
        cookbook_steps=[StepItem(id="cstep_1", text="Boil pasta 8 minutes and serve.")],
    )

    async def fake_audit(config, messages, response_model, temperature=0.1):
        return response_model(
            matches=False,
            discrepancies=["No separate prep needed; add drain step."],
            corrected_prep_tasks=[],
            corrected_steps=[
                StepItem(id="", text="Boil pasta for 8 minutes.", timer_minutes=8),
                StepItem(id="", text="Drain well."),
                StepItem(id="", text="Serve warm."),
            ],
        )

    monkeypatch.setattr(llm_client, "chat_structured", fake_audit)
    reconciled, verified, _ = await mode_parity.verify_and_reconcile_modes(cfg, candidate, authoritative="cookbook")
    assert verified is True
    assert reconciled.prep_tasks == []
    assert reconciled.steps[0].id == "step_boil"
    assert reconciled.steps[2].id == "step_serve"
    assert reconciled.steps[1].id.startswith("step_")


def test_chat_error_does_not_persist_orphaned_user_turn(client, monkeypatch: pytest.MonkeyPatch):
    tc, SessionLocal = client
    rid, vid, _, _ = _create_recipe(tc)

    async def failing_stream(**_kwargs):
        raise llm_client.LLMError("Provider offline")
        yield ""  # pragma: no cover

    monkeypatch.setattr(llm_client, "chat_stream", failing_stream)
    resp = tc.post(f"/api/recipes/{rid}/chat", json={"message": "Any tips?", "version_id": vid})
    assert resp.status_code == 200
    assert "Provider offline" in resp.text

    with SessionLocal() as db:
        assert db.query(ChatMessage).filter(ChatMessage.recipe_id == rid).count() == 0


def test_notes_target_validation_and_empty_version_id_and_corrupt_list_resilience(client):
    tc, SessionLocal = client
    rid, vid, ing_id, _ = _create_recipe(tc)

    # Empty version_id query param should be treated as omitted, not 404
    assert tc.get(f"/api/recipes/{rid}/notes?version_id=").status_code == 200

    # Nonexistent target_id returns 422; valid target_id succeeds
    bad = tc.post(
        f"/api/recipes/{rid}/notes",
        json={"version_id": vid, "content": "Too salty", "target_type": "ingredient", "target_id": "ing_missing"},
    )
    assert bad.status_code == 422
    ok = tc.post(
        f"/api/recipes/{rid}/notes",
        json={"version_id": vid, "content": "Ripe ones worked great", "target_type": "ingredient", "target_id": ing_id},
    )
    assert ok.status_code == 201

    # Corrupt data_json on one version must not 500 GET /api/recipes
    with SessionLocal() as db:
        ver = db.get(RecipeVersion, vid)
        assert ver is not None
        ver.data_json = {"broken": True}
        db.commit()
    listing = tc.get("/api/recipes")
    assert listing.status_code == 200
    assert listing.json()[0]["title"] == "Tomato Soup"


def test_kitchen_math_scales_notes_and_clarifies_active_live_scale():
    recipe = RecipeData(
        title="Stew",
        servings="4 servings",
        ingredients=[IngredientItem(item="onion", amount="1", unit="", notes="about 100 g chopped")],
    )
    block = kitchen_math.compute_verified_kitchen_math("double this recipe", recipe, active_scale_factor=1.5)
    assert "200 g" in block
    assert "1× base recipe" in block
    assert "1.5×" in block


@pytest.mark.asyncio
async def test_direct_image_url_fetches_once_without_html_scrape(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_file = tmp_path / "img.db"
    engine = db_module.make_engine(str(db_file))
    monkeypatch.setattr(db_module, "engine", engine)

    async def fake_resolve(url: str):
        return url, [url], "cdn.example.com", "cdn.example.com"

    monkeypatch.setattr(scraper, "_resolve_and_pin_public_url", fake_resolve)
    requests_seen: list[str] = []
    png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32

    def handler(req: httpx.Request) -> httpx.Response:
        requests_seen.append(str(req.url))
        return httpx.Response(200, content=png_bytes, headers={"content-type": "image/png"})

    try:
        fname = await image_store.fetch_and_store_thumbnail_from_url(
            "https://cdn.example.com/photo.png", transport=httpx.MockTransport(handler)
        )
        assert fname.endswith(".png")
        assert len(requests_seen) == 1
    finally:
        engine.dispose()
