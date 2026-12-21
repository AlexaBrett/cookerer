from __future__ import annotations

import json
import socket

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

import app.config as config_module
import app.db as db_module
from app.main import create_app
from app.schemas import IngredientItem, PrepTaskItem, RecipeData, StepItem
from app.services import ollama_client, scraper


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_file = tmp_path / "test_cookerer.db"
    test_engine = db_module.make_engine(str(db_file))
    TestSessionLocal = sessionmaker(
        bind=test_engine, autoflush=False, autocommit=False, expire_on_commit=False
    )
    db_module.init_db(test_engine)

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


def _sample_recipe_payload() -> dict:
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


def test_full_recipe_version_diff_and_notes_lifecycle(client: TestClient):
    r_create = client.post("/api/recipes", json=_sample_recipe_payload())
    assert r_create.status_code == 201
    detail = r_create.json()
    recipe_id = detail["id"]
    v1 = detail["active_version"]
    assert v1["version_number"] == 1
    assert len(v1["data"]["ingredients"]) == 2
    assert v1["data"]["ingredients"][0]["id"].startswith("ing_")

    # Invalid explicit version_id returns 404
    assert client.get(f"/api/recipes/{recipe_id}", params={"version_id": "nonexistent"}).status_code == 404

    # Add a cook note pinned to v1
    r_note1 = client.post(
        f"/api/recipes/{recipe_id}/notes",
        json={
            "version_id": v1["id"],
            "content": "Garlic flavor was too subtle, double it next time and add chili flakes.",
            "rating": 3,
            "cooked_at": "2026-11-10",
        },
    )
    assert r_note1.status_code == 201
    note1_id = r_note1.json()["id"]
    assert r_note1.json()["version_number"] == 1

    # Clearing nullable rating via PATCH works
    r_patch_note = client.patch(f"/api/notes/{note1_id}", json={"rating": None})
    assert r_patch_note.status_code == 200
    assert r_patch_note.json()["rating"] is None

    # Restore rating
    client.patch(f"/api/notes/{note1_id}", json={"rating": 3})

    # Create v2 preserving stable IDs
    v2_data = json.loads(json.dumps(v1["data"]))
    v2_data["ingredients"][0]["amount"] = "4"
    v2_data["ingredients"][0]["notes"] = "finely minced"
    v2_data["ingredients"].append(
        {"item": "red chili flakes", "amount": "1/2", "unit": "tsp", "notes": "", "group": "Sauce"}
    )
    v2_data["steps"][1]["text"] = "Bloom minced garlic and chili flakes in butter for 2 minutes."
    v2_data["steps"][1]["timer_minutes"] = 2

    r_v2 = client.post(
        f"/api/recipes/{recipe_id}/versions",
        json={
            "parent_version_id": v1["id"],
            "label": "Garlicky & Spicy",
            "change_summary": "Doubled garlic, added chili flakes",
            "data": v2_data,
        },
    )
    assert r_v2.status_code == 201
    v2 = r_v2.json()
    assert v2["version_number"] == 2
    assert v2["diff_from_parent"]["has_changes"] is True
    assert v2["diff_from_parent"]["stats"]["ingredients_modified"] == 1
    assert v2["diff_from_parent"]["stats"]["ingredients_added"] == 1
    assert v2["diff_from_parent"]["stats"]["steps_modified"] == 1

    # Compare v1 -> v2 explicitly via /compare (including accurate notes_count)
    r_cmp = client.get(f"/api/recipes/{recipe_id}/compare", params={"from": v1["id"], "to": v2["id"]})
    assert r_cmp.status_code == 200
    cmp_data = r_cmp.json()
    assert "Doubled garlic" in cmp_data["summary_text"]
    assert cmp_data["from_version"]["notes_count"] == 1
    assert cmp_data["to_version"]["notes_count"] == 0

    # List recipes with search & tag filters
    r_list = client.get("/api/recipes", params={"q": "garlic", "tag": "pasta"})
    assert r_list.status_code == 200
    items = r_list.json()
    assert len(items) == 1
    assert items[0]["current_version_number"] == 2
    assert items[0]["versions_count"] == 2
    assert items[0]["notes_count"] == 1
    assert items[0]["latest_rating"] == 3

    # Activate v1 again
    r_act = client.post(f"/api/recipes/{recipe_id}/versions/{v1['id']}/activate")
    assert r_act.status_code == 200
    r_detail = client.get(f"/api/recipes/{recipe_id}")
    assert r_detail.json()["current_version_id"] == v1["id"]


def test_ingest_parse_and_jsonld_fallback(client: TestClient, monkeypatch):
    async def fake_chat_structured(**kwargs):
        return RecipeData(
            title="Crispy Tofu Bowl",
            description="Air fryer tofu",
            servings="2",
            prep_time_minutes=10,
            cook_time_minutes=15,
            tags=["tofu", "vegan"],
            ingredients=[IngredientItem(item="firm tofu", amount="400", unit="g", notes="pressed & cubed")],
            prep_tasks=[PrepTaskItem(text="Press tofu for 10 mins and cut into 2cm cubes")],
            steps=[StepItem(text="Air fry at 200C for 15 minutes.", timer_minutes=15)],
        )

    monkeypatch.setattr(ollama_client, "chat_structured", fake_chat_structured)

    resp = client.post(
        "/api/ingest/parse",
        json={"text": "400g firm tofu pressed and cubed, air fry 200C 15 min!"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["data"]["title"] == "Crispy Tofu Bowl"
    assert body["data"]["ingredients"][0]["id"].startswith("ing_")
    assert len(body["data"]["prep_tasks"]) == 1

    # Scalar recipeIngredient string + HTML entities in JSON-LD fallback
    async def fake_fetch_url(_url: str):
        return (
            "Title: Classic Pancakes",
            {
                "@type": "Recipe",
                "name": "Classic &amp; Fluffy Pancakes",
                "recipeYield": ["4 servings"],
                "prepTime": "PT10M",
                "cookTime": "PT15M",
                "recipeIngredient": "1 cup flour\n1 cup milk",
                "recipeInstructions": {"@type": "HowToStep", "text": "<p>Whisk &amp; cook.</p>"},
            },
            None,
        )

    async def failing_ollama(**kwargs):
        raise ollama_client.OllamaError("Connection refused")

    monkeypatch.setattr(scraper, "fetch_url_with_image", fake_fetch_url)
    monkeypatch.setattr(ollama_client, "chat_structured", failing_ollama)

    resp_url = client.post("/api/ingest/parse", json={"url": "https://example.com/pancakes"})
    assert resp_url.status_code == 200
    body_url = resp_url.json()
    assert body_url["extraction_method"] == "jsonld_fallback"
    assert body_url["data"]["title"] == "Classic & Fluffy Pancakes"
    assert [i["item"] for i in body_url["data"]["ingredients"]] == ["1 cup flour", "1 cup milk"]
    assert body_url["data"]["steps"][0]["text"] == "Whisk & cook."


def test_ssrf_blocks_loopback_private_multicast_and_iso_seconds(client: TestClient):
    r_loopback = client.post("/api/ingest/parse", json={"url": "http://127.0.0.1:8000/api/settings"})
    assert r_loopback.status_code == 422
    assert "blocked" in r_loopback.json()["detail"].lower()

    r_meta = client.post("/api/ingest/parse", json={"url": "http://169.254.169.254/latest/meta-data/"})
    assert r_meta.status_code == 422

    r_multicast = client.post("/api/ingest/parse", json={"url": "http://224.0.0.1/test"})
    assert r_multicast.status_code == 422

    # ISO duration seconds rounding (PT180S == 3 minutes)
    assert scraper._parse_iso_duration_minutes("PT180S") == 3
    assert scraper._parse_iso_duration_minutes("PT1H30M") == 90


def test_streaming_chat_error_handling_and_draft_version(client: TestClient, monkeypatch):
    r_create = client.post("/api/recipes", json=_sample_recipe_payload())
    recipe_id = r_create.json()["id"]
    v1 = r_create.json()["active_version"]

    client.post(
        f"/api/recipes/{recipe_id}/notes",
        json={"version_id": v1["id"], "content": "Needs lemon zest at the end", "rating": 4},
    )

    captured_messages = []

    async def fake_chat_stream(base_url, model, messages, temperature=0.6):
        captured_messages.extend(messages)
        for tok in ["Great idea! ", "Adding lemon zest ", "brightens the garlic butter."]:
            yield tok

    monkeypatch.setattr(ollama_client, "chat_stream", fake_chat_stream)

    with client.stream(
        "POST",
        f"/api/recipes/{recipe_id}/chat",
        json={"message": "What should I tweak based on my v1 note?"},
    ) as resp:
        assert resp.status_code == 200
        events = [
            json.loads(line.removeprefix("data: "))
            for line in resp.iter_lines()
            if line.startswith("data: ")
        ]

    assert any(e["type"] == "start" for e in events)
    tokens = [e["token"] for e in events if e["type"] == "token"]
    assert "".join(tokens) == "Great idea! Adding lemon zest brightens the garlic butter."
    assert any(e["type"] == "done" for e in events)
    assert "Needs lemon zest at the end" in captured_messages[0]["content"]

    # Empty stream must emit SSE error and NOT persist an empty assistant row
    async def empty_stream(base_url, model, messages, temperature=0.6):
        if False:
            yield ""

    monkeypatch.setattr(ollama_client, "chat_stream", empty_stream)
    with client.stream("POST", f"/api/recipes/{recipe_id}/chat", json={"message": "Hello?"}) as resp:
        err_events = [
            json.loads(line.removeprefix("data: "))
            for line in resp.iter_lines()
            if line.startswith("data: ")
        ]
    assert any(e["type"] == "error" for e in err_events)
    hist = client.get(f"/api/recipes/{recipe_id}/chat").json()
    assert all(m["content"] != "" for m in hist["messages"])

    # AI Draft Next Version
    async def fake_draft_structured(base_url, model, messages, response_model, temperature=0.2):
        proposed = RecipeData.model_validate(v1["data"])
        proposed.ingredients.append(
            IngredientItem(id="", item="lemon zest", amount="1", unit="tsp", notes="freshly grated")
        )
        return response_model(
            change_summary="Added fresh lemon zest based on v1 cook note",
            proposed_data=proposed,
        )

    monkeypatch.setattr(ollama_client, "chat_structured", fake_draft_structured)

    r_draft = client.post(
        f"/api/recipes/{recipe_id}/versions/draft",
        json={"instruction": "Apply my v1 note"},
    )
    assert r_draft.status_code == 200
    draft = r_draft.json()
    assert draft["base_version_number"] == 1
    assert draft["diff"]["stats"]["ingredients_added"] == 1
    assert "lemon zest" in draft["change_summary"].lower()


def test_settings_validation_and_liveness(client: TestClient):
    assert client.get("/api/health/live").json() == {"status": "ok"}

    # Invalid scheme, invalid port, malformed origin/IDNA chars, and cloud metadata IP rejected
    assert client.put("/api/settings", json={"ollama_base_url": "ftp://bad-host"}).status_code == 422
    assert client.put("/api/settings", json={"ollama_base_url": "http://192.168.1.50:99999"}).status_code == 422
    assert client.put("/api/settings", json={"ollama_base_url": "http://192.168.1.50:abc"}).status_code == 422
    assert client.put("/api/settings", json={"ollama_base_url": "http://192.168.1.50:11434?"}).status_code == 422
    assert client.put("/api/settings", json={"ollama_base_url": "http://192.168.1.50:11434#"}).status_code == 422
    assert client.put("/api/settings", json={"ollama_base_url": "http://@192.168.1.50:11434"}).status_code == 422
    assert client.put("/api/settings", json={"ollama_base_url": "http://a..b:11434"}).status_code == 422
    assert client.put("/api/settings", json={"ollama_base_url": f"http://{'a' * 70}.example:11434"}).status_code == 422
    assert client.put("/api/settings", json={"ollama_base_url": "http://169.254.169.254"}).status_code == 422
    # IDNA-normalized blocked IPs (ideographic dots / fullwidth digits) & whitespace/backslashes
    assert client.put("/api/settings", json={"ollama_base_url": "http://169。254。169。254:11434"}).status_code == 422
    assert client.put("/api/settings", json={"ollama_base_url": "http://１６９.２５４.１６９.２５４:11434"}).status_code == 422
    assert client.put("/api/settings", json={"ollama_base_url": "http://0。0。0。0:11434"}).status_code == 422
    assert client.put("/api/settings", json={"ollama_base_url": "http://foo bar:11434"}).status_code == 422
    assert client.put("/api/settings", json={"ollama_base_url": "http://foo\\bar:11434"}).status_code == 422
    assert client.get("/api/settings/models", params={"base_url": "http://a..b:11434"}).status_code == 422

    r_put = client.put(
        "/api/settings",
        json={"ollama_base_url": "http://192.168.1.50:11434/", "ollama_model": "qwen4:32b"},
    )
    assert r_put.status_code == 200
    assert r_put.json()["ollama_base_url"] == "http://192.168.1.50:11434"
    assert r_put.json()["ollama_model"] == "qwen4:32b"


def test_patch_recipe_syncs_active_version_title(client: TestClient):
    created = client.post("/api/recipes", json=_sample_recipe_payload()).json()
    rid = created["id"]
    v1_id = created["active_version"]["id"]

    patched = client.patch(f"/api/recipes/{rid}", json={"title": "Renamed Pasta"}).json()
    assert patched["title"] == "Renamed Pasta"
    assert patched["active_version"]["data"]["title"] == "Renamed Pasta"

    # Re-activating the same version must NOT revert the PATCHed title
    client.post(f"/api/recipes/{rid}/versions/{v1_id}/activate")
    after = client.get(f"/api/recipes/{rid}").json()
    assert after["title"] == "Renamed Pasta"

    # Create v2 with the same title as v1, then PATCH v2's title and confirm diff_from_parent updates
    v2_data = dict(after["active_version"]["data"])
    v2 = client.post(
        f"/api/recipes/{rid}/versions",
        json={"parent_version_id": v1_id, "label": "v2 tweak", "data": v2_data, "set_as_current": True},
    ).json()
    assert v2["diff_from_parent"]["metadata"] == []

    patched_v2 = client.patch(f"/api/recipes/{rid}", json={"title": "Spicy Renamed Pasta"}).json()
    meta_fields = [c["field"] for c in patched_v2["active_version"]["diff_from_parent"]["metadata"]]
    assert "title" in meta_fields

    # Activate v1 and PATCH v1 to match v2's title; child v2's cached diff_from_parent should recompute
    client.post(f"/api/recipes/{rid}/versions/{v1_id}/activate")
    client.patch(f"/api/recipes/{rid}", json={"title": "Spicy Renamed Pasta"})
    v2_after_v1_patch = client.get(f"/api/recipes/{rid}", params={"version_id": v2["id"]}).json()
    assert v2_after_v1_patch["active_version"]["diff_from_parent"]["metadata"] == []


def test_spa_security_blocks_path_traversal_and_unknown_api(tmp_path, monkeypatch):
    secret = tmp_path / "secret.txt"
    secret.write_text("TOP_SECRET")
    static_dir = tmp_path / "dist"
    static_dir.mkdir()
    (static_dir / "index.html").write_text("<html><body>Cookerer</body></html>")

    db_file = tmp_path / "spa_sec.db"
    test_engine = db_module.make_engine(str(db_file))
    TestSessionLocal = sessionmaker(bind=test_engine, autoflush=False, autocommit=False)
    db_module.init_db(test_engine)
    monkeypatch.setattr(db_module, "engine", test_engine)
    monkeypatch.setattr(db_module, "SessionLocal", TestSessionLocal)
    monkeypatch.setattr(config_module.settings, "static_dir", str(static_dir))

    try:
        app = create_app()
        with TestClient(app) as tc:
            # Encoded traversal must NOT leak secret.txt
            r_trav = tc.get("/%2e%2e/secret.txt")
            assert "TOP_SECRET" not in r_trav.text

            # Unmatched /api/* and //api/* must return 404 JSON, not 200 HTML
            r_api_404 = tc.get("/api/does-not-exist")
            assert r_api_404.status_code == 404
            assert r_api_404.headers["content-type"].startswith("application/json")

            r_double_slash_api = tc.get("http://testserver//api/does-not-exist")
            assert r_double_slash_api.status_code == 404

            # Null byte and ENAMETOOLONG (>255 byte segment) must not crash with 500
            r_null = tc.get("/foo%00bar")
            assert r_null.status_code == 200
            assert "Cookerer" in r_null.text

            r_long = tc.get("/" + ("a" * 300))
            assert r_long.status_code == 200
            assert "Cookerer" in r_long.text
    finally:
        test_engine.dispose()


async def test_scraper_transport_sni_is_str_and_ipv4_fallback(monkeypatch):
    captured_requests: list[httpx.Request] = []

    def fake_getaddrinfo(_host, _port, **_kwargs):
        # Return both IPv6 and IPv4 public addresses
        return [
            (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("2606:2800:220:1:248:1893:25c8:1946", 443, 0, 0)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443)),
        ]

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)

    html_page = (
        '<html><head><script type="application/ld+json; charset=utf-8">'
        '{"@type": "https://schema.org/Recipe", "name": "Test Soup", '
        '"recipeIngredient": ["1 cup broth"], "recipeInstructions": "Boil."}'
        "</script></head><body></body></html>"
    )

    def handler(request: httpx.Request) -> httpx.Response:
        captured_requests.append(request)
        # Verify sni_hostname is an ASCII str (never bytes)
        sni = request.extensions.get("sni_hostname")
        assert isinstance(sni, str)
        assert sni == "recipes.example.com"
        assert request.headers.get("host") == "recipes.example.com"
        return httpx.Response(200, headers={"content-type": "text/html"}, text=html_page)

    text, node = await scraper.fetch_url_content(
        "https://recipes.example.com/soup",
        transport=httpx.MockTransport(handler),
    )
    assert node is not None
    assert node["name"] == "Test Soup"
    assert "Test Soup" in text
    assert len(captured_requests) == 1
    assert captured_requests[0].url.host == "93.184.216.34"


async def test_ollama_chat_stream_error_and_truncation_transport():
    # Mid-stream {"error": ...} raises OllamaError
    def error_handler(_req: httpx.Request) -> httpx.Response:
        body = (
            json.dumps({"message": {"content": "Partial "}, "done": False}) + "\n"
            + json.dumps({"error": "model out of memory"}) + "\n"
        )
        return httpx.Response(200, text=body)

    with pytest.raises(ollama_client.OllamaError, match="out of memory"):
        async for _ in ollama_client.chat_stream(
            "http://192.168.1.50:11434",
            "qwen4:32b",
            [{"role": "user", "content": "hi"}],
            transport=httpx.MockTransport(error_handler),
        ):
            pass

    # Stream ending without done:true raises OllamaError even if tokens were yielded
    def truncated_handler(_req: httpx.Request) -> httpx.Response:
        body = json.dumps({"message": {"content": "Half sentence"}, "done": False}) + "\n"
        return httpx.Response(200, text=body)

    with pytest.raises(ollama_client.OllamaError, match="terminated unexpectedly"):
        async for _ in ollama_client.chat_stream(
            "http://192.168.1.50:11434",
            "qwen4:32b",
            [{"role": "user", "content": "hi"}],
            transport=httpx.MockTransport(truncated_handler),
        ):
            pass


async def test_scraper_idn_connect_timeout_fallback_redirect_ssrf_and_ollama_dns(monkeypatch):
    def fake_getaddrinfo(host, port, **_kwargs):
        if host == "metadata.example":
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("169.254.169.254", port))]
        if host == "127.0.0.1":
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port))]
        # Two public IPv4 addresses for fallback test
        return [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.35", port)),
        ]

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)

    # 1. Port 0 rejected
    with pytest.raises(ValueError, match="port"):
        await scraper.fetch_url_content("http://recipes.example.com:0/soup")

    # 2. IDN URL uses ASCII punycode in both Host and sni_hostname, and falls back after ConnectTimeout
    seen_hosts: list[str] = []
    html_page = (
        '<html><head><script type="application/ld+json">'
        '{"@type": "Recipe", "name": "Bücher Soup", "recipeIngredient": ["water"], "recipeInstructions": "Boil."}'
        "</script></head><body></body></html>"
    )

    def fallback_handler(request: httpx.Request) -> httpx.Response:
        seen_hosts.append(request.url.host)
        assert request.headers["host"] == "xn--bcher-kva.example"
        assert request.extensions["sni_hostname"] == "xn--bcher-kva.example"
        if request.url.host == "93.184.216.34":
            raise httpx.ConnectTimeout("first IP timed out")
        return httpx.Response(200, headers={"content-type": "text/html"}, text=html_page)

    text, node = await scraper.fetch_url_content(
        "https://bücher.example/soup",
        transport=httpx.MockTransport(fallback_handler),
    )
    assert seen_hosts == ["93.184.216.34", "93.184.216.35"]
    assert node is not None and node["name"] == "Bücher Soup"
    assert "Bücher Soup" in text

    # 3. 302 redirect from public URL to loopback 127.0.0.1 blocked as SSRF
    def redirect_to_loopback(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"location": "http://127.0.0.1/secret"})

    with pytest.raises(ValueError, match="blocked"):
        await scraper.fetch_url_content(
            "https://recipes.example.com/start",
            transport=httpx.MockTransport(redirect_to_loopback),
        )

    # 4. Ollama DNS guard blocks hostname resolving to link-local metadata IP
    with pytest.raises(ollama_client.OllamaError, match="blocked"):
        await ollama_client._ensure_ollama_host_safe("http://metadata.example:11434")


def test_mise_en_place_generate_endpoint(client: TestClient, monkeypatch):
    created = client.post("/api/recipes", json=_sample_recipe_payload()).json()
    recipe_id = created["id"]
    valid_ing_id = created["active_version"]["data"]["ingredients"][0]["id"]

    async def fake_prep_structured(base_url, model, messages, response_model, temperature=0.2):
        return response_model(
            prep_tasks=[
                PrepTaskItem(text="Mince garlic", ingredient_ids=[valid_ing_id, "ing_unknown"]),
            ]
        )

    monkeypatch.setattr(ollama_client, "chat_structured", fake_prep_structured)
    r = client.post(f"/api/recipes/{recipe_id}/mise-en-place/generate", json={})
    assert r.status_code == 200
    body = r.json()
    tasks = body["prep_tasks"]
    assert len(tasks) == 1
    assert tasks[0]["ingredient_ids"] == [valid_ing_id]
    assert body["steps"] is None

    # When AI also returns bowl-annotated steps, IDs/timers are preserved and invalid refs pruned
    orig_steps = created["active_version"]["data"]["steps"]

    async def fake_prep_with_steps(base_url, model, messages, response_model, temperature=0.2):
        return response_model(
            prep_tasks=[
                PrepTaskItem(
                    text="Mince garlic",
                    bowl="Garlic",
                    bowl_color="sky",
                    ingredient_ids=[valid_ing_id],
                    estimated_minutes=2,
                    jit_placement="during_step",
                    # Bowl A is annotated on orig_steps[0]; scheduling during orig_steps[0] must demote to upfront
                    jit_step_id=orig_steps[0]["id"],
                )
            ],
            steps=[
                {
                    "id": orig_steps[0]["id"],
                    "text": orig_steps[0]["text"] + " with garlic [bowl a] and (Bowl Z).",
                    "timer_minutes": 999,  # must be ignored in favor of original timer
                },
                *[
                    {"id": s["id"], "text": s["text"], "timer_minutes": s["timer_minutes"]}
                    for s in orig_steps[1:]
                ],
            ],
        )

    monkeypatch.setattr(ollama_client, "chat_structured", fake_prep_with_steps)
    r2 = client.post(f"/api/recipes/{recipe_id}/mise-en-place/generate", json={})
    assert r2.status_code == 200
    body2 = r2.json()
    assert body2["steps"] is not None
    assert len(body2["steps"]) == len(orig_steps)
    assert body2["steps"][0]["id"] == orig_steps[0]["id"]
    assert body2["steps"][0]["timer_minutes"] == orig_steps[0]["timer_minutes"]
    assert "(Bowl A)" in body2["steps"][0]["text"]
    assert "(Bowl Z)" not in body2["steps"][0]["text"]
    assert body2["prep_tasks"][0]["jit_placement"] == "upfront"
    assert body2["prep_tasks"][0]["jit_step_id"] == ""


def test_delete_version_reparents_recomputes_diff_and_updates_active(client: TestClient):
    created = client.post("/api/recipes", json=_sample_recipe_payload()).json()
    recipe_id = created["id"]
    v1_id = created["active_version"]["id"]
    v1_data = created["active_version"]["data"]

    # Cannot delete the only version of a recipe
    r_only = client.delete(f"/api/recipes/{recipe_id}/versions/{v1_id}")
    assert r_only.status_code == 400

    # Create v2 (from v1) and v3 (from v2)
    v2_data = {**v1_data, "title": "Chicken Korma v2", "servings": "6"}
    v2 = client.post(
        f"/api/recipes/{recipe_id}/versions",
        json={"parent_version_id": v1_id, "label": "More servings", "data": v2_data},
    ).json()
    v2_id = v2["id"]

    v3_data = {**v2_data, "title": "Chicken Korma v3", "cook_time_minutes": 45}
    v3 = client.post(
        f"/api/recipes/{recipe_id}/versions",
        json={"parent_version_id": v2_id, "label": "Longer simmer", "data": v3_data},
    ).json()
    v3_id = v3["id"]

    # Attach notes to v1 and v2
    n1 = client.post(
        f"/api/recipes/{recipe_id}/notes", json={"version_id": v1_id, "content": "Keep v1 note"}
    ).json()
    client.post(
        f"/api/recipes/{recipe_id}/notes", json={"version_id": v2_id, "content": "Delete v2 note"}
    )

    # Delete middle version v2 -> v3 should re-parent to v1 and recompute diff vs v1
    r_del_v2 = client.delete(f"/api/recipes/{recipe_id}/versions/{v2_id}")
    assert r_del_v2.status_code == 200
    assert r_del_v2.json() == {"deleted_version_id": v2_id, "current_version_id": v3_id}

    detail_after_v2 = client.get(f"/api/recipes/{recipe_id}").json()
    assert [v["id"] for v in detail_after_v2["versions"]] == [v1_id, v3_id]
    assert [n["id"] for n in detail_after_v2["notes"]] == [n1["id"]]
    active_v3 = detail_after_v2["active_version"]
    assert active_v3["parent_version_id"] == v1_id
    # Recomputed diff vs v1 should include BOTH servings (from v2) and cook_time_minutes (from v3)
    meta_fields = {m["field"] for m in active_v3["diff_from_parent"]["metadata"]}
    assert {"title", "servings", "cook_time_minutes"}.issubset(meta_fields)

    # Delete active version v3 -> current_version_id and recipe title fall back to parent v1
    r_del_v3 = client.delete(f"/api/recipes/{recipe_id}/versions/{v3_id}")
    assert r_del_v3.status_code == 200
    assert r_del_v3.json() == {"deleted_version_id": v3_id, "current_version_id": v1_id}

    detail_after_v3 = client.get(f"/api/recipes/{recipe_id}").json()
    assert detail_after_v3["current_version_id"] == v1_id
    assert detail_after_v3["title"] == v1_data["title"]

    # Create v4 from v1, then delete root v1 -> v4 becomes root with no parent or diff
    v4_data = {**v1_data, "title": "Chicken Korma v4"}
    v4 = client.post(
        f"/api/recipes/{recipe_id}/versions",
        json={"parent_version_id": v1_id, "label": "Fresh", "data": v4_data},
    ).json()
    v4_id = v4["id"]
    r_del_v1 = client.delete(f"/api/recipes/{recipe_id}/versions/{v1_id}")
    assert r_del_v1.status_code == 200
    assert r_del_v1.json()["current_version_id"] == v4_id

    v4_detail = client.get(f"/api/recipes/{recipe_id}/versions/{v4_id}").json()
    assert v4_detail["parent_version_id"] is None
    assert v4_detail["diff_from_parent"] is None

    # 404 on unknown version
    assert client.delete(f"/api/recipes/{recipe_id}/versions/does-not-exist").status_code == 404


def test_update_studio_diff_preview_draft_chat_and_draft_on_draft(client: TestClient, monkeypatch):
    created = client.post("/api/recipes", json=_sample_recipe_payload()).json()
    recipe_id = created["id"]
    v1_id = created["active_version"]["id"]
    v1_data = created["active_version"]["data"]

    # Mutate an unsaved working draft (double garlic amount, bump servings)
    working_draft = json.loads(json.dumps(v1_data))
    working_draft["servings"] = "6"
    working_draft["ingredients"][0]["amount"] = "8"

    # 1) Stateless diff preview computes structured diff without saving a new version
    r_preview = client.post(
        f"/api/recipes/{recipe_id}/versions/diff-preview",
        json={"base_version_id": v1_id, "proposed_data": working_draft},
    )
    assert r_preview.status_code == 200
    preview_body = r_preview.json()
    assert preview_body["base_version_id"] == v1_id
    assert preview_body["base_version_number"] == 1
    assert preview_body["diff"]["has_changes"] is True
    assert preview_body["diff"]["stats"]["ingredients_modified"] == 1
    assert len(client.get(f"/api/recipes/{recipe_id}").json()["versions"]) == 1

    # 2) Draft-aware chat injects unsaved working draft diff into system prompt
    captured_chat_messages: list[dict] = []

    async def fake_chat_stream(base_url, model, messages, temperature=0.6):
        captured_chat_messages.extend(messages)
        yield "Looks great — bumping to 6 servings pairs well with extra simmer time."

    monkeypatch.setattr(ollama_client, "chat_stream", fake_chat_stream)
    r_chat = client.post(
        f"/api/recipes/{recipe_id}/chat",
        json={
            "message": "Does my draft look balanced?",
            "version_id": v1_id,
            "draft_data": working_draft,
        },
    )
    assert r_chat.status_code == 200
    assert "Working Draft" in captured_chat_messages[0]["content"]
    assert "servings" in captured_chat_messages[0]["content"]

    # 3) Draft-on-draft passes the user's working draft into the LLM prompt and diffs vs base v1
    captured_draft_prompt: list[str] = []

    async def fake_draft_structured(base_url, model, messages, response_model, temperature=0.2):
        captured_draft_prompt.append(messages[-1]["content"])
        proposed = json.loads(json.dumps(working_draft))
        proposed["cook_time_minutes"] = 35
        return response_model(
            change_summary="Preserved 6 servings and extended cook time to 35m.",
            proposed_data=RecipeData.model_validate(proposed),
        )

    monkeypatch.setattr(ollama_client, "chat_structured", fake_draft_structured)
    r_draft = client.post(
        f"/api/recipes/{recipe_id}/versions/draft",
        json={
            "base_version_id": v1_id,
            "instruction": "Extend cook time to 35 minutes",
            "include_notes": True,
            "include_chat": True,
            "draft_data": working_draft,
        },
    )
    assert r_draft.status_code == 200
    draft_body = r_draft.json()
    assert "Working Draft" in captured_draft_prompt[0]
    meta_fields = {m["field"] for m in draft_body["diff"]["metadata"]}
    assert {"servings", "cook_time_minutes"}.issubset(meta_fields)
    assert draft_body["diff"]["stats"]["ingredients_modified"] == 1


def test_chat_draft_action_tag_prompt_and_stripping(client: TestClient, monkeypatch):
    from app.services.context_builder import strip_chat_action_tags

    # Basic, backtick-wrapped, multiline, multiple tags, nested brackets, adjacent inline code,
    # empty tags, and unclosed/truncated trailing tags.
    assert (
        strip_chat_action_tags(
            "Key changes:\n* Sugar: 2 tbsp\n\n[[DRAFT_VERSION: Increase sugar to 2 tbsp]]"
        )
        == "Key changes:\n* Sugar: 2 tbsp"
    )
    assert (
        strip_chat_action_tags("Try this:\n`[[draft_version: Add 45 g ground almonds]]`")
        == "Try this:"
    )
    assert (
        strip_chat_action_tags(
            "Use `180°C`[[DRAFT_VERSION: Bake at 180°C for 20 min]] for crisp edges."
        )
        == "Use `180°C` for crisp edges."
    )
    assert (
        strip_chat_action_tags(
            "Summary:\n[[DRAFT_VERSION: Increase sugar [2 tbsp]\nfor balance]]"
        )
        == "Summary:"
    )
    assert (
        strip_chat_action_tags(
            "Step 1 [[DRAFT_VERSION: First]] and step 2 [[DRAFT_VERSION: Second]]"
        )
        == "Step 1  and step 2"
    )
    assert strip_chat_action_tags("[[DRAFT_VERSION:   ]]") == ""
    assert (
        strip_chat_action_tags("Bump heat to `190°C`[[DRAFT_VERSION: Increase temp to 190°C]")
        == "Bump heat to `190°C`"
    )
    assert (
        strip_chat_action_tags("Cut passata\n[[DRAFT_VERSION: Cut passata to 350 g")
        == "Cut passata"
    )

    created = client.post("/api/recipes", json=_sample_recipe_payload()).json()
    recipe_id = created["id"]
    v1_id = created["active_version"]["id"]
    v1_data = created["active_version"]["data"]

    captured_system_prompts: list[str] = []
    chat_replies = iter(
        [
            "- **Sugar:** 1 tbsp -> 2 tbsp\n\n[[DRAFT_VERSION: Increase sugar to 2 tbsp for a sweeter finish]]",
            "[[DRAFT_VERSION: Add 2 extra cloves of garlic]]",
        ]
    )

    async def fake_chat_stream(base_url, model, messages, temperature=0.6):
        captured_system_prompts.append(messages[0]["content"])
        yield next(chat_replies)

    monkeypatch.setattr(ollama_client, "chat_stream", fake_chat_stream)

    # 1) Recipe detail chat includes Open Update Screen action guidance
    r_detail_chat = client.post(
        f"/api/recipes/{recipe_id}/chat",
        json={"message": "Draft the next version with more sugar", "version_id": v1_id},
    )
    assert r_detail_chat.status_code == 200
    assert "[[DRAFT_VERSION:" in captured_system_prompts[-1]
    assert "Open Update Screen & Draft" in captured_system_prompts[-1]

    # 2) Update page chat switches action guidance to Apply to Draft (and returns a tag-only reply)
    r_update_chat = client.post(
        f"/api/recipes/{recipe_id}/chat",
        json={
            "message": "Also bump garlic",
            "version_id": v1_id,
            "draft_data": v1_data,
        },
    )
    assert r_update_chat.status_code == 200
    assert "[[DRAFT_VERSION:" in captured_system_prompts[-1]
    assert "Apply to Draft" in captured_system_prompts[-1]

    # 3) Draft endpoint strips [[DRAFT_VERSION:...]] from chat history, omits tag-only assistant
    # messages, and does not inject chat action instructions into structured draft system_prompt
    captured_draft_messages: list[dict] = []

    async def fake_draft_structured(base_url, model, messages, response_model, temperature=0.2):
        captured_draft_messages.extend(messages)
        proposed = json.loads(json.dumps(v1_data))
        return response_model(
            change_summary="Increased sugar to 2 tbsp.",
            proposed_data=RecipeData.model_validate(proposed),
        )

    monkeypatch.setattr(ollama_client, "chat_structured", fake_draft_structured)
    r_draft = client.post(
        f"/api/recipes/{recipe_id}/versions/draft",
        json={
            "base_version_id": v1_id,
            "instruction": "Increase sugar to 2 tbsp",
            "include_notes": True,
            "include_chat": True,
        },
    )
    assert r_draft.status_code == 200
    assert "[[DRAFT_VERSION:" not in captured_draft_messages[0]["content"]
    assert "[[DRAFT_VERSION:" not in captured_draft_messages[-1]["content"]
    assert "Sugar:** 1 tbsp -> 2 tbsp" in captured_draft_messages[-1]["content"]
    # Tag-only assistant turn should be omitted rather than leaving an empty "ASSISTANT: " line
    assert "ASSISTANT: \n" not in captured_draft_messages[-1]["content"]
    assert not captured_draft_messages[-1]["content"].rstrip().endswith("ASSISTANT:")


def test_isolated_update_chat_and_incremental_diff(client: TestClient, monkeypatch):
    from app.services.context_builder import strip_chat_action_tags

    assert (
        strip_chat_action_tags(
            "Use `180°C`[[DRAFT_VERSION: First]] then `[[APPLY_DRAFT: Second]]`"
        )
        == "Use `180°C` then"
    )

    created = client.post("/api/recipes", json=_sample_recipe_payload()).json()
    recipe_id = created["id"]
    v1_id = created["active_version"]["id"]
    v1_data = created["active_version"]["data"]

    # Seed cooking chat with a message that must NOT leak into Update Chat
    async def fake_cooking_chat(base_url, model, messages, temperature=0.6):
        yield "Cooking chat reply: roast at 200°C."

    monkeypatch.setattr(ollama_client, "chat_stream", fake_cooking_chat)
    r_cook = client.post(
        f"/api/recipes/{recipe_id}/chat",
        json={"message": "Cooking question: how hot?", "version_id": v1_id},
    )
    assert r_cook.status_code == 200
    assert len(client.get(f"/api/recipes/{recipe_id}/chat").json()["messages"]) == 2

    # Working draft already modified servings -> 6
    working_draft = json.loads(json.dumps(v1_data))
    working_draft["servings"] = "6"

    captured_update_chat: list[dict] = []

    async def fake_update_chat(base_url, model, messages, temperature=0.6):
        captured_update_chat.extend(messages)
        yield "Updating the draft now.\n[[APPLY_DRAFT: Bump cook time to 45 min]]"

    monkeypatch.setattr(ollama_client, "chat_stream", fake_update_chat)
    r_upd = client.post(
        f"/api/recipes/{recipe_id}/chat/update",
        json={
            "message": "Update the draft to cook for 45 min",
            "version_id": v1_id,
            "draft_data": working_draft,
            "history": [
                {"role": "assistant", "content": "**Drafted v2 from v1**\nBumped servings to 6."},
            ],
        },
    )
    assert r_upd.status_code == 200
    assert "[[APPLY_DRAFT:" in captured_update_chat[0]["content"]
    assert "Working Draft" in captured_update_chat[0]["content"]
    # Isolated from cooking chat: no cooking chat message in payload, and DB chat_messages untouched
    all_update_text = "\n".join(m["content"] for m in captured_update_chat)
    assert "Cooking question: how hot?" not in all_update_text
    assert "Bumped servings to 6." in all_update_text
    assert len(client.get(f"/api/recipes/{recipe_id}/chat").json()["messages"]) == 2

    # Draft update using chat_history (isolated from DB chat) returns incremental_diff vs working_draft
    captured_draft_msgs: list[dict] = []

    async def fake_draft_structured(base_url, model, messages, response_model, temperature=0.2):
        captured_draft_msgs.extend(messages)
        proposed = json.loads(json.dumps(working_draft))
        proposed["cook_time_minutes"] = 45
        return response_model(
            change_summary="Extended cook time to 45 minutes.",
            proposed_data=RecipeData.model_validate(proposed),
        )

    monkeypatch.setattr(ollama_client, "chat_structured", fake_draft_structured)
    r_draft = client.post(
        f"/api/recipes/{recipe_id}/versions/draft",
        json={
            "base_version_id": v1_id,
            "instruction": "Bump cook time to 45 min",
            "include_notes": True,
            "include_chat": False,
            "draft_data": working_draft,
            "chat_history": [
                {"role": "assistant", "content": "Bumped servings to 6. [[APPLY_DRAFT: old]]"},
                {"role": "user", "content": "Update the draft to cook for 45 min"},
            ],
        },
    )
    assert r_draft.status_code == 200
    body = r_draft.json()
    # Cumulative diff vs v1 includes BOTH servings and cook_time_minutes
    assert {m["field"] for m in body["diff"]["metadata"]} == {"servings", "cook_time_minutes"}
    # Incremental diff vs working_draft includes ONLY cook_time_minutes
    assert body["incremental_diff"] is not None
    assert {m["field"] for m in body["incremental_diff"]["metadata"]} == {"cook_time_minutes"}
    # Draft prompt saw Update Chat history (tag-stripped) and NOT cooking chat
    assert "Bumped servings to 6." in captured_draft_msgs[-1]["content"]
    assert "[[APPLY_DRAFT:" not in captured_draft_msgs[-1]["content"]
    assert "Cooking question: how hot?" not in captured_draft_msgs[-1]["content"]


def test_draft_version_returns_descriptive_suggested_label_and_fallback(
    client: TestClient, monkeypatch
):
    created = client.post("/api/recipes", json=_sample_recipe_payload()).json()
    recipe_id = created["id"]
    v1_id = created["active_version"]["id"]
    v1_data = created["active_version"]["data"]

    # 1) LLM returns a descriptive label with a v-prefix and punctuation -> cleaned cleanly
    async def fake_draft_with_label(base_url, model, messages, response_model, temperature=0.2):
        proposed = json.loads(json.dumps(v1_data))
        proposed["ingredients"][0]["amount"] = "6"
        return response_model(
            version_label='v2 — "Extra Garlicky Broth."',
            change_summary="Increased garlic for a punchier broth.",
            proposed_data=RecipeData.model_validate(proposed),
        )

    monkeypatch.setattr(ollama_client, "chat_structured", fake_draft_with_label)
    r1 = client.post(
        f"/api/recipes/{recipe_id}/versions/draft",
        json={"base_version_id": v1_id, "instruction": "Add more garlic", "include_chat": False},
    )
    assert r1.status_code == 200
    assert r1.json()["suggested_label"] == "Extra Garlicky Broth"

    # 2) LLM returns generic "AI-refined" -> rejected and falls back to diff-derived label
    async def fake_draft_generic_label(base_url, model, messages, response_model, temperature=0.2):
        proposed = json.loads(json.dumps(v1_data))
        proposed["servings"] = "6"
        return response_model(
            version_label="AI-refined",
            change_summary="Scaled recipe up to 6 servings.",
            proposed_data=RecipeData.model_validate(proposed),
        )

    monkeypatch.setattr(ollama_client, "chat_structured", fake_draft_generic_label)
    r2 = client.post(
        f"/api/recipes/{recipe_id}/versions/draft",
        json={"base_version_id": v1_id, "instruction": "Scale to 6", "include_chat": False},
    )
    assert r2.status_code == 200
    assert r2.json()["suggested_label"] == "Scaled to 6 Servings"

    # 3) LLM returns None for version_label -> gracefully falls back to ingredient diff label
    async def fake_draft_null_label(base_url, model, messages, response_model, temperature=0.2):
        proposed = json.loads(json.dumps(v1_data))
        proposed["ingredients"][0]["amount"] = "8"
        return response_model(
            version_label=None,
            change_summary="Doubled garlic.",
            proposed_data=RecipeData.model_validate(proposed),
        )

    monkeypatch.setattr(ollama_client, "chat_structured", fake_draft_null_label)
    r3 = client.post(
        f"/api/recipes/{recipe_id}/versions/draft",
        json={"base_version_id": v1_id, "instruction": "Double garlic", "include_chat": False},
    )
    assert r3.status_code == 200
    assert r3.json()["suggested_label"] == "Tweaked Garlic"

    # 4) Unit edge cases: punctuation outside quotes, no-change diffs, clamping, dedupe, non-scalar coercion
    from app.services.version_drafter import (
        _DraftVersionEnvelope,
        _clamp_label,
        _derive_fallback_label,
        normalize_draft_label as _normalize_draft_label,
    )
    from app.schemas import IngredientDiff, IngredientItem, RecipeDiff

    changed_diff = RecipeDiff(
        has_changes=True,
        ingredients=IngredientDiff(
            added=[
                IngredientItem(id="ing_a", amount="1", unit="tsp", item="salt"),
                IngredientItem(id="ing_b", amount="1", unit="tsp", item="Salt"),
            ]
        ),
    )
    noop_diff = RecipeDiff(has_changes=False)

    assert _normalize_draft_label('v2 — "Extra Garlicky Broth".', changed_diff) == "Extra Garlicky Broth"
    assert _normalize_draft_label("v3", changed_diff) == "Added Salt"
    assert _normalize_draft_label("v2 - AI-refined", changed_diff) == "Added Salt"
    assert _normalize_draft_label("Sweeter Sauce", noop_diff) == ""
    assert _derive_fallback_label(changed_diff) == "Added Salt"

    # Clamping preserves exact word boundary and strips dangling "&"
    assert _clamp_label("Added Extra Virgin Olive Oil & Freshly Crushed Black Peppercorns Here", 31) == "Added Extra Virgin Olive Oil"
    assert len(_clamp_label("a " * 40, 60)) <= 60

    env_bool = _DraftVersionEnvelope(
        version_label=False,
        change_summary="Tweaked.",
        proposed_data=RecipeData.model_validate(v1_data),
    )
    assert env_bool.version_label == ""
    env_list = _DraftVersionEnvelope(
        version_label=["bad"],
        change_summary="Tweaked.",
        proposed_data=RecipeData.model_validate(v1_data),
    )
    assert env_list.version_label == ""


def test_chat_history_strips_action_tags_and_skips_tag_only_assistant_turns(client: TestClient, monkeypatch):
    from app.services import llm_client

    created = client.post("/api/recipes", json=_sample_recipe_payload()).json()
    rid = created["id"]
    vid = created["active_version"]["id"]

    seen_histories: list[list[dict[str, str]]] = []
    replies = iter([
        "Add extra garlic! [[DRAFT_VERSION: Add 2 extra cloves of garlic]]",
        "[[DRAFT_VERSION: Switch to rigatoni]]",
        "All set!",
    ])

    async def fake_stream(config, messages, temperature=0.6):
        seen_histories.append([m for m in messages if m["role"] != "system"])
        yield next(replies)

    monkeypatch.setattr(llm_client, "chat_stream", fake_stream)

    assert client.post(f"/api/recipes/{rid}/chat", json={"message": "More garlic?", "version_id": vid}).status_code == 200
    assert client.post(f"/api/recipes/{rid}/chat", json={"message": "Pasta swap?", "version_id": vid}).status_code == 200
    assert client.post(f"/api/recipes/{rid}/chat", json={"message": "Ready?", "version_id": vid}).status_code == 200

    # Turn 3 must receive cleaned text from Turn 1 and completely omit Turn 2's tag-only assistant turn
    turn3_history = seen_histories[2]
    assert all("[[DRAFT_VERSION:" not in m["content"] for m in turn3_history)
    assistant_turns = [m["content"] for m in turn3_history if m["role"] == "assistant"]
    assert assistant_turns == ["Add extra garlic!"]
