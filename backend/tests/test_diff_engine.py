from __future__ import annotations

from app.schemas import IngredientItem, PrepTaskItem, RecipeData, StepItem, ensure_item_ids
from app.services.diff_engine import compute_recipe_diff, format_diff_for_llm


def _sample_v1() -> RecipeData:
    return RecipeData(
        title="Spicy Garlic Noodles",
        description="Quick weeknight noodles",
        servings="2",
        prep_time_minutes=10,
        cook_time_minutes=12,
        tags=["noodles", "quick"],
        ingredients=[
            IngredientItem(id="ing_1", item="garlic", amount="2", unit="cloves", notes="sliced", group="Sauce"),
            IngredientItem(id="ing_2", item="soy sauce", amount="2", unit="tbsp", notes="", group="Sauce"),
            IngredientItem(id="ing_3", item="wheat noodles", amount="200", unit="g", notes="", group="Base"),
        ],
        prep_tasks=[
            PrepTaskItem(id="prep_1", text="Slice 2 cloves of garlic", ingredient_ids=["ing_1"]),
            PrepTaskItem(id="prep_2", text="Bring pot of water to a boil", ingredient_ids=["ing_3"]),
        ],
        steps=[
            StepItem(id="step_1", text="Boil noodles until tender.", timer_minutes=6),
            StepItem(id="step_2", text="Saute garlic in oil for 1 minute.", timer_minutes=1),
            StepItem(id="step_3", text="Toss noodles with soy sauce and serve."),
        ],
    )


def test_identical_recipe_produces_no_changes():
    v1 = _sample_v1()
    diff = compute_recipe_diff(v1, v1.model_copy(deep=True))
    assert diff.has_changes is False
    assert all(v == 0 for v in diff.stats.values())


def test_stable_id_diff_detects_modifications_additions_and_removals():
    v1 = _sample_v1()
    v2 = v1.model_copy(deep=True)
    v2.servings = "4"
    v2.cook_time_minutes = 15
    v2.tags = ["noodles", "spicy"]
    # Modify garlic amount and notes, remove soy sauce, add smoked paprika
    v2.ingredients[0].amount = "4"
    v2.ingredients[0].notes = "finely minced"
    v2.ingredients.pop(1)
    v2.ingredients.append(
        IngredientItem(id="ing_4", item="smoked paprika", amount="1", unit="tsp", group="Sauce")
    )
    # Modify prep task 1
    v2.prep_tasks[0].text = "Finely mince 4 cloves of garlic"
    # Modify step 2 text & timer
    v2.steps[1].text = "Bloom minced garlic and smoked paprika in warm oil for 2 minutes."
    v2.steps[1].timer_minutes = 2

    diff = compute_recipe_diff(v1, v2)

    assert diff.has_changes is True
    assert {m.field for m in diff.metadata} == {"servings", "cook_time_minutes"}
    assert diff.tags.added == ["spicy"]
    assert diff.tags.removed == ["quick"]

    assert len(diff.ingredients.modified) == 1
    garlic_mod = diff.ingredients.modified[0]
    assert garlic_mod.id == "ing_1"
    assert garlic_mod.changes["amount"] == {"before": "2", "after": "4"}
    assert garlic_mod.changes["notes"] == {"before": "sliced", "after": "finely minced"}
    assert [i.item for i in diff.ingredients.added] == ["smoked paprika"]
    assert [i.item for i in diff.ingredients.removed] == ["soy sauce"]

    assert len(diff.prep_tasks.modified) == 1
    assert any(tok.op == "insert" and "mince" in tok.text for tok in diff.prep_tasks.modified[0].tokens)

    assert len(diff.steps.modified) == 1
    step_mod = diff.steps.modified[0]
    assert step_mod.id == "step_2"
    assert step_mod.timer_changed == {"before": 1, "after": 2}
    assert any(tok.op == "delete" for tok in step_mod.tokens)
    assert any(tok.op == "insert" for tok in step_mod.tokens)

    summary = format_diff_for_llm(diff, from_label="v1", to_label="v2", change_summary="More garlic")
    assert 'Changes v1 -> v2 ("More garlic")' in summary
    assert "garlic" in summary
    assert "smoked paprika" in summary
    assert "Step 2 modified" in summary


def test_fallback_matching_when_llm_omits_ids():
    v1 = _sample_v1()
    # Simulate an LLM-drafted v2 that stripped all IDs
    v2 = RecipeData(
        title=v1.title,
        description=v1.description,
        servings=v1.servings,
        prep_time_minutes=v1.prep_time_minutes,
        cook_time_minutes=v1.cook_time_minutes,
        tags=v1.tags,
        ingredients=[
            IngredientItem(id="", item="Garlic", amount="5", unit="cloves", notes="minced", group="Sauce"),
            IngredientItem(id="", item="soy sauce", amount="2", unit="tbsp", notes="", group="Sauce"),
            IngredientItem(id="", item="wheat noodles", amount="200", unit="g", notes="", group="Base"),
        ],
        prep_tasks=[
            PrepTaskItem(id="", text="Mince 5 cloves of garlic"),
            PrepTaskItem(id="", text="Bring pot of water to a boil"),
        ],
        steps=[
            StepItem(id="", text="Boil noodles until al dente.", timer_minutes=6),
            StepItem(id="", text="Saute garlic in oil for 2 minutes.", timer_minutes=2),
            StepItem(id="", text="Toss noodles with soy sauce and serve."),
        ],
    )

    diff = compute_recipe_diff(v1, v2)
    # Garlic should be matched as modified, not delete+add!
    assert len(diff.ingredients.added) == 0
    assert len(diff.ingredients.removed) == 0
    assert len(diff.ingredients.modified) == 1
    assert diff.ingredients.modified[0].changes["amount"] == {"before": "2", "after": "5"}

    # Step 1 & Step 2 should match via text similarity
    assert len(diff.steps.added) == 0
    assert len(diff.steps.removed) == 0
    assert len(diff.steps.modified) == 2


def test_ensure_item_ids_preserves_existing_and_fills_missing():
    data = RecipeData(
        title="Toast",
        ingredients=[
            IngredientItem(id="ing_keep", item="bread"),
            IngredientItem(id="", item="butter"),
            IngredientItem(id="ing_keep", item="jam"),  # duplicate id should be deduplicated
        ],
        prep_tasks=[PrepTaskItem(id="", text="Soften butter")],
        steps=[StepItem(id="", text="Toast bread")],
    )
    out = ensure_item_ids(data)
    assert out.ingredients[0].id == "ing_keep"
    assert out.ingredients[1].id.startswith("ing_")
    assert out.ingredients[2].id != "ing_keep"
    assert len({i.id for i in out.ingredients}) == 3
    assert out.prep_tasks[0].id.startswith("prep_")
    assert out.steps[0].id.startswith("step_")
