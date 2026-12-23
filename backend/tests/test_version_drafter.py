from __future__ import annotations

import json

from fastapi.testclient import TestClient

from app.schemas import IngredientDiff, IngredientItem, RecipeData, RecipeDiff, StepItem
from app.services import ollama_client, prep_planner
from app.services.version_drafter import (
    _DraftVersionEnvelope,
    _clamp_label,
    _derive_fallback_label,
    normalize_draft_label as _normalize_draft_label,
)
from tests.conftest import sample_recipe_payload as _sample_recipe_payload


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


def test_recipe_schema_and_prep_planner_guard_oversized_ints_and_long_digit_strings():
    huge = 10**400
    recipe = RecipeData.model_validate(
        {
            "title": "Slow Brisket",
            "prep_time_minutes": huge,
            "cook_time_minutes": huge,
            "ingredients": [{"item": "brisket", "amount": "2", "unit": "kg"}],
            "prep_tasks": [
                {
                    "text": "Season brisket",
                    "estimated_minutes": huge,
                    "ingredient_ids": ["9" * 5000],
                    "jit_placement": "during_step",
                    "jit_step_id": "9" * 5000,
                }
            ],
            "steps": [{"text": "Smoke low and slow.", "timer_minutes": huge}],
        }
    )
    assert recipe.prep_time_minutes == 100_800
    assert recipe.cook_time_minutes == 100_800
    assert recipe.prep_tasks[0].estimated_minutes == 1440
    assert recipe.steps[0].timer_minutes == 1440

    # 5000-digit refs in prep_tasks must not trigger Python int_max_str_digits ValueError
    normalized = prep_planner.ensure_item_ids(recipe)
    assert normalized.prep_tasks[0].id.startswith("prep_")
    assert normalized.prep_tasks[0].ingredient_ids == []
