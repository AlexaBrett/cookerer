from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.schemas import (
    IngredientItem,
    NoteCreate,
    PrepTaskItem,
    RecipeCreate,
    RecipeData,
    StepItem,
)
from app.services.prep_planner import ensure_item_ids
from app.services.diff_engine import (
    compute_recipe_diff,
    compute_word_diff_tokens,
    format_diff_for_llm,
)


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
    assert "No structural changes" in format_diff_for_llm(diff, "v1", "v2")


def test_stable_id_diff_detects_modifications_additions_and_removals():
    v1 = _sample_v1()
    v2 = v1.model_copy(deep=True)
    v2.servings = "4"
    v2.cook_time_minutes = 15
    v2.tags = ["noodles", "spicy"]
    v2.ingredients[0].amount = "4"
    v2.ingredients[0].notes = "finely minced"
    v2.ingredients.pop(1)
    v2.ingredients.append(
        IngredientItem(id="ing_4", item="smoked paprika", amount="1", unit="tsp", group="Sauce")
    )
    v2.prep_tasks[0].text = "Finely mince 4 cloves of garlic"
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
    assert "[Sauce] 1 tsp smoked paprika" in summary
    assert "Step 2 modified" in summary


def test_fallback_matching_when_llm_omits_ids():
    v1 = _sample_v1()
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
    assert len(diff.ingredients.added) == 0
    assert len(diff.ingredients.removed) == 0
    assert len(diff.ingredients.modified) == 1
    assert diff.ingredients.modified[0].changes["amount"] == {"before": "2", "after": "5"}
    assert len(diff.steps.added) == 0
    assert len(diff.steps.removed) == 0
    assert len(diff.steps.modified) == 2


def test_duplicate_ids_do_not_double_match():
    before = RecipeData(
        title="Test",
        ingredients=[
            IngredientItem(id="dup", item="salt", amount="1", unit="tsp"),
            IngredientItem(id="dup", item="pepper", amount="1", unit="tsp"),
        ],
    )
    after = RecipeData(
        title="Test",
        ingredients=[
            IngredientItem(id="dup", item="salt", amount="2", unit="tsp"),
        ],
    )
    diff = compute_recipe_diff(before, after)
    assert len(diff.ingredients.modified) == 1
    assert len(diff.ingredients.removed) == 1
    assert diff.ingredients.removed[0].item == "pepper"


def test_similarity_pass_does_not_steal_exact_match():
    before = RecipeData(
        title="Test",
        steps=[
            StepItem(id="", text="Add salt and pepper to taste."),
            StepItem(id="", text="Add salt and pepper to taste and serve."),
        ],
    )
    after = RecipeData(
        title="Test",
        steps=[
            StepItem(id="", text="Add salt and pepper to taste and serve."),
        ],
    )
    diff = compute_recipe_diff(before, after)
    assert len(diff.steps.modified) == 0
    assert len(diff.steps.removed) == 1
    assert diff.steps.removed[0].text == "Add salt and pepper to taste."


def test_duplicate_ingredient_names_across_groups_match_by_group():
    before = RecipeData(
        title="Chicken",
        ingredients=[
            IngredientItem(id="", item="salt", amount="1", unit="tsp", group="Marinade"),
            IngredientItem(id="", item="salt", amount="1/2", unit="tsp", group="Sauce"),
        ],
    )
    after = RecipeData(
        title="Chicken",
        ingredients=[
            IngredientItem(id="", item="salt", amount="1/2", unit="tsp", group="Sauce"),
        ],
    )
    diff = compute_recipe_diff(before, after)
    assert len(diff.ingredients.modified) == 0
    assert len(diff.ingredients.removed) == 1
    assert diff.ingredients.removed[0].group == "Marinade"


def test_none_timer_formatting_and_prep_reorder():
    v1 = _sample_v1()
    v2 = v1.model_copy(deep=True)
    v2.prep_tasks.reverse()
    v2.steps[2].timer_minutes = 5  # None -> 5

    diff = compute_recipe_diff(v1, v2)
    assert diff.prep_tasks.reordered is True
    assert diff.stats["prep_reordered"] == 1
    formatted = format_diff_for_llm(diff, "v1", "v2")
    assert "Prep tasks reordered" in formatted
    assert "[timer: none -> 5m]" in formatted
    assert "Nonem" not in formatted


def test_word_diff_appended_text_keeps_previous_word_equal():
    tokens = compute_word_diff_tokens("Add salt", "Add salt and pepper")
    assert [(t.op, t.text) for t in tokens] == [
        ("equal", "Add salt"),
        ("insert", " and pepper"),
    ]


def test_pydantic_handles_llm_edge_inputs_and_validates_urls():
    # Comma-separated string tags, null lists/ids, empty optional ints
    parsed = RecipeData.model_validate(
        {
            "title": "Soup",
            "tags": "italian, quick, italian",
            "prep_time_minutes": "",
            "cook_time_minutes": None,
            "ingredients": [{"id": None, "item": "onion", "amount": None}],
            "prep_tasks": None,
            "steps": [{"id": "   ", "text": "Simmer", "timer_minutes": ""}],
        }
    )
    assert parsed.tags == ["italian", "quick"]
    assert parsed.prep_time_minutes is None
    assert parsed.prep_tasks == []
    normalized = ensure_item_ids(parsed)
    assert normalized.ingredients[0].id.startswith("ing_")
    assert normalized.steps[0].id.startswith("step_")

    # Reject javascript: URI in source_url
    with pytest.raises(ValidationError):
        RecipeCreate(source_url="javascript:alert(1)", data=parsed)

    # Reject whitespace-only note content and mismatched target_id
    with pytest.raises(ValidationError):
        NoteCreate(version_id="v1", content="   ")
    with pytest.raises(ValidationError):
        NoteCreate(version_id="v1", content="Good", target_type="ingredient", target_id=None)


def test_long_step_similarity_not_broken_by_autojunk_and_prep_links_included():
    long_base = (
        "Heat two tablespoons of neutral oil in a heavy Dutch oven over medium-high heat until shimmering, "
        "then sear the seasoned beef chuck cubes in two uncrowded batches for 5 minutes per side until deeply "
        "browned, transfer to a plate, lower the heat to medium, and sweat the diced onions, carrots, and celery "
        "with a pinch of kosher salt for 20 minutes until golden and fragrant."
    )
    long_edited = long_base.replace("5 minutes", "8 minutes").replace("20 minutes", "25 minutes")
    before = RecipeData(
        title="Braise",
        prep_tasks=[PrepTaskItem(id="prep_1", text="Cube beef", ingredient_ids=["ing_1"])],
        steps=[StepItem(id="", text=long_base)],
    )
    after = RecipeData(
        title="Braise",
        prep_tasks=[PrepTaskItem(id="prep_1", text="Cube beef and dice mirepoix", ingredient_ids=["ing_1", "ing_2"])],
        steps=[StepItem(id="", text=long_edited)],
    )

    diff = compute_recipe_diff(before, after)
    assert len(diff.steps.added) == 0
    assert len(diff.steps.removed) == 0
    assert len(diff.steps.modified) == 1

    formatted = format_diff_for_llm(diff, "v1", "v2")
    assert "Prep task modified [links:" in formatted
    assert "ing_2" in formatted


def test_ensure_item_ids_preserves_existing_deduplicates_and_prunes_refs():
    data = RecipeData(
        title="Toast",
        ingredients=[
            IngredientItem(id="ing_keep", item="bread"),
            IngredientItem(id="", item="butter"),
            IngredientItem(id="ing_keep", item="jam"),
        ],
        prep_tasks=[
            PrepTaskItem(id="", text="Soften butter", ingredient_ids=["ing_keep", "ing_missing", "ing_keep"])
        ],
        steps=[StepItem(id="", text="Toast bread")],
    )
    out = ensure_item_ids(data)
    assert out.ingredients[0].id == "ing_keep"
    assert out.ingredients[1].id.startswith("ing_")
    assert out.ingredients[2].id != "ing_keep"
    assert len({i.id for i in out.ingredients}) == 3
    assert out.prep_tasks[0].id.startswith("prep_")
    assert out.prep_tasks[0].ingredient_ids == ["ing_keep"]
    assert out.steps[0].id.startswith("step_")


def test_ensure_item_ids_resolves_one_based_ingredient_refs_without_remapping_deleted_ids():
    data = RecipeData(
        title="Squid Risotto",
        ingredients=[
            IngredientItem(id="", item="small onion"),
            IngredientItem(id="", item="garlic"),
            IngredientItem(id="ing_3", item="risotto rice"),
            IngredientItem(id="1", item="explicit numeric id salt"),
        ],
        prep_tasks=[
            PrepTaskItem(id="", text="Chop onion", ingredient_ids=["2", "#2", "2."]),
            PrepTaskItem(id="", text="Crush garlic & rice", ingredient_ids=["ingredient #2", "ing_3", "ing_1", "0", "99"]),
            PrepTaskItem(id="", text="Measure salt", ingredient_ids=["1"]),
        ],
        steps=[StepItem(id="", text="Cook risotto")],
    )
    out = ensure_item_ids(data)
    onion_id, garlic_id, rice_id, salt_id = [i.id for i in out.ingredients]
    assert salt_id == "1"
    assert out.prep_tasks[0].ingredient_ids == [garlic_id]
    # "ing_1" (deleted ID) and "0"/"99" (out-of-range) are dropped without remapping
    assert out.prep_tasks[1].ingredient_ids == [garlic_id, rice_id]
    # Explicit existing ID "1" takes precedence over 1-based positional index 1 (onion)
    assert out.prep_tasks[2].ingredient_ids == ["1"]


def test_prep_task_bowls_coercion_diff_and_context_markdown():
    from app.services.prep_planner import ensure_item_ids
    from app.schemas import RecipeDiff
    from app.services.context_builder import format_recipe_markdown

    # Coerce color synonyms, unknown colors, collapse internal whitespace, ignore non-scalars, and truncate >60-char labels
    p_alias = PrepTaskItem.model_validate(
        {"id": "prep_1", "text": "Grind garam masala", "bowl": "  Spice   " + ("Bowl " * 14), "bowl_color": "GOLD"}
    )
    assert len(p_alias.bowl) <= 60
    assert "  " not in p_alias.bowl
    assert p_alias.bowl_color == "amber"

    p_unknown = PrepTaskItem.model_validate(
        {"id": "prep_2", "text": "Slice garlic", "bowl": "Garlic & Ginger", "bowl_color": "neon-chartreuse"}
    )
    assert p_unknown.bowl_color == ""

    p_teal = PrepTaskItem.model_validate(
        {"id": "prep_t", "text": "Measure coconut cream", "bowl": "Coconut Cream", "bowl_color": "cyan"}
    )
    assert p_teal.bowl_color == "teal"

    p_indigo = PrepTaskItem.model_validate(
        {"id": "prep_i", "text": "Crush cardamom", "bowl": "Whole Spices", "bowl_color": "navy"}
    )
    assert p_indigo.bowl_color == "indigo"

    # Orphan bowl_color is cleared when bowl is empty or non-scalar
    p_orphan = PrepTaskItem.model_validate(
        {"id": "prep_3", "text": "Preheat oven", "bowl": False, "bowl_color": "terracotta"}
    )
    assert p_orphan.bowl == ""
    assert p_orphan.bowl_color == ""

    # Legacy RecipeData & RecipeDiff payloads without bowl fields still validate cleanly
    legacy_recipe = RecipeData.model_validate(
        {"title": "Legacy Soup", "prep_tasks": [{"id": "p1", "text": "Dice carrots"}]}
    )
    assert legacy_recipe.prep_tasks[0].bowl == ""
    assert legacy_recipe.prep_tasks[0].bowl_color == ""
    legacy_diff = RecipeDiff.model_validate({"has_changes": False})
    assert legacy_diff.prep_tasks.modified == []

    # ensure_item_ids canonicalizes conflicting colors within the same bowl
    canonicalized = ensure_item_ids(
        RecipeData(
            title="Curry",
            prep_tasks=[
                PrepTaskItem(id="p1", text="Toast cumin", bowl="Spice Mix", bowl_color="amber"),
                PrepTaskItem(id="p2", text="Measure paprika", bowl="spice mix", bowl_color="rose"),
            ],
        )
    )
    assert [p.bowl_color for p in canonicalized.prep_tasks] == ["amber", "amber"]

    before = RecipeData(
        title="Chicken Curry",
        prep_tasks=[
            PrepTaskItem(id="prep_a", text="Measure garam masala", bowl="Spice Mix", bowl_color="amber"),
        ],
    )
    after = RecipeData(
        title="Chicken Curry",
        prep_tasks=[
            PrepTaskItem(id="prep_a", text="Measure garam masala", bowl="Finishing Bowl", bowl_color="sage"),
            PrepTaskItem(id="prep_b", text="Chop cilantro", bowl="Garnish", bowl_color="sage"),
        ],
    )
    diff = compute_recipe_diff(before, after)
    assert len(diff.prep_tasks.modified) == 1
    assert diff.prep_tasks.modified[0].bowl_changed == {
        "before": "Spice Mix",
        "after": "Finishing Bowl",
    }
    assert diff.prep_tasks.modified[0].bowl_color_changed == {
        "before": "amber",
        "after": "sage",
    }
    assert len(diff.prep_tasks.added) == 1

    # Bowl-only change with unchanged text still renders in format_diff_for_llm
    diff_txt = format_diff_for_llm(diff, "v1", "v2")
    assert 'Prep task updated ("Measure garam masala")' in diff_txt
    assert "bowl: Spice Mix -> Finishing Bowl" in diff_txt
    assert "color: amber -> sage" in diff_txt
    assert "[Garnish] Chop cilantro" in diff_txt

    # Color-only change is detected as a real structural diff
    recolored = RecipeData(
        title="Chicken Curry",
        prep_tasks=[
            PrepTaskItem(id="prep_a", text="Measure garam masala", bowl="Spice Mix", bowl_color="plum"),
        ],
    )
    color_diff = compute_recipe_diff(before, recolored)
    assert color_diff.has_changes is True
    assert len(color_diff.prep_tasks.modified) == 1
    assert color_diff.prep_tasks.modified[0].bowl_changed is None
    assert color_diff.prep_tasks.modified[0].bowl_color_changed == {
        "before": "amber",
        "after": "plum",
    }

    # Duplicate prep task text across different bowls matches by (text, bowl) when IDs are omitted
    dup_before = RecipeData(
        title="Tacos",
        prep_tasks=[
            PrepTaskItem(id="", text="Measure 1 tsp salt", bowl="Marinade", bowl_color="terracotta"),
            PrepTaskItem(id="", text="Measure 1 tsp salt", bowl="Sauce", bowl_color="sage"),
        ],
    )
    dup_after = RecipeData(
        title="Tacos",
        prep_tasks=[
            PrepTaskItem(id="", text="Measure 1 tsp salt", bowl="Sauce", bowl_color="sage"),
        ],
    )
    dup_diff = compute_recipe_diff(dup_before, dup_after)
    assert dup_diff.prep_tasks.modified == []
    assert len(dup_diff.prep_tasks.removed) == 1
    assert dup_diff.prep_tasks.removed[0].bowl == "Marinade"

    md = format_recipe_markdown(after, 2, "Bowl polish")
    assert "(Bowl A: Finishing Bowl, color: sage)" in md
    assert "(Bowl B: Garnish, color: sage)" in md


def test_prep_as_you_go_time_budget_guardrail_and_diffs():
    from app.services.prep_planner import ensure_item_ids, safe_during_step_budget_minutes
    from app.services.context_builder import format_recipe_markdown

    # Safety budget never allows prep in untimed or <5 min gaps, and preserves headroom
    assert safe_during_step_budget_minutes(None) == 0
    assert safe_during_step_budget_minutes(4) == 0
    assert safe_during_step_budget_minutes(5) == 3
    assert safe_during_step_budget_minutes(10) == 7
    assert safe_during_step_budget_minutes(20) == 15

    # Coercion handles messy LLM inputs cleanly
    p_messy = PrepTaskItem.model_validate(
        {
            "text": "Chop herbs",
            "estimated_minutes": "4 mins",
            "jit_placement": "while cooking",
            "jit_step_id": "2",
        }
    )
    assert p_messy.estimated_minutes == 4
    assert p_messy.jit_placement == "during_step"
    assert p_messy.jit_step_id == "2"

    # 20 mins of prep MUST NOT fit in a 5-min gap; cumulative overflow demotes safely to upfront;
    # 1-based step index refs ("2") resolve to real step IDs during initial ingest.
    raw = RecipeData(
        title="Braised Curry",
        steps=[
            StepItem(id="", text="Sweat aromatics", timer_minutes=5),
            StepItem(id="", text="Simmer curry gently", timer_minutes=15),
            StepItem(id="", text="Saute quickly on high heat", timer_minutes=None),
        ],
        prep_tasks=[
            PrepTaskItem(
                id="",
                text="Peel and dice 2kg squash and carrots",
                estimated_minutes=20,
                jit_placement="during_step",
                jit_step_id="1",  # 20m > 3m safe budget in 5m step -> must demote to upfront!
            ),
            PrepTaskItem(
                id="",
                text="Measure cream and garam masala",
                estimated_minutes=4,
                jit_placement="during_step",
                jit_step_id="2",  # fits in 15m step (budget 11m): used 4/11
            ),
            PrepTaskItem(
                id="",
                text="Chop cilantro and slice chilies",
                estimated_minutes=5,
                jit_placement="during_step",
                jit_step_id="step 2",  # fits: used 9/11
            ),
            PrepTaskItem(
                id="",
                text="Make quick cucumber raita",
                estimated_minutes=5,
                jit_placement="during_step",
                jit_step_id="2",  # overflows 9 + 5 = 14 > 11 -> must demote to upfront!
            ),
            PrepTaskItem(
                id="",
                text="Toast cashews",
                estimated_minutes=2,
                jit_placement="during_step",
                jit_step_id="3",  # untimed step -> must demote to upfront!
            ),
        ],
    )
    clean = ensure_item_ids(raw)
    step2_id = clean.steps[1].id

    assert clean.prep_tasks[0].jit_placement == "upfront"
    assert clean.prep_tasks[0].jit_step_id == ""
    assert clean.prep_tasks[1].jit_placement == "during_step"
    assert clean.prep_tasks[1].jit_step_id == step2_id
    assert clean.prep_tasks[2].jit_placement == "during_step"
    assert clean.prep_tasks[2].jit_step_id == step2_id
    assert clean.prep_tasks[3].jit_placement == "upfront"
    assert clean.prep_tasks[3].jit_step_id == ""
    assert clean.prep_tasks[4].jit_placement == "upfront"
    assert clean.prep_tasks[4].jit_step_id == ""

    # Markdown context includes estimated minutes and step placement
    md = format_recipe_markdown(clean, 1, "Initial")
    assert f"~4m; during {step2_id}" in md
    assert "~20m; upfront" in md

    # Diff detects schedule changes cleanly
    before = RecipeData(
        title="Pasta",
        steps=[StepItem(id="step_1", text="Boil pasta", timer_minutes=10)],
        prep_tasks=[
            PrepTaskItem(
                id="prep_1",
                text="Grate parmesan",
                estimated_minutes=3,
                jit_placement="upfront",
            )
        ],
    )
    after = RecipeData(
        title="Pasta",
        steps=[StepItem(id="step_1", text="Boil pasta", timer_minutes=10)],
        prep_tasks=[
            PrepTaskItem(
                id="prep_1",
                text="Grate parmesan",
                estimated_minutes=3,
                jit_placement="during_step",
                jit_step_id="step_1",
            )
        ],
    )
    diff = compute_recipe_diff(before, after)
    assert diff.has_changes is True
    assert diff.prep_tasks.modified[0].schedule_changed == {
        "before": "Upfront (~3m)",
        "after": "During Step 1 (~3m)",
    }
    diff_txt = format_diff_for_llm(diff, "v1", "v2")
    assert "timing: Upfront (~3m) -> During Step 1 (~3m)" in diff_txt


def test_bowl_letter_mapping_and_step_ref_sanitization():
    from app.services.prep_planner import bowl_index_to_letter, get_bowl_letter_map, sanitize_step_bowl_refs

    assert bowl_index_to_letter(0) == "A"
    assert bowl_index_to_letter(1) == "B"
    assert bowl_index_to_letter(25) == "Z"
    assert bowl_index_to_letter(26) == "AA"

    tasks = [
        PrepTaskItem(text="Dice onion", bowl="Onion & Carrot", bowl_color="sage"),
        PrepTaskItem(text="Grate carrot", bowl="onion & carrot", bowl_color="sage"),
        PrepTaskItem(text="Mince garlic", bowl="Garlic & Ginger", bowl_color="sky"),
        PrepTaskItem(text="Preheat oven", bowl=""),
    ]
    letters = get_bowl_letter_map(tasks)
    assert letters == {"onion & carrot": "A", "garlic & ginger": "B"}

    # Normalizes brackets/case for valid bowls and strips nonexistent bowl letters cleanly
    raw = "Add onions [bowl a], then add garlic (Bowl b) and mystery spice (Bowl Z)."
    assert (
        sanitize_step_bowl_refs(raw, set(letters.values()))
        == "Add onions (Bowl A), then add garlic (Bowl B) and mystery spice."
    )


def test_prep_as_you_go_enforces_step_order_and_advance_prep_upfront():
    # Overnight marinade (480m) must validate cleanly (<= 1440) and never be scheduled during_step,
    # even when a sibling task in the same bowl has no marinade keyword in its own text.
    # Also enforce strict step ordering: a bowl referenced in Step N cannot be prepped during Step N or later.
    raw = RecipeData(
        title="Chicken Korma",
        steps=[
            StepItem(id="step_1", text="Heat ghee and brown chicken (Bowl A) gently.", timer_minutes=12),
            StepItem(id="step_2", text="Sweat onions (Bowl B) until golden.", timer_minutes=15),
            StepItem(id="step_3", text="Stir in finishing cream (Bowl C) and simmer.", timer_minutes=10),
        ],
        prep_tasks=[
            PrepTaskItem(
                id="p_cut",
                text="Cut 1 kg chicken thighs into chunks",
                bowl="Chicken Bowl",
                bowl_color="terracotta",
                estimated_minutes=5,
                jit_placement="during_step",
                jit_step_id="step_2",  # sibling refrigerates -> entire bowl forced upfront AND used in step_1
            ),
            PrepTaskItem(
                id="p_chill",
                text="Stir in yoghurt, cover and refrigerate overnight",
                bowl="Chicken Bowl",
                bowl_color="terracotta",
                estimated_minutes=480,
                jit_placement="during_step",
                jit_step_id="step_2",
            ),
            PrepTaskItem(
                id="p_onion_ok",
                text="Finely dice 2 large onions",
                bowl="Onion Bowl",
                bowl_color="sage",
                estimated_minutes=5,
                jit_placement="during_step",
                jit_step_id="step_1",  # Bowl B first used in step_2, step_1 is strictly earlier -> ALLOWED!
            ),
            PrepTaskItem(
                id="p_onion_late",
                text="Peel and grate 1 small carrot",
                bowl="Onion Bowl",
                bowl_color="sage",
                estimated_minutes=3,
                jit_placement="during_step",
                jit_step_id="step_2",  # Bowl B used IN step_2 (target_idx == first_used_idx) -> DEMOTED!
            ),
            PrepTaskItem(
                id="p_cream_ok",
                text="Measure 125ml single cream",
                bowl="Finishing Cream",
                bowl_color="sky",
                estimated_minutes=2,
                jit_placement="during_step",
                jit_step_id="step_2",  # Bowl C first used in step_3, step_2 is strictly earlier -> ALLOWED!
            ),
            PrepTaskItem(
                id="p_preheat",
                text="Preheat oven to 200C",
                bowl="",
                estimated_minutes=2,
                jit_placement="during_step",
                jit_step_id="step_2",  # preheat must always be upfront -> DEMOTED!
            ),
        ],
    )

    clean = ensure_item_ids(raw)
    by_id = {t.id: t for t in clean.prep_tasks}

    assert by_id["p_cut"].jit_placement == "upfront"
    assert by_id["p_cut"].jit_step_id == ""
    assert by_id["p_chill"].estimated_minutes == 480
    assert by_id["p_chill"].jit_placement == "upfront"
    assert by_id["p_chill"].jit_step_id == ""

    assert by_id["p_onion_ok"].jit_placement == "during_step"
    assert by_id["p_onion_ok"].jit_step_id == "step_1"
    assert by_id["p_onion_late"].jit_placement == "upfront"
    assert by_id["p_onion_late"].jit_step_id == ""

    assert by_id["p_cream_ok"].jit_placement == "during_step"
    assert by_id["p_cream_ok"].jit_step_id == "step_2"

    assert by_id["p_preheat"].jit_placement == "upfront"
    assert by_id["p_preheat"].jit_step_id == ""

    # Separate check: bowl-level advance-prep propagation even without (Bowl A) markers in steps,
    # including noun "Marinade", "Soak", and negative cases ("Bring water", "Slice chillies")
    # plus direct target_idx > first_used_idx, final-step rejection, and hour/cap coercion.
    assert PrepTaskItem.model_validate({"text": "Marinate", "estimated_minutes": "8 hours"}).estimated_minutes == 480
    assert PrepTaskItem.model_validate({"text": "Marinate", "estimated_minutes": "1h 30m"}).estimated_minutes == 90
    assert PrepTaskItem.model_validate({"text": "Brine", "estimated_minutes": 2000}).estimated_minutes == 1440

    edge_cases = ensure_item_ids(
        RecipeData(
            title="Edge Case Curry",
            steps=[
                StepItem(id="s1", text="Toast spices (Bowl A) and simmer stock.", timer_minutes=15),
                StepItem(id="s2", text="Simmer curry gently with chillies.", timer_minutes=20),
                StepItem(id="s3", text="Rest before serving.", timer_minutes=10),
            ],
            prep_tasks=[
                # Bowl A used in s1 (idx 0), scheduled during s2 (idx 1): target_idx > first_used_idx -> DEMOTED!
                PrepTaskItem(
                    id="late_spice",
                    text="Crush cardamom pods",
                    bowl="Whole Spices",
                    estimated_minutes=2,
                    jit_placement="during_step",
                    jit_step_id="s2",
                ),
                # Bowl named "Chicken Marinade" (noun!) with neutral task text -> FORCED UPFRONT!
                PrepTaskItem(
                    id="marinade_noun",
                    text="Cube 1 kg chicken thighs and coat with yoghurt",
                    bowl="Chicken Marinade",
                    estimated_minutes=5,
                    jit_placement="during_step",
                    jit_step_id="s1",
                ),
                # Soaking -> FORCED UPFRONT!
                PrepTaskItem(
                    id="soak_cashews",
                    text="Soak cashews in warm water",
                    bowl="Cashew Soak",
                    estimated_minutes=3,
                    jit_placement="during_step",
                    jit_step_id="s1",
                ),
                # False-positive regression checks: "Bring" != "brine", "chillies" != "chill" -> ALLOWED!
                PrepTaskItem(
                    id="bring_water",
                    text="Bring kettle of water to a boil",
                    bowl="",
                    estimated_minutes=2,
                    jit_placement="during_step",
                    jit_step_id="s1",
                ),
                PrepTaskItem(
                    id="slice_chillies",
                    text="Slice 2 green chillies and measure chilli powder",
                    bowl="Garnish Chillies",
                    estimated_minutes=3,
                    jit_placement="during_step",
                    jit_step_id="s2",
                ),
                # Unmarked bowl scheduled during the very last step (s3, idx 2 == len-1) -> DEMOTED!
                PrepTaskItem(
                    id="last_step_task",
                    text="Chop fresh coriander",
                    bowl="Garnish Herbs",
                    estimated_minutes=2,
                    jit_placement="during_step",
                    jit_step_id="s3",
                ),
            ],
        )
    )
    edge_by_id = {t.id: t for t in edge_cases.prep_tasks}
    assert edge_by_id["late_spice"].jit_placement == "upfront"
    assert edge_by_id["late_spice"].jit_step_id == ""
    assert edge_by_id["marinade_noun"].jit_placement == "upfront"
    assert edge_by_id["marinade_noun"].jit_step_id == ""
    assert edge_by_id["soak_cashews"].jit_placement == "upfront"
    assert edge_by_id["soak_cashews"].jit_step_id == ""
    assert edge_by_id["bring_water"].jit_placement == "during_step"
    assert edge_by_id["bring_water"].jit_step_id == "s1"
    assert edge_by_id["slice_chillies"].jit_placement == "during_step"
    assert edge_by_id["slice_chillies"].jit_step_id == "s2"
    assert edge_by_id["last_step_task"].jit_placement == "upfront"
    assert edge_by_id["last_step_task"].jit_step_id == ""
