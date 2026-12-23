from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.config import LLMConfig
from app.schemas import IngredientItem, PrepTaskItem, RecipeData, StepItem
from app.services.prep_planner import ensure_item_ids
from app.services import llm_client, mode_parity, ollama_client
from app.services.context_builder import format_recipe_markdown
from app.services.diff_engine import compute_recipe_diff, format_diff_for_llm
from tests.conftest import seed_recipe


def test_cookbook_steps_ids_bowl_stripping_diff_and_markdown():
    v1 = ensure_item_ids(
        RecipeData(
            title="Chicken Korma",
            ingredients=[IngredientItem(id="ing_1", item="chicken thighs", amount="1", unit="kg")],
            prep_tasks=[
                PrepTaskItem(
                    id="prep_1",
                    text="Cube chicken and marinate in yoghurt 1 hour",
                    bowl="Chicken Marinade",
                    bowl_color="terracotta",
                )
            ],
            steps=[StepItem(id="step_1", text="Brown chicken (Bowl A) for 8 minutes.", timer_minutes=8)],
            cookbook_steps=[
                # Duplicate ID with step_1 and accidental (Bowl A) ref must both be cleaned
                StepItem(
                    id="step_1",
                    text="Cut chicken and marinate (Bowl A) in yoghurt for 1 hour.",
                    timer_minutes=60,
                ),
                StepItem(id="", text="Heat ghee and brown the marinated chicken for 8 minutes.", timer_minutes=8),
            ],
            mode_sync_stale="invalid_value",  # type: ignore[arg-type]
        )
    )

    assert v1.mode_sync_stale == ""
    assert v1.cookbook_steps[0].id != v1.steps[0].id
    assert v1.cookbook_steps[0].id.startswith("cstep_")
    assert v1.cookbook_steps[1].id.startswith("cstep_")
    assert "(Bowl A)" not in v1.cookbook_steps[0].text

    md = format_recipe_markdown(v1, 1, "Initial")
    assert "## Cookbook Method (Prose / Non-Mise-en-Place)" in md
    assert "Cut chicken and marinate in yoghurt for 1 hour." in md

    v2 = v1.model_copy(deep=True)
    v2.cookbook_steps[1].text = "Heat ghee and brown the marinated chicken for 10 minutes."
    v2.cookbook_steps[1].timer_minutes = 10

    diff = compute_recipe_diff(v1, v2)
    assert diff.has_changes is True
    assert diff.stats["cookbook_steps_modified"] == 1
    assert len(diff.cookbook_steps.modified) == 1
    assert diff.cookbook_steps.modified[0].timer_changed == {"before": 8, "after": 10}
    summary = format_diff_for_llm(diff, "v1", "v2")
    assert "Cookbook step 2 modified" in summary
    assert "[timer: 8m -> 10m]" in summary


@pytest.mark.asyncio
async def test_verify_and_reconcile_modes_fixes_skipped_marinade_and_respects_authoritative(monkeypatch):
    cfg = LLMConfig(
        provider="ollama",
        ollama_base_url="http://localhost:11434",
        ollama_model="llama3",
        gemini_api_key="",
        gemini_model="gemini-2.5-flash",
    )
    candidate = RecipeData(
        title="Chicken Korma",
        ingredients=[IngredientItem(id="ing_1", item="chicken thighs", amount="1", unit="kg")],
        prep_tasks=[
            PrepTaskItem(
                id="prep_1",
                text="Toss chicken with yoghurt and refrigerate 1 hour",
                bowl="Chicken Marinade",
                bowl_color="terracotta",
                estimated_minutes=60,
                jit_placement="upfront",
            )
        ],
        steps=[StepItem(id="step_1", text="Brown chicken (Bowl A).", timer_minutes=8)],
        cookbook_steps=[StepItem(id="cstep_1", text="Brown the chicken in ghee.", timer_minutes=8)],
    )

    async def fake_audit_fix(config, messages, response_model, temperature=0.1):
        return response_model(
            matches=False,
            discrepancies=["Cookbook steps omitted the 1-hour yoghurt marinade."],
            corrected_cookbook_steps=[
                StepItem(
                    id="",
                    text="Toss chicken (Bowl A) with yoghurt and refrigerate for 1 hour.",
                    timer_minutes=60,
                ),
                StepItem(id="cstep_1", text="Brown the marinated chicken in ghee.", timer_minutes=8),
            ],
        )

    monkeypatch.setattr(llm_client, "chat_structured", fake_audit_fix)
    reconciled, verified, notes = await mode_parity.verify_and_reconcile_modes(
        cfg, candidate, original_source="Marinate chicken 1 hour, then brown.", authoritative="both"
    )
    assert verified is True
    assert notes == ["Cookbook steps omitted the 1-hour yoghurt marinade."]
    assert len(reconciled.cookbook_steps) == 2
    assert "refrigerate for 1 hour" in reconciled.cookbook_steps[0].text
    assert "(Bowl A)" not in reconciled.cookbook_steps[0].text

    # When authoritative="cookbook", corrected_cookbook_steps MUST NOT overwrite user's cookbook prose
    kept, verified2, _ = await mode_parity.verify_and_reconcile_modes(
        cfg, candidate, authoritative="cookbook"
    )
    assert verified2 is False
    assert len(kept.cookbook_steps) == 1
    assert kept.cookbook_steps[0].text == "Brown the chicken in ghee."

    # Audit returning corrected_prep_tasks without id/ingredient_ids restores existing metadata
    async def fake_audit_prep_fix(config, messages, response_model, temperature=0.1):
        return response_model(
            matches=False,
            discrepancies=["Prep bowl needed salt."],
            corrected_prep_tasks=[
                PrepTaskItem(
                    id="",
                    text="Toss chicken with yoghurt and refrigerate 1 hour",
                    bowl="Chicken Marinade",
                    ingredient_ids=[],
                )
            ],
        )

    monkeypatch.setattr(llm_client, "chat_structured", fake_audit_prep_fix)
    cand_with_ing = candidate.model_copy(
        update={
            "prep_tasks": [
                candidate.prep_tasks[0].model_copy(update={"ingredient_ids": ["ing_1"]})
            ]
        }
    )
    restored, verified_prep, _ = await mode_parity.verify_and_reconcile_modes(
        cfg, cand_with_ing, authoritative="both"
    )
    assert verified_prep is True
    assert restored.prep_tasks[0].id == "prep_1"
    assert restored.prep_tasks[0].ingredient_ids == ["ing_1"]
    assert restored.prep_tasks[0].bowl_color == "terracotta"

    # Fail-safe fallback when parity LLM call errors
    async def fake_audit_error(config, messages, response_model, temperature=0.1):
        raise llm_client.LLMError("timeout")

    monkeypatch.setattr(llm_client, "chat_structured", fake_audit_error)
    fallback, verified3, notes3 = await mode_parity.verify_and_reconcile_modes(cfg, candidate)
    assert verified3 is False
    assert notes3 == []
    assert fallback.cookbook_steps[0].text == "Brown the chicken in ghee."


def test_sync_modes_endpoint_both_directions(client: TestClient, monkeypatch):
    calls: list[str] = []

    async def fake_ollama_structured(base_url, model, messages, response_model, temperature=0.2):
        fields = response_model.model_fields
        if "prep_tasks" in fields and "steps" in fields:
            calls.append("sync_mise")
            # Ensure stale Mise en Place steps and noisy empty "## Steps" header were omitted
            assert "(Bowl Z)" not in messages[1]["content"]
            assert "## Steps" not in messages[1]["content"]
            return response_model(
                prep_tasks=[
                    PrepTaskItem(
                        text="Cube chicken and marinate in yoghurt 1 hour",
                        bowl="Chicken Marinade",
                        bowl_color="terracotta",
                        estimated_minutes=60,
                        jit_placement="during_step",  # must be demoted to upfront by guardrail!
                        jit_step_id="1",
                    )
                ],
                steps=[StepItem(id="", text="Brown chicken (Bowl A) for 8 minutes.", timer_minutes=8)],
            )
        if "cookbook_steps" in fields:
            calls.append("sync_cookbook")
            return response_model(
                cookbook_steps=[
                    StepItem(
                        id="",
                        text="Cube chicken (Bowl A) and marinate in yoghurt for 1 hour.",
                        timer_minutes=60,
                    ),
                    StepItem(id="", text="Brown the marinated chicken for 8 minutes.", timer_minutes=8),
                ]
            )
        if "matches" in fields:
            calls.append("parity_audit")
            return response_model(matches=True, discrepancies=[])
        raise AssertionError(f"Unexpected response_model fields: {sorted(fields)}")

    monkeypatch.setattr(ollama_client, "chat_structured", fake_ollama_structured)

    # 1) Sync cookbook -> mise_en_place
    r1 = client.post(
        "/api/recipes/sync-modes",
        json={
            "source_mode": "cookbook",
            "data": {
                "title": "Korma",
                "ingredients": [{"id": "ing_1", "item": "chicken", "amount": "1", "unit": "kg"}],
                "prep_tasks": [],
                "steps": [{"id": "step_old", "text": "Old stale step (Bowl Z)", "timer_minutes": 5}],
                "cookbook_steps": [
                    {"id": "cstep_1", "text": "Marinate chicken 1 hour.", "timer_minutes": 60},
                    {"id": "cstep_2", "text": "Brown chicken 8 minutes.", "timer_minutes": 8},
                ],
                "mode_sync_stale": "mise_en_place",
            },
        },
    )
    assert r1.status_code == 200
    body1 = r1.json()
    assert body1["parity_verified"] is True
    assert body1["data"]["mode_sync_stale"] == ""
    assert body1["data"]["prep_tasks"][0]["jit_placement"] == "upfront"
    assert "(Bowl A)" in body1["data"]["steps"][0]["text"]
    assert calls == ["sync_mise", "parity_audit"]

    # 2) Sync mise_en_place -> cookbook
    calls.clear()
    r2 = client.post(
        "/api/recipes/sync-modes",
        json={
            "source_mode": "mise_en_place",
            "data": {
                **body1["data"],
                "mode_sync_stale": "cookbook",
            },
        },
    )
    assert r2.status_code == 200
    body2 = r2.json()
    assert body2["parity_verified"] is True
    assert body2["data"]["mode_sync_stale"] == ""
    assert len(body2["data"]["cookbook_steps"]) == 2
    assert "(Bowl A)" not in body2["data"]["cookbook_steps"][0]["text"]
    assert calls == ["sync_cookbook", "parity_audit"]

    # 3) Empty LLM output must return 502 instead of silently clearing mode_sync_stale
    async def fake_empty_sync(base_url, model, messages, response_model, temperature=0.2):
        return response_model()

    monkeypatch.setattr(ollama_client, "chat_structured", fake_empty_sync)
    r3 = client.post(
        "/api/recipes/sync-modes",
        json={"source_mode": "mise_en_place", "data": {**body1["data"], "mode_sync_stale": "cookbook"}},
    )
    assert r3.status_code == 502


def test_prep_planner_forces_30_min_advance_prep_and_shared_bowl_upfront():
    recipe = RecipeData(
        title="Slow Braise",
        ingredients=[IngredientItem(id="ing_1", item="beef")],
        prep_tasks=[
            PrepTaskItem(id="p1", text="Rest beef with salt", bowl="Beef", estimated_minutes=30, jit_placement="during_step", jit_step_id="step_1"),
            PrepTaskItem(id="p2", text="Pat beef dry", bowl="Beef", estimated_minutes=2, jit_placement="during_step", jit_step_id="step_1"),
            PrepTaskItem(id="p3", text="Chop parsley", bowl="Garnish", estimated_minutes=3, jit_placement="during_step", jit_step_id="step_1"),
        ],
        steps=[
            StepItem(id="step_1", text="Simmer broth", timer_minutes=45),
            StepItem(id="step_2", text="Add (Bowl A) and finish with (Bowl B)"),
        ],
    )
    by_id = {p.id: p for p in ensure_item_ids(recipe).prep_tasks}
    assert by_id["p1"].jit_placement == "upfront" and by_id["p1"].jit_step_id == ""
    assert by_id["p2"].jit_placement == "upfront" and by_id["p2"].jit_step_id == ""
    assert by_id["p3"].jit_placement == "during_step" and by_id["p3"].jit_step_id == "step_1"


@pytest.mark.asyncio
async def test_mode_parity_3pass_step_ids_empty_prep_safety_and_cookbook_prep_id_preservation(
    monkeypatch: pytest.MonkeyPatch,
):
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
    async def fake_audit_clear_prep(config, messages, response_model, temperature=0.1):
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

    monkeypatch.setattr(llm_client, "chat_structured", fake_audit_clear_prep)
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

    # sync_recipe_modes("cookbook") preserves prep_task IDs & ingredient_ids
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
    synced, verified_sync, _ = await mode_parity.sync_recipe_modes(cfg, base, source_mode="cookbook")
    assert verified_sync is True
    assert synced.prep_tasks[0].id == "prep_keep"
    assert synced.prep_tasks[0].ingredient_ids == ["ing_tom"]


def test_sync_modes_endpoint_rejects_empty_source_steps_with_422(client: TestClient):
    r_empty_cb = client.post(
        "/api/recipes/sync-modes",
        json={
            "source_mode": "cookbook",
            "data": {
                "title": "Soup",
                "steps": [{"id": "s1", "text": "Simmer."}],
                "cookbook_steps": [],
            },
        },
    )
    assert r_empty_cb.status_code == 422

    r_empty_mise = client.post(
        "/api/recipes/sync-modes",
        json={
            "source_mode": "mise_en_place",
            "data": {
                "title": "Soup",
                "steps": [],
                "cookbook_steps": [{"id": "cs1", "text": "Simmer."}],
            },
        },
    )
    assert r_empty_mise.status_code == 422


@pytest.mark.asyncio
async def test_parity_audit_does_not_wipe_prep_tasks_when_steps_still_reference_bowls(monkeypatch):
    cfg = llm_client.LLMConfig(provider="ollama", ollama_base_url="http://127.0.0.1:11434", ollama_model="test")
    candidate = RecipeData(
        title="Garlic Pasta",
        ingredients=[IngredientItem(id="ing_1", item="garlic", amount="3", unit="cloves")],
        prep_tasks=[PrepTaskItem(id="prep_1", text="Mince garlic", bowl="Garlic", bowl_color="amber", ingredient_ids=["ing_1"])],
        steps=[StepItem(id="step_1", text="Fry garlic (Bowl A) for 2 minutes.", timer_minutes=2)],
        cookbook_steps=[StepItem(id="cstep_1", text="Mince and fry garlic for 3 minutes.", timer_minutes=3)],
    )

    async def fake_audit_empty_prep_list(config, messages, response_model, temperature=0.1):
        return response_model(
            matches=False,
            discrepancies=["Timer mismatch (2 min vs 3 min)."],
            corrected_prep_tasks=[],  # LLM accidentally returned [] instead of null
            corrected_steps=[StepItem(id="step_1", text="Fry garlic (Bowl A) for 3 minutes.", timer_minutes=3)],
        )

    monkeypatch.setattr(llm_client, "chat_structured", fake_audit_empty_prep_list)
    reconciled, verified, _ = await mode_parity.verify_and_reconcile_modes(cfg, candidate, authoritative="both")
    assert verified is False
    assert len(reconciled.prep_tasks) == 1
    assert reconciled.prep_tasks[0].id == "prep_1"
    assert "(Bowl A)" in reconciled.steps[0].text
    assert reconciled.steps[0].timer_minutes == 3


def test_preserve_prep_task_metadata_two_pass_prevents_id_stealing_and_dedups_explicit_ids():
    existing = [
        PrepTaskItem(id="prep_b", text="Dice onion", bowl="Aromatics", bowl_color="amber", ingredient_ids=["ing_1"], estimated_minutes=5),
    ]
    # Earlier ID-less item matching (text, bowl) must NOT steal prep_b from a later item carrying id="prep_b"
    updated = [
        PrepTaskItem(id="", text="Dice onion", bowl="Aromatics"),
        PrepTaskItem(id="prep_b", text="Dice onion finely", bowl="Aromatics"),
    ]
    out = mode_parity.preserve_prep_task_metadata(existing, updated)
    assert out[1].id == "prep_b"
    assert out[1].ingredient_ids == ["ing_1"]
    assert out[1].bowl_color == "amber"
    assert out[0].id == ""
    assert out[0].ingredient_ids == []

    # Duplicate explicit IDs emitted by an LLM: first keeps prep_b, duplicate is cleared
    dup_updated = [
        PrepTaskItem(id="prep_b", text="Dice onion", bowl="Aromatics"),
        PrepTaskItem(id="prep_b", text="Mince garlic", bowl="Aromatics"),
    ]
    deduped = mode_parity.preserve_prep_task_metadata(existing, dup_updated)
    assert deduped[0].id == "prep_b"
    assert deduped[1].id == ""


@pytest.mark.asyncio
async def test_parity_audit_no_bowl_markers_preserves_prep_and_flags_rejected_authority_edits(monkeypatch):
    cfg = LLMConfig(provider="ollama", ollama_base_url="http://127.0.0.1:11434", ollama_model="test")
    candidate = RecipeData(
        title="Herb Rice",
        ingredients=[IngredientItem(id="ing_1", item="rice", amount="200", unit="g")],
        prep_tasks=[PrepTaskItem(id="prep_1", text="Rinse rice", bowl="Rice", bowl_color="sage", ingredient_ids=["ing_1"])],
        steps=[StepItem(id="step_1", text="Simmer rice for 12 minutes.", timer_minutes=12)],
        cookbook_steps=[StepItem(id="cstep_1", text="Rinse and simmer rice for 15 minutes.", timer_minutes=15)],
    )

    # Under authoritative="both", steps without (Bowl X) markers + corrected_prep_tasks=[] must NOT wipe prep_tasks
    async def fake_empty_prep_no_bowls(config, messages, response_model, temperature=0.1):
        return response_model(
            matches=False,
            discrepancies=["Simmer time mismatch."],
            corrected_prep_tasks=[],
            corrected_steps=[StepItem(id="step_1", text="Simmer rice for 15 minutes.", timer_minutes=15)],
        )

    monkeypatch.setattr(llm_client, "chat_structured", fake_empty_prep_no_bowls)
    reconciled, verified, _ = await mode_parity.verify_and_reconcile_modes(cfg, candidate, authoritative="both")
    assert verified is False
    assert len(reconciled.prep_tasks) == 1
    assert reconciled.prep_tasks[0].id == "prep_1"
    assert reconciled.steps[0].timer_minutes == 15

    # Under authoritative="cookbook", non-empty corrected_cookbook_steps is rejected -> parity_verified=False
    async def fake_rejected_authority(config, messages, response_model, temperature=0.1):
        return response_model(
            matches=False,
            discrepancies=["Cookbook wording contradicted source."],
            corrected_steps=[StepItem(id="step_1", text="Simmer rice for 15 minutes.", timer_minutes=15)],
            corrected_cookbook_steps=[StepItem(id="cstep_1", text="Unauthorized rewrite.", timer_minutes=15)],
        )

    monkeypatch.setattr(llm_client, "chat_structured", fake_rejected_authority)
    reconciled2, verified2, notes2 = await mode_parity.verify_and_reconcile_modes(cfg, candidate, authoritative="cookbook")
    assert verified2 is False
    assert notes2 == ["Cookbook wording contradicted source."]
    assert reconciled2.cookbook_steps[0].text == "Rinse and simmer rice for 15 minutes."

    # Empty normalized.prep_tasks + corrected_prep_tasks=[] with no other edits must NOT report parity_verified=True
    empty_prep_candidate = candidate.model_copy(update={"prep_tasks": []})

    async def fake_noop_empty_prep(config, messages, response_model, temperature=0.1):
        return response_model(
            matches=False,
            discrepancies=["Unresolved timing discrepancy."],
            corrected_prep_tasks=[],
        )

    monkeypatch.setattr(llm_client, "chat_structured", fake_noop_empty_prep)
    _, verified_noop, notes_noop = await mode_parity.verify_and_reconcile_modes(
        cfg, empty_prep_candidate, authoritative="both"
    )
    assert verified_noop is False
    assert notes_noop == ["Unresolved timing discrepancy."]

    # Cross-authority optional empty list (corrected_cookbook_steps=[]) does NOT falsely reject a valid step correction
    async def fake_empty_cross_authority(config, messages, response_model, temperature=0.1):
        return response_model(
            matches=False,
            discrepancies=["Simmer time mismatch."],
            corrected_steps=[StepItem(id="step_1", text="Simmer rice for 15 minutes.", timer_minutes=15)],
            corrected_cookbook_steps=[],
        )

    monkeypatch.setattr(llm_client, "chat_structured", fake_empty_cross_authority)
    reconciled3, verified3, _ = await mode_parity.verify_and_reconcile_modes(cfg, candidate, authoritative="cookbook")
    assert verified3 is True
    assert reconciled3.steps[0].timer_minutes == 15


def test_generate_mise_en_place_preserves_existing_prep_ids_and_metadata(client: TestClient, monkeypatch):
    rid, vid = seed_recipe(
        client,
        data={
            "title": "Garlic Greens",
            "ingredients": [{"id": "ing_g", "item": "garlic", "amount": "2", "unit": "cloves"}],
            "prep_tasks": [
                {
                    "id": "prep_keep",
                    "text": "Slice garlic",
                    "bowl": "Aromatics",
                    "bowl_color": "amber",
                    "ingredient_ids": ["ing_g"],
                    "estimated_minutes": 4,
                }
            ],
            "steps": [{"id": "step_1", "text": "Saute garlic.", "timer_minutes": 3}],
            "cookbook_steps": [{"id": "cstep_1", "text": "Slice and saute garlic.", "timer_minutes": 3}],
        },
    )

    async def fake_generate(*, config, messages, response_model, temperature=0.2):
        if "prep_tasks" in response_model.model_fields:
            return response_model(
                prep_tasks=[PrepTaskItem(id="", text="Slice garlic", bowl="Aromatics")],
                steps=[StepItem(id="step_1", text="Saute garlic (Bowl A).", timer_minutes=3)],
                cookbook_steps=[StepItem(id="cstep_1", text="Slice and saute garlic.", timer_minutes=3)],
            )
        return response_model(matches=True)

    monkeypatch.setattr(llm_client, "chat_structured", fake_generate)
    resp = client.post(f"/api/recipes/{rid}/mise-en-place/generate", json={"version_id": vid})
    assert resp.status_code == 200, resp.text
    res = resp.json()
    assert res["parity_verified"] is True
    assert res["prep_tasks"][0]["id"] == "prep_keep"
    assert res["prep_tasks"][0]["ingredient_ids"] == ["ing_g"]
    assert res["prep_tasks"][0]["bowl_color"] == "amber"
    assert res["prep_tasks"][0]["estimated_minutes"] == 4
