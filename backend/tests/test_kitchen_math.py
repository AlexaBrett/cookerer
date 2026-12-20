from __future__ import annotations

import pytest

from app.schemas import IngredientItem, RecipeData
from app.services.kitchen_math import (
    compute_verified_kitchen_math,
    convert_measurement,
    format_kitchen_number,
    parse_kitchen_number,
    scale_amount_text,
)


def _sample_recipe() -> RecipeData:
    return RecipeData(
        title="Test Korma",
        servings="4",
        ingredients=[
            IngredientItem(id="i1", amount="1 1/2", unit="cup", item="all-purpose flour"),
            IngredientItem(id="i2", amount="2-3", unit="tbsp", item="butter"),
            IngredientItem(id="i3", amount="½", unit="tsp", item="salt"),
            IngredientItem(id="i4", amount="", unit="", item="fresh coriander", notes="to serve"),
        ],
    )


def test_parse_and_format_kitchen_numbers():
    assert parse_kitchen_number("1 1/2") == pytest.approx(1.5)
    assert parse_kitchen_number("3/4") == pytest.approx(0.75)
    assert parse_kitchen_number("2½") == pytest.approx(2.5)
    assert parse_kitchen_number("¼") == pytest.approx(0.25)
    assert parse_kitchen_number("1/0") is None
    assert parse_kitchen_number("abc") is None

    assert format_kitchen_number(1.5) == "1 1/2"
    assert format_kitchen_number(0.25) == "1/4"
    assert format_kitchen_number(2.0) == "2"
    assert format_kitchen_number(1.5, allow_fractions=False) == "1.5"


def test_convert_measurement_mass_volume_temp_and_densities():
    oz_to_g = convert_measurement(8, "oz", "g")
    assert oz_to_g is not None and oz_to_g.value == pytest.approx(226.796, rel=1e-3)

    tbsp_to_ml = convert_measurement(2, "tbsp", "ml")
    assert tbsp_to_ml is not None and tbsp_to_ml.value == pytest.approx(29.5735, rel=1e-3)

    f_to_c = convert_measurement(375, "°F", "°C")
    assert f_to_c is not None and f_to_c.value == pytest.approx(190.556, rel=1e-3)

    flour_g = convert_measurement(2, "cups", "g", "all-purpose flour")
    assert flour_g is not None and flour_g.value == pytest.approx(240.0, rel=1e-3)
    assert flour_g.ingredient_note == "all-purpose / plain flour"

    brown_sugar_g = convert_measurement(1, "cup", "g", "packed brown sugar")
    assert brown_sugar_g is not None and brown_sugar_g.value == pytest.approx(213.0, rel=1e-3)

    butter_cups = convert_measurement(113.5, "g", "cups", "butter")
    assert butter_cups is not None and butter_cups.value == pytest.approx(0.5, rel=1e-3)

    # Mass <-> volume without a known ingredient density returns None rather than guessing
    assert convert_measurement(1, "cup", "g", "mystery spice") is None
    # Substring collisions ("salt" in "unsalted", "oil" in "boiled") must not match
    assert convert_measurement(1, "cup", "g", "unsalted cashews") is None
    assert convert_measurement(1, "cup", "g", "boiled potatoes") is None
    # Negative non-temperature values are rejected
    assert convert_measurement(-2, "cup", "g", "flour") is None
    # Small non-zero values do not snap to "0"
    assert format_kitchen_number(0.01, allow_fractions=False) == "0.01"
    assert format_kitchen_number(0.00493, allow_fractions=False) == "0.00493"


def test_scale_amount_text_handles_fractions_and_ranges():
    assert scale_amount_text("1 1/2", 2.0) == "3"
    assert scale_amount_text("2-3", 1.5) == "3–4 1/2"
    assert scale_amount_text("½", 0.5) == "1/4"
    assert scale_amount_text("a pinch", 2.0) == "a pinch"


def test_compute_verified_kitchen_math_injects_exact_conversions_and_scaling():
    recipe = _sample_recipe()

    # Non-math and false-positive cooking phrases must NOT trigger scaling or temp conversions
    assert compute_verified_kitchen_math("Should I cover the pan while simmering?", recipe) == ""
    assert compute_verified_kitchen_math("Can I use double cream instead of single cream?", recipe) == ""
    assert compute_verified_kitchen_math("Should I halve the cherry tomatoes?", recipe) == ""
    assert compute_verified_kitchen_math("Can I add a splash of triple sec?", recipe) == ""
    assert compute_verified_kitchen_math("Can I bake this in a 9 x 13 pan?", recipe) == ""

    # "2 c flour to g" must convert cups, NOT falsely convert 2°C -> 35.6°F
    c_flour = compute_verified_kitchen_math("Convert 2 c flour to g", recipe)
    assert "240 g" in c_flour
    assert "35.6°F" not in c_flour

    # Spaced "180 °C" must be detected and converted accurately
    spaced_temp = compute_verified_kitchen_math("What is 180 °C?", recipe)
    assert "356°F" in spaced_temp

    conv_block = compute_verified_kitchen_math("Convert 2 cups all-purpose flour to g and 375°F to C", recipe)
    assert "Verified Kitchen Math" in conv_block
    assert "240 g" in conv_block
    assert "190.6°C" in conv_block

    scale_block = compute_verified_kitchen_math("Can you scale this recipe for 6 servings?", recipe)
    assert "6 servings (1.5× from 4)" in scale_block
    assert "2 1/4 cup all-purpose flour" in scale_block
    assert "3–4 1/2 tbsp butter" in scale_block
    assert "3/4 tsp salt" in scale_block

    double_block = compute_verified_kitchen_math("Let's double this recipe", recipe)
    assert "2× (doubled)" in double_block
    assert "3 cup all-purpose flour" in double_block

    unicode_mult = compute_verified_kitchen_math("Make a 2× batch", recipe)
    assert "2×" in unicode_mult
    assert "3 cup all-purpose flour" in unicode_mult

    # Unmatched "2c cashews to g" must not fall through to 2°C -> 35.6°F
    assert compute_verified_kitchen_math("Convert 2c cashews to g", recipe) == ""
