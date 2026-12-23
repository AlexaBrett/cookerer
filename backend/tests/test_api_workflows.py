from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import Recipe, RecipeVersion
from app.schemas import IngredientItem, PrepTaskItem, RecipeData, StepItem
from app.services import llm_client, ollama_client, scraper
from tests.conftest import parse_sse_events, sample_recipe_payload as _sample_recipe_payload, seed_recipe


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
    async def fake_fetch_url(_url: str, *, transport=None):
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
    assert body_url["parity_verified"] is False
    assert body_url["data"]["title"] == "Classic & Fluffy Pancakes"
    assert [i["item"] for i in body_url["data"]["ingredients"]] == ["1 cup flour", "1 cup milk"]
    assert body_url["data"]["steps"][0]["text"] == "Whisk & cook."


def test_ingest_parse_unverified_parity_notes(client: TestClient, monkeypatch):
    async def fake_unverified_structured(*, base_url, model, messages, response_model, temperature=0.1):
        if response_model is RecipeData:
            return RecipeData(
                title="Garlic Pasta",
                ingredients=[IngredientItem(item="garlic", amount="2", unit="cloves")],
                prep_tasks=[PrepTaskItem(text="Mince garlic", bowl="Garlic")],
                steps=[StepItem(text="Fry garlic (Bowl A) 2 min.", timer_minutes=2)],
                cookbook_steps=[StepItem(text="Mince and fry garlic 5 min.", timer_minutes=5)],
            )
        return response_model(matches=False, discrepancies=["Timer mismatch: 2 min vs 5 min."])

    monkeypatch.setattr(ollama_client, "chat_structured", fake_unverified_structured)
    r_unverified = client.post("/api/ingest/parse", json={"text": "2 cloves garlic, fry 2 min."})
    assert r_unverified.status_code == 200
    body = r_unverified.json()
    assert body["parity_verified"] is False
    assert body["parity_notes"] == ["Timer mismatch: 2 min vs 5 min."]


def test_settings_validation_and_liveness(client: TestClient):
    assert client.get("/api/health/live").json() == {"status": "ok"}

    # Invalid scheme, blank URLs, invalid port, malformed origin/IDNA chars, and cloud metadata IP rejected
    assert client.put("/api/settings", json={"ollama_base_url": ""}).status_code == 422
    assert client.put("/api/settings", json={"openai_base_url": ""}).status_code == 422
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


def test_notes_crud_and_chat_clear_rollback(client: TestClient, monkeypatch):
    rid, v1_id = seed_recipe(client)
    v2_id = client.post(
        f"/api/recipes/{rid}/versions",
        json={"parent_version_id": v1_id, "label": "v2", "data": {"title": "Tomato Soup", "ingredients": [{"item": "tomatoes"}], "steps": [{"text": "Simmer"}]}},
    ).json()["id"]

    n1 = client.post(f"/api/recipes/{rid}/notes", json={"version_id": v1_id, "content": "Needs basil", "rating": 4}).json()
    n2 = client.post(f"/api/recipes/{rid}/notes", json={"version_id": v2_id, "content": "Spot on", "rating": 5}).json()
    assert {n["id"] for n in client.get(f"/api/recipes/{rid}/notes").json()} == {n1["id"], n2["id"]}
    assert [n["id"] for n in client.get(f"/api/recipes/{rid}/notes", params={"version_id": v2_id}).json()] == [n2["id"]]
    assert client.get(f"/api/recipes/{rid}/notes", params={"version_id": "missing-v"}).status_code == 404
    assert client.get("/api/recipes/missing-r/notes").status_code == 404
    assert client.delete(f"/api/notes/{n1['id']}").status_code == 204
    assert client.delete("/api/notes/nonexistent").status_code == 404

    async def ok_stream(*_a, **_k):
        yield "Try adding fresh basil."

    monkeypatch.setattr(ollama_client, "chat_stream", ok_stream)
    assert client.post(f"/api/recipes/{rid}/chat", json={"message": "Tips?", "version_id": v1_id}).status_code == 200
    assert client.delete(f"/api/recipes/{rid}/chat").status_code == 204
    assert client.get(f"/api/recipes/{rid}/chat").json()["messages"] == []
    assert client.delete("/api/recipes/unknown/chat").status_code == 404

    async def midstream_fail(*_a, **_k):
        yield "Partial "
        raise llm_client.LLMError("Upstream dropped mid-stream")

    monkeypatch.setattr(ollama_client, "chat_stream", midstream_fail)
    r_err = client.post(f"/api/recipes/{rid}/chat", json={"message": "Rollback?", "version_id": v1_id})
    assert any(e.get("type") == "error" and "dropped mid-stream" in e.get("error", "") for e in parse_sse_events(r_err.text))
    assert client.get(f"/api/recipes/{rid}/chat").json()["messages"] == []


def test_version_creation_concurrent_integrity_conflict_returns_409(client: TestClient, monkeypatch):
    rid, v1_id = seed_recipe(client)
    real_commit = Session.commit
    called = {"raised": False}

    def flaky_commit(self):
        if not called["raised"]:
            called["raised"] = True
            raise IntegrityError("INSERT INTO recipe_versions ...", {}, Exception("UNIQUE constraint failed"))
        return real_commit(self)

    monkeypatch.setattr(Session, "commit", flaky_commit)
    conflict = client.post(
        f"/api/recipes/{rid}/versions",
        json={"parent_version_id": v1_id, "data": {"title": "Tomato Soup", "ingredients": [{"item": "salt"}], "steps": [{"text": "Stir"}]}},
    )
    assert conflict.status_code == 409
    assert "concurrently" in conflict.json()["detail"].lower()


def test_settings_models_endpoint_success_override_and_502(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    seen_urls: list[str] = []

    async def fake_list_models(base_url: str, **_kwargs):
        seen_urls.append(base_url)
        if "broken" in base_url:
            raise ollama_client.OllamaError("Connection refused")
        return [{"name": "llama3:8b", "size": 4_000_000_000, "parameter_size": "8B", "quantization_level": "Q4_K_M"}]

    monkeypatch.setattr(ollama_client, "list_models", fake_list_models)

    r_default = client.get("/api/settings/models")
    assert r_default.status_code == 200, r_default.text
    body_default = r_default.json()
    assert body_default["models"][0]["name"] == "llama3:8b"
    assert body_default["models"][0]["parameter_size"] == "8B"

    r_override = client.get("/api/settings/models", params={"base_url": "http://192.168.1.50:11434"})
    assert r_override.status_code == 200
    assert r_override.json()["base_url"] == "http://192.168.1.50:11434"
    assert seen_urls[-1] == "http://192.168.1.50:11434"

    r_err = client.get("/api/settings/models", params={"base_url": "http://broken.local:11434"})
    assert r_err.status_code == 502
    assert "Connection refused" in r_err.json()["detail"]


def test_notes_and_version_delete_validation_edges(client: TestClient):
    rid, vid = seed_recipe(
        client,
        data={
            "title": "Tomato Soup",
            "servings": "4",
            "ingredients": [{"id": "ing_tom", "item": "tomatoes", "amount": "500", "unit": "g"}],
            "steps": [{"id": "step_sim", "text": "Simmer tomatoes.", "timer_minutes": 15}],
        },
    )
    assert client.get(f"/api/recipes/{rid}/notes?version_id=").status_code == 200
    assert client.get(f"/api/recipes/{rid}?version_id=").status_code == 200
    assert client.delete(f"/api/recipes/{rid}/versions/{vid}").status_code == 400
    assert client.delete(f"/api/recipes/{rid}/versions/%20").status_code == 404
    assert client.post(f"/api/recipes/{rid}/versions/%20/activate").status_code == 404

    bad = client.post(
        f"/api/recipes/{rid}/notes",
        json={"version_id": vid, "content": "Too salty", "target_type": "ingredient", "target_id": "ing_missing"},
    )
    assert bad.status_code == 422
    ok = client.post(
        f"/api/recipes/{rid}/notes",
        json={"version_id": vid, "content": "Ripe ones worked great", "target_type": "ingredient", "target_id": "ing_tom"},
    )
    assert ok.status_code == 201


def test_corrupt_recipe_data_json_list_resilience(client_with_session):
    tc, SessionLocal = client_with_session
    rid, vid = seed_recipe(tc)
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

    # GET /api/recipes/{id}/versions lists summaries cleanly
    versions_resp = tc.get(f"/api/recipes/{rid}/versions")
    assert versions_resp.status_code == 200
    assert [v["id"] for v in versions_resp.json()] == [vid]
