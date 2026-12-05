from __future__ import annotations

from datetime import datetime, timezone

from app.models import Note, Recipe, RecipeVersion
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
        target_type="recipe",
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
    assert '[v1 note, cooked 2026-10-12, rated 3/5]: "Too watery and mild garlic"' in prompt
    assert '[v2 note, cooked 2026-11-01, rated 5/5]: "Spot on texture! Try basil oil next time."' in prompt
