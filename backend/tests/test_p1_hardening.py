from __future__ import annotations

import asyncio
import os
import socket
import time
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

import app.db as db_module
from app.config import LLMConfig
from app.main import create_app
from app.models import ChatMessage, Recipe, RecipeVersion
from app.schemas import IngredientItem, PrepTaskItem, RecipeData, StepItem
from app.services import (
    anthropic_client,
    image_store,
    kitchen_math,
    llm_client,
    mode_parity,
    ollama_client,
    safe_http,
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


def test_recipe_schema_coerces_llm_timers_seconds_and_multiday_times():
    data = RecipeData(
        title="Sourdough Loaf",
        prep_time_minutes="48 hours",  # type: ignore[arg-type]
        cook_time_minutes=45.6,  # type: ignore[arg-type]
        steps=[
            StepItem(text="Preheat oven", timer_minutes=0),
            StepItem(text="Bloom yeast", timer_minutes="30 seconds"),  # type: ignore[arg-type]
            StepItem(text="Pulse briefly", timer_minutes="20 seconds"),  # type: ignore[arg-type]
            StepItem(text="Bake loaf", timer_minutes="1h 15m"),  # type: ignore[arg-type]
            StepItem(text="Rest", timer_minutes="9" * 400),  # type: ignore[arg-type]
        ],
    )
    assert data.prep_time_minutes == 2880  # >24h NOT truncated
    assert data.cook_time_minutes == 46
    assert data.steps[0].timer_minutes is None
    assert data.steps[1].timer_minutes == 1  # 30s half-up rounds to 1m (never 30m)
    assert data.steps[2].timer_minutes is None  # 20s stays sub-minute None
    assert data.steps[3].timer_minutes == 75
    assert data.steps[4].timer_minutes is None  # string-parsed inf does not raise OverflowError


@pytest.mark.asyncio
async def test_anthropic_stream_raises_on_refusal_and_completes_on_max_tokens():
    refusal_sse = (
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Partial"}}\n\n'
        'data: {"type":"message_delta","delta":{"stop_reason":"refusal"}}\n\n'
        'data: {"type":"message_stop"}\n\n'
    )
    refusal_transport = httpx.MockTransport(
        lambda _req: httpx.Response(200, content=refusal_sse.encode("utf-8"), headers={"content-type": "text/event-stream"})
    )
    with pytest.raises(anthropic_client.AnthropicError, match="refused"):
        async for _ in anthropic_client.chat_stream(
            "sk-ant-valid", "claude-sonnet-4-5", [{"role": "user", "content": "Hi"}], transport=refusal_transport
        ):
            pass

    max_tok_sse = (
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Long reply"}}\n\n'
        'data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\n'
        'data: {"type":"message_stop"}\n\n'
    )
    max_tok_transport = httpx.MockTransport(
        lambda _req: httpx.Response(200, content=max_tok_sse.encode("utf-8"), headers={"content-type": "text/event-stream"})
    )
    chunks = [
        tok
        async for tok in anthropic_client.chat_stream(
            "sk-ant-valid", "claude-sonnet-4-5", [{"role": "user", "content": "Hi"}], transport=max_tok_transport
        )
    ]
    assert "".join(chunks) == "Long reply"


@pytest.mark.asyncio
async def test_safe_http_wall_timeout_port_pre_dns_and_pinned_failover(monkeypatch: pytest.MonkeyPatch):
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

    # Disallowed port must be rejected BEFORE calling DNS resolver
    dns_called = False

    async def fail_if_dns_called(url: str):
        nonlocal dns_called
        dns_called = True
        return url, [url], "attacker.example", "attacker.example"

    with pytest.raises(ValueError, match="standard HTTP/HTTPS ports"):
        await safe_http.fetch_public_bytes(
            "http://attacker.example:22/",
            headers={},
            max_bytes=1024,
            allowed_ports=(80, 443),
            resolver=fail_if_dns_called,
        )
    assert dns_called is False

    # gaierror must reject instead of silently bypassing
    monkeypatch.setattr(socket, "getaddrinfo", lambda *_a, **_k: (_ for _ in ()).throw(socket.gaierror("NXDOMAIN")))
    with pytest.raises(ollama_client.OllamaError, match="Could not resolve"):
        await ollama_client._prepare_request("http://nonexistent.invalid:11434")

    # Multi-IP pinning: returns IPv4 + IPv6, strips default :443 from Host, sets SNI for hostname (omits for IP literal)
    fake_infos = [
        (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("::1", 443, 0, 0)),
        (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443)),
    ]
    monkeypatch.setattr(socket, "getaddrinfo", lambda *_a, **_k: fake_infos)
    bases, hdrs, ext = await safe_http.resolve_pinned_endpoint(
        "https://api.example.com:443/v1", service_label="Endpoint"
    )
    assert bases == ["https://127.0.0.1:443/v1", "https://[::1]:443/v1"]
    assert hdrs == {"Host": "api.example.com"}
    assert ext == {"sni_hostname": "api.example.com"}

    # IP literal omits sni_hostname
    _, _, ip_ext = await safe_http.resolve_pinned_endpoint("http://127.0.0.1:11434", service_label="Ollama")
    assert ip_ext == {}

    # Failover tries second pinned IP on ConnectError
    seen_urls: list[str] = []

    def failover_handler(req: httpx.Request) -> httpx.Response:
        seen_urls.append(str(req.url))
        if "127.0.0.1" in str(req.url):
            raise httpx.ConnectError("IPv4 refused")
        return httpx.Response(200, json={"ok": True})

    async with httpx.AsyncClient(transport=httpx.MockTransport(failover_handler)) as hc:
        resp = await safe_http.request_pinned(hc, "GET", ["http://127.0.0.1:11434", "http://[::1]:11434"], "/api/tags")
        assert resp.status_code == 200
    assert seen_urls == ["http://127.0.0.1:11434/api/tags", "http://[::1]:11434/api/tags"]
    assert safe_http.make_client_kwargs(httpx.Timeout(5.0))["trust_env"] is False


@pytest.mark.asyncio
async def test_mode_parity_3pass_step_ids_and_empty_prep_safety(monkeypatch: pytest.MonkeyPatch):
    # 3-pass ID preservation: step 0 moved to step 1 while same length must NOT steal step_1 for new step 0
    existing = [StepItem(id="step_1", text="Boil water."), StepItem(id="step_2", text="Add pasta.")]
    updated = [StepItem(id="", text="Salt the pot."), StepItem(id="", text="Boil water.")]
    preserved = mode_parity.preserve_step_ids(existing, updated)
    assert preserved[1].id == "step_1"
    assert preserved[0].id != "step_1"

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

    # Under authoritative="both", empty corrected_prep_tasks=[] must NOT wipe prep_tasks and must flag unverified
    async def fake_audit_cookbook_only(config, messages, response_model, temperature=0.1):
        return response_model(
            matches=False,
            discrepancies=["Clarified cookbook prose."],
            corrected_prep_tasks=[],
            corrected_cookbook_steps=[StepItem(id="cstep_1", text="Boil salted water, cook pasta 8 min, serve.")],
        )

    monkeypatch.setattr(llm_client, "chat_structured", fake_audit_cookbook_only)
    reconciled_safe, verified_safe, _ = await mode_parity.verify_and_reconcile_modes(cfg, candidate, authoritative="both")
    assert verified_safe is False
    assert len(reconciled_safe.prep_tasks) == 1

    # Under authoritative="cookbook", empty corrected_prep_tasks=[] also must NOT wipe prep_tasks and flags unverified
    async def fake_audit_empty_prep_cookbook(config, messages, response_model, temperature=0.1):
        return response_model(
            matches=False,
            discrepancies=["Add drain step."],
            corrected_prep_tasks=[],
            corrected_steps=[
                StepItem(id="", text="Boil pasta for 8 minutes.", timer_minutes=8),
                StepItem(id="", text="Drain well."),
                StepItem(id="", text="Serve warm."),
            ],
        )

    monkeypatch.setattr(llm_client, "chat_structured", fake_audit_empty_prep_cookbook)
    reconciled_cb, verified_cb, _ = await mode_parity.verify_and_reconcile_modes(cfg, candidate, authoritative="cookbook")
    assert verified_cb is False
    assert len(reconciled_cb.prep_tasks) == 1
    assert reconciled_cb.steps[0].id == "step_boil"
    assert reconciled_cb.steps[2].id == "step_serve"
    assert reconciled_cb.steps[1].id.startswith("step_")

    # Leaving corrected_prep_tasks=None while changing step count returns verified=True and preserves matching step IDs
    async def fake_audit_steps_only(config, messages, response_model, temperature=0.1):
        return response_model(
            matches=False,
            discrepancies=["Add drain step."],
            corrected_prep_tasks=None,
            corrected_steps=[
                StepItem(id="", text="Boil pasta for 8 minutes.", timer_minutes=8),
                StepItem(id="", text="Drain well."),
                StepItem(id="", text="Serve warm."),
            ],
        )

    monkeypatch.setattr(llm_client, "chat_structured", fake_audit_steps_only)
    reconciled, verified, _ = await mode_parity.verify_and_reconcile_modes(cfg, candidate, authoritative="cookbook")
    assert verified is True
    assert len(reconciled.prep_tasks) == 1
    assert reconciled.steps[0].id == "step_boil"
    assert reconciled.steps[2].id == "step_serve"
    assert reconciled.steps[1].id.startswith("step_")


def test_chat_atomic_persistence_error_rollback_and_happy_path(client, monkeypatch: pytest.MonkeyPatch):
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

    async def ok_stream(**_kwargs):
        yield "Add a pinch of sugar."

    monkeypatch.setattr(llm_client, "chat_stream", ok_stream)
    ok_resp = tc.post(f"/api/recipes/{rid}/chat", json={"message": "Balance acidity?", "version_id": ""})
    assert ok_resp.status_code == 200
    assert "Add a pinch of sugar." in ok_resp.text
    with SessionLocal() as db:
        msgs = (
            db.query(ChatMessage)
            .filter(ChatMessage.recipe_id == rid)
            .order_by(ChatMessage.created_at.asc())
            .all()
        )
        assert [m.role for m in msgs] == ["user", "assistant"]
        assert msgs[1].created_at > msgs[0].created_at


def test_notes_version_delete_and_corrupt_list_resilience(client):
    tc, SessionLocal = client
    rid, vid, ing_id, _ = _create_recipe(tc)

    # Empty version_id query param is treated as omitted on both notes and recipe detail
    assert tc.get(f"/api/recipes/{rid}/notes?version_id=").status_code == 200
    assert tc.get(f"/api/recipes/{rid}?version_id=").status_code == 200

    # Deleting the only version is rejected cleanly with 400; blank path version_id returns 404
    assert tc.delete(f"/api/recipes/{rid}/versions/{vid}").status_code == 400
    assert tc.delete(f"/api/recipes/{rid}/versions/%20").status_code == 404
    assert tc.post(f"/api/recipes/{rid}/versions/%20/activate").status_code == 404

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

    # Corrupt data_json AND whitespace-only title must not 500 GET /api/recipes
    with SessionLocal() as db:
        rec = db.get(Recipe, rid)
        ver = db.get(RecipeVersion, vid)
        assert rec is not None and ver is not None
        rec.title = "   "
        ver.data_json = {"broken": True}
        db.commit()
    listing = tc.get("/api/recipes")
    assert listing.status_code == 200
    assert len(listing.json()) == 1


def test_kitchen_math_scales_notes_and_guards_live_scale():
    recipe = RecipeData(
        title="Stew",
        servings="4 servings",
        ingredients=[IngredientItem(item="onion", amount="1", unit="", notes="about 100 g chopped")],
    )
    block = kitchen_math.compute_verified_kitchen_math("double this recipe", recipe, active_scale_factor=1.5)
    assert "200 g" in block
    assert "1× base recipe" in block
    assert "1.5×" in block

    # Near-1x or invalid live scale must not print misleading "currently at 1×"
    near_one = kitchen_math.compute_verified_kitchen_math("double this recipe", recipe, active_scale_factor=1.0002)
    assert "currently at **1×**" not in near_one
    nan_scale = kitchen_math.compute_verified_kitchen_math("double this recipe", recipe, active_scale_factor=float("nan"))
    assert "currently at" not in nan_scale


@pytest.mark.asyncio
async def test_thumbnail_direct_wikimedia_fallback_no_double_fetch_and_prune_throttle(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    db_file = tmp_path / "img.db"
    engine = db_module.make_engine(str(db_file))
    monkeypatch.setattr(db_module, "engine", engine)

    async def fake_resolve(url: str):
        return url, [url], "cdn.example.com", "cdn.example.com"

    monkeypatch.setattr(safe_http, "resolve_and_pin_public_url", fake_resolve)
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
        monkeypatch.setattr(image_store, "_LAST_PRUNE_MONOTONIC", 0.0)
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
async def test_p1_audit_regressions_cstep_sni_prep_ids_and_deleted_version(client, monkeypatch: pytest.MonkeyPatch):
    from app.services import context_builder

    # 1. Cookbook step notes render as "on cookbook step N" instead of raw cstep_* ID
    ver = RecipeVersion(
        id="ver_1",
        recipe_id="rec_1",
        version_number=1,
        data_json=RecipeData(
            title="Soup",
            steps=[StepItem(id="step_1", text="Simmer")],
            cookbook_steps=[StepItem(id="cstep_2", text="Simmer gently")],
        ).model_dump(),
    )
    ing_names, step_labels = context_builder._build_target_lookup(ver)
    assert context_builder._resolve_target_label("step", "cstep_2", ing_names, step_labels) == "on cookbook step 1"
    assert context_builder._resolve_target_label("step", "step_1", ing_names, step_labels) == "on step 1"

    # 2. _fetch_single_hop omits sni_hostname for IP literals (RFC 6066)
    seen_extensions: list[dict] = []

    def capture_ext(req: httpx.Request) -> httpx.Response:
        seen_extensions.append(dict(req.extensions))
        return httpx.Response(200, content=b"ok", headers={"content-type": "text/html"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(capture_ext)) as hc:
        await safe_http._fetch_single_hop(
            hc, "https://93.184.216.34/", ["https://93.184.216.34/"], {"Host": "93.184.216.34"}, "93.184.216.34",
            max_bytes=1024, allowed_content_types=None, oversize_exc_factory=None,
        )
    assert "sni_hostname" not in seen_extensions[0]

    # 3. sync_recipe_modes("cookbook") preserves prep_task IDs & ingredient_ids
    cfg = LLMConfig(provider="ollama", ollama_base_url="http://localhost:11434", ollama_model="llama3")
    base = RecipeData(
        title="Soup",
        ingredients=[IngredientItem(id="ing_tom", item="tomatoes", amount="500", unit="g")],
        prep_tasks=[PrepTaskItem(id="prep_keep", text="Chop tomatoes", bowl="A", ingredient_ids=["ing_tom"])],
        steps=[StepItem(id="step_1", text="Simmer.")],
        cookbook_steps=[StepItem(id="cstep_1", text="Chop tomatoes and simmer.")],
    )

    async def fake_sync(config, messages, response_model, temperature=0.2):
        if "prep_tasks" in response_model.model_fields:
            return response_model(
                prep_tasks=[PrepTaskItem(id="prep_new", text="Chop tomatoes", bowl="A")],
                steps=[StepItem(id="step_new", text="Simmer.")],
            )
        return response_model(matches=True)

    monkeypatch.setattr(llm_client, "chat_structured", fake_sync)
    synced, verified, _ = await mode_parity.sync_recipe_modes(cfg, base, source_mode="cookbook")
    assert verified is True
    assert synced.prep_tasks[0].id == "prep_keep"
    assert synced.prep_tasks[0].ingredient_ids == ["ing_tom"]

    # 4. Mid-stream deleted version falls back to version_id=None instead of FK IntegrityError
    tc, SessionLocal = client
    rid, vid, _, _ = _create_recipe(tc)
    v2 = tc.post(
        f"/api/recipes/{rid}/versions",
        json={"data": {"title": "Tomato Soup v2", "ingredients": [], "steps": [{"text": "Boil"}]}, "change_summary": "v2"},
    )
    assert v2.status_code == 201
    v2_id = v2.json()["id"]

    async def delete_v2_mid_stream(**_kwargs):
        with SessionLocal() as db:
            rec = db.get(Recipe, rid)
            if rec:
                rec.current_version_id = vid
            v2_obj = db.get(RecipeVersion, v2_id)
            if v2_obj:
                db.delete(v2_obj)
            db.commit()
        yield "Still saved cleanly."

    monkeypatch.setattr(llm_client, "chat_stream", delete_v2_mid_stream)
    resp = tc.post(f"/api/recipes/{rid}/chat", json={"message": "Still ok?", "version_id": v2_id})
    assert resp.status_code == 200
    assert "Still saved cleanly." in resp.text
    assert '"type": "done"' in resp.text
    with SessionLocal() as db:
        msgs = (
            db.query(ChatMessage)
            .filter(ChatMessage.recipe_id == rid)
            .order_by(ChatMessage.created_at.asc())
            .all()
        )
        assert [m.role for m in msgs[-2:]] == ["user", "assistant"]
        assert all(m.version_id is None for m in msgs[-2:])
