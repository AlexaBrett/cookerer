from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

import app.db as db_module
from app.config import LLMConfig
from app.main import create_app
from app.schemas import IngredientItem, PrepTaskItem, RecipeData, StepItem
from app.services.prep_planner import ensure_item_ids
from app.services import llm_client, mode_parity, ollama_client
from app.services.context_builder import format_recipe_markdown
from app.services.diff_engine import compute_recipe_diff, format_diff_for_llm


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_file = tmp_path / "test_mode_parity.db"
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
        name = response_model.__name__
        calls.append(name)
        if name == "_SyncToMiseEnPlaceEnvelope":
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
        if name == "_SyncToCookbookEnvelope":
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
        if name == "_ParityAuditEnvelope":
            return response_model(matches=True, discrepancies=[])
        raise AssertionError(f"Unexpected response_model: {name}")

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
    assert calls == ["_SyncToMiseEnPlaceEnvelope", "_ParityAuditEnvelope"]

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
    assert calls == ["_SyncToCookbookEnvelope", "_ParityAuditEnvelope"]

    # 3) Empty LLM output must return 502 instead of silently clearing mode_sync_stale
    async def fake_empty_sync(base_url, model, messages, response_model, temperature=0.2):
        return response_model()

    monkeypatch.setattr(ollama_client, "chat_structured", fake_empty_sync)
    r3 = client.post(
        "/api/recipes/sync-modes",
        json={"source_mode": "mise_en_place", "data": {**body1["data"], "mode_sync_stale": "cookbook"}},
    )
    assert r3.status_code == 502
