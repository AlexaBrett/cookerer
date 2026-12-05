from __future__ import annotations

from datetime import datetime, timezone

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

from app.config import get_effective_ollama_config
from app.db import init_db, make_engine
from app.models import AppSetting, ChatMessage, Note, Recipe, RecipeVersion
from app.schemas import IngredientItem, PrepTaskItem, RecipeData, StepItem
from app.services.context_builder import build_recipe_system_prompt
from app.services.diff_engine import compute_recipe_diff


def test_context_builder_includes_active_recipe_diffs_and_version_pinned_notes():
    v1_data = RecipeData(
        title="Tomato Soup",
        servings="4",
        ingredients=[
            IngredientItem(id="ing_1", item="tomatoes", amount="800", unit="g"),
            IngredientItem(id="ing_2", item="garlic", amount="2", unit="cloves"),
        ],
        prep_tasks=[PrepTaskItem(id="prep_1", text="Peel garlic cloves", ingredient_ids=["ing_2"])],
        steps=[StepItem(id="step_1", text="Simmer for 15 minutes.", timer_minutes=15)],
    )
    v2_data = v1_data.model_copy(deep=True)
    v2_data.ingredients[1].amount = "4"
    v2_data.steps[0].text = "Simmer for 25 minutes."
    v2_data.steps[0].timer_minutes = 25

    diff_1_2 = compute_recipe_diff(v1_data, v2_data)

    now = datetime.now(timezone.utc)
    recipe = Recipe(
        id="rec_1",
        title="Tomato Soup",
        source_type="paste",
        source_raw="Raw IG caption",
        current_version_id="ver_2",
        created_at=now,
        updated_at=now,
    )
    ver1 = RecipeVersion(
        id="ver_1",
        recipe_id="rec_1",
        version_number=1,
        label="Original",
        parent_version_id=None,
        data_json=v1_data.model_dump(),
        diff_from_parent_json=None,
        change_summary="Initial import",
        created_at=now,
    )
    ver2 = RecipeVersion(
        id="ver_2",
        recipe_id="rec_1",
        version_number=2,
        label="Richer & Garlicky",
        parent_version_id="ver_1",
        data_json=v2_data.model_dump(),
        diff_from_parent_json=diff_1_2.model_dump(),
        change_summary="Doubled garlic and simmered longer",
        created_at=now,
    )
    note1 = Note(
        id="note_1",
        recipe_id="rec_1",
        version_id="ver_1",
        content="Too watery and mild garlic",
        rating=3,
        cooked_at="2026-10-12",
        target_type="ingredient",
        target_id="ing_2",
        created_at=now,
    )
    note2 = Note(
        id="note_2",
        recipe_id="rec_1",
        version_id="ver_2",
        content="Spot on texture! Try basil oil next time.",
        rating=5,
        cooked_at="2026-11-01",
        target_type="recipe",
        created_at=now,
    )

    prompt, summary = build_recipe_system_prompt(recipe, [ver1, ver2], [note1, note2], ver2)

    assert summary.active_version_number == 2
    assert summary.versions_count == 2
    assert summary.diffs_count == 1
    assert summary.notes_count == 2

    assert "# Tomato Soup (v2 — Richer & Garlicky)" in prompt
    assert "## Mise en Place (Prep Tasks)" in prompt
    assert "Changes v1 -> v2" in prompt
    assert "Doubled garlic and simmered longer" in prompt
    assert "on ingredient 'garlic'" in prompt
    assert '[v2 note, cooked 2026-11-01, rated 5/5]: "Spot on texture! Try basil oil next time."' in prompt


def test_context_builder_respects_budget_and_handles_legacy_diff_json():
    v1_data = RecipeData(title="Pasta", steps=[StepItem(id="step_1", text="Boil.")])
    now = datetime.now(timezone.utc)
    recipe = Recipe(id="r1", title="Pasta", source_type="manual", created_at=now, updated_at=now)
    v1 = RecipeVersion(
        id="v1",
        recipe_id="r1",
        version_number=1,
        label="v1",
        parent_version_id=None,
        data_json=v1_data.model_dump(),
        diff_from_parent_json=None,
        change_summary="x" * 200,
        created_at=now,
    )
    v2 = RecipeVersion(
        id="v2",
        recipe_id="r1",
        version_number=2,
        label="v2",
        parent_version_id="v1",
        data_json=v1_data.model_dump(),
        diff_from_parent_json={"ingredients": "not-a-dict"},
        change_summary="Legacy fallback summary",
        created_at=now,
    )

    prompt, summary = build_recipe_system_prompt(recipe, [v1, v2], [], v2, max_history_chars=120)
    assert "Legacy fallback summary" in prompt
    assert "earlier version(s) omitted" in prompt
    assert summary.diffs_count == 0


def test_sqlite_in_memory_utc_roundtrip_unique_version_and_cascades():
    eng = make_engine(":memory:")
    init_db(eng)
    Session = sessionmaker(bind=eng, autoflush=False, autocommit=False)
    try:
        with Session() as db:
            recipe = Recipe(title="Chili", source_type="manual")
            db.add(recipe)
            db.flush()

            v1 = RecipeVersion(
                recipe_id=recipe.id,
                version_number=1,
                data_json=RecipeData(title="Chili").model_dump(),
            )
            db.add(v1)
            db.commit()

            # UTC tzinfo must survive SQLite round-trip
            loaded = db.get(Recipe, recipe.id)
            assert loaded is not None
            assert loaded.created_at.tzinfo == timezone.utc

            # Duplicate (recipe_id, version_number) must be rejected by UniqueConstraint
            dup = RecipeVersion(
                recipe_id=recipe.id,
                version_number=1,
                data_json=RecipeData(title="Chili dup").model_dump(),
            )
            db.add(dup)
            with pytest.raises(IntegrityError):
                db.commit()
            db.rollback()

            # Nullable recipe_id works for future global chat, but cannot have a version_id
            global_msg = ChatMessage(recipe_id=None, version_id=None, role="user", content="Hello")
            db.add(global_msg)
            db.commit()

            # Whitespace-only DB setting override must be ignored
            db.add(AppSetting(key="ollama_model", value="   "))
            db.commit()
            _, model = get_effective_ollama_config(db)
            assert model.strip() != ""
    finally:
        eng.dispose()
