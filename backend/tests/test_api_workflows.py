from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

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
    with TestClient(app) as tc:
        yield tc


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
    # 1. Create recipe (v1)
    r_create = client.post("/api/recipes", json=_sample_recipe_payload())
    assert r_create.status_code == 201
    detail = r_create.json()
    recipe_id = detail["id"]
    v1 = detail["active_version"]
    assert v1["version_number"] == 1
    assert len(v1["data"]["ingredients"]) == 2
    assert v1["data"]["ingredients"][0]["id"].startswith("ing_")

    # 2. Add a cook note pinned to v1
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
    assert r_note1.json()["version_number"] == 1

    # 3. Create v2 preserving stable IDs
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

    # 4. Compare v1 -> v2 explicitly via /compare
    r_cmp = client.get(f"/api/recipes/{recipe_id}/compare", params={"from": v1["id"], "to": v2["id"]})
    assert r_cmp.status_code == 200
    cmp_data = r_cmp.json()
    assert "Doubled garlic" in cmp_data["summary_text"]
    assert cmp_data["diff"]["has_changes"] is True

    # 5. List recipes with search & tag filters
    r_list = client.get("/api/recipes", params={"q": "garlic", "tag": "pasta"})
    assert r_list.status_code == 200
    items = r_list.json()
    assert len(items) == 1
    assert items[0]["current_version_number"] == 2
    assert items[0]["versions_count"] == 2
    assert items[0]["notes_count"] == 1
    assert items[0]["latest_rating"] == 3

    # 6. Activate v1 again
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

    # Now test URL JSON-LD fallback when Ollama is temporarily unreachable
    async def fake_fetch_url(_url: str):
        return (
            "Title: Classic Pancakes",
            {
                "@type": "Recipe",
                "name": "Classic Pancakes",
                "recipeYield": "4",
                "prepTime": "PT10M",
                "cookTime": "PT15M",
                "recipeIngredient": ["1 cup flour", "1 cup milk"],
                "recipeInstructions": [{"@type": "HowToStep", "text": "Whisk and cook on griddle."}],
            },
        )

    async def failing_ollama(**kwargs):
        raise ollama_client.OllamaError("Connection refused")

    monkeypatch.setattr(scraper, "fetch_url_content", fake_fetch_url)
    monkeypatch.setattr(ollama_client, "chat_structured", failing_ollama)

    resp_url = client.post("/api/ingest/parse", json={"url": "https://example.com/pancakes"})
    assert resp_url.status_code == 200
    body_url = resp_url.json()
    assert body_url["extraction_method"] == "jsonld_fallback"
    assert body_url["data"]["title"] == "Classic Pancakes"
    assert len(body_url["data"]["ingredients"]) == 2


def test_streaming_chat_and_draft_version(client: TestClient, monkeypatch):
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

    # Verify the system prompt passed to Ollama actually contained the v1 note!
    assert captured_messages[0]["role"] == "system"
    assert "Needs lemon zest at the end" in captured_messages[0]["content"]

    # Verify persistence in GET /chat
    hist = client.get(f"/api/recipes/{recipe_id}/chat").json()
    assert len(hist["messages"]) == 2
    assert hist["messages"][0]["role"] == "user"
    assert hist["messages"][1]["role"] == "assistant"
    assert "lemon zest" in hist["messages"][1]["content"]
    assert hist["context_summary"]["notes_count"] == 1

    # Test AI Draft Next Version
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


def test_settings_update_and_persistence(client: TestClient):
    r_put = client.put(
        "/api/settings",
        json={"ollama_base_url": "http://192.168.1.50:11434/", "ollama_model": "qwen4:32b"},
    )
    assert r_put.status_code == 200
    assert r_put.json()["ollama_base_url"] == "http://192.168.1.50:11434"
    assert r_put.json()["ollama_model"] == "qwen4:32b"

    r_get = client.get("/api/settings")
    assert r_get.json()["ollama_base_url"] == "http://192.168.1.50:11434"
