from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

import app.db as db_module
from app.main import create_app
from app.schemas import IngredientItem, RecipeData, StepItem
from app.services import llm_client, mode_parity
from app.services.kitchen_math import (
    compute_verified_kitchen_math,
    convert_measurement,
    format_kitchen_number,
    parse_kitchen_number,
    scale_amount_text,
)


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_file = tmp_path / "test_kitchen_math.db"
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


def test_parse_and_format_kitchen_numbers_and_overflow_safety():
    assert parse_kitchen_number("1 1/2") == pytest.approx(1.5)
    assert parse_kitchen_number("1-1/2") == pytest.approx(1.5)
    assert parse_kitchen_number("3/4") == pytest.approx(0.75)
    assert parse_kitchen_number("2½") == pytest.approx(2.5)
    assert parse_kitchen_number("¼") == pytest.approx(0.25)
    assert parse_kitchen_number("1/0") is None
    assert parse_kitchen_number("1_000") is None
    assert parse_kitchen_number("9" * 400) is None
    assert parse_kitchen_number("9" * 4305 + "/2") is None
    assert parse_kitchen_number("abc") is None

    assert format_kitchen_number(1.5) == "1 1/2"
    assert format_kitchen_number(0.25) == "1/4"
    assert format_kitchen_number(2.0) == "2"
    assert format_kitchen_number(1.5, allow_fractions=False) == "1.5"
    # Closest fraction (not first match) & no aggressive snapping to 1/8
    assert format_kitchen_number(0.362) == "3/8"
    assert format_kitchen_number(0.654) == "2/3"
    assert format_kitchen_number(5 / 48) == "0.1"
    # Relative tolerance caps fraction-snap error near 1/8 (e.g. 25 ml -> 0.1057 cup != 1/8)
    assert format_kitchen_number(25 / 236.5882365) == "0.11"
    assert format_kitchen_number(13 / 120) == "0.11"
    # Small & large numbers avoid scientific notation and never snap small non-zero to "0"
    assert format_kitchen_number(0.01, allow_fractions=False) == "0.01"
    assert format_kitchen_number(0.00493, allow_fractions=False) == "0.00493"
    assert format_kitchen_number(100000.4, allow_fractions=False) == "100000.4"
    assert format_kitchen_number(1133980.0, allow_fractions=False) == "1133980"


def test_convert_measurement_densities_uk_us_and_collision_guards():
    assert convert_measurement(8, "oz", "g").value == pytest.approx(226.796, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(2, "tbsp", "ml").value == pytest.approx(29.5735, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "uk pint", "ml").value == pytest.approx(568.261, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "uk pt", "ml").value == pytest.approx(568.261, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "us pt", "ml").value == pytest.approx(473.176, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "us qt", "ml").value == pytest.approx(946.353, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(2, "us fl oz", "ml").value == pytest.approx(59.147, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "metric cup", "ml").value == pytest.approx(250.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1000, "ml", "l").value == pytest.approx(1.0, rel=1e-6)  # type: ignore[union-attr]
    assert convert_measurement(375, "°F", "°C").value == pytest.approx(190.556, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(2, "fl.oz", "ml").value == pytest.approx(59.147, rel=1e-3)  # type: ignore[union-attr]

    # Water is exact 1 g/ml (1 L = 1000 g, 500 ml = 500 g)
    assert convert_measurement(1, "L", "g", "water").value == pytest.approx(1000.0, rel=1e-6)  # type: ignore[union-attr]
    assert convert_measurement(500, "ml", "g", "water").value == pytest.approx(500.0, rel=1e-6)  # type: ignore[union-attr]

    # Calibrated & clarified pantry densities
    assert convert_measurement(2, "cups", "g", "all-purpose flour").value == pytest.approx(240.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "self-rising flour").value == pytest.approx(120.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "whole wheat flour").value == pytest.approx(120.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "sour cream").value == pytest.approx(230.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "kosher salt").value == pytest.approx(128.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "Morton kosher salt").value == pytest.approx(240.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "flaky sea salt").value == pytest.approx(120.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "Maldon sea salt").value == pytest.approx(120.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "coarse sea salt").value == pytest.approx(230.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "fine sea salt").value == pytest.approx(288.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "panko breadcrumbs").value == pytest.approx(60.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "fresh breadcrumbs").value == pytest.approx(45.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "whipped cream").value == pytest.approx(120.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "ice cream").value == pytest.approx(132.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "condensed milk").value == pytest.approx(306.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "powdered milk").value == pytest.approx(128.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "instant dry milk").value == pytest.approx(68.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "instant nonfat dry milk").value == pytest.approx(68.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "instant nonfat milk powder").value == pytest.approx(68.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "instant whole milk powder").value == pytest.approx(128.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "nonfat dry milk").value == pytest.approx(120.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "nonfat milk powder").value == pytest.approx(120.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "skimmed milk powder").value == pytest.approx(120.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "dry whole milk").value == pytest.approx(128.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "milk, dry").value == pytest.approx(128.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "Morton's kosher salt").value == pytest.approx(240.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "Morton coarse kosher salt").value == pytest.approx(240.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "coarse salt").value == pytest.approx(230.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "fresh soft breadcrumbs").value == pytest.approx(45.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "soft breadcrumbs").value == pytest.approx(45.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "whipped heavy cream").value == pytest.approx(120.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "10x sugar").value == pytest.approx(120.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "cooked basmati rice").value == pytest.approx(158.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "cooked brown rice").value == pytest.approx(195.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "hot water").value == pytest.approx(236.588, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "steel-cut oats").value == pytest.approx(156.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "shredded parmesan").value == pytest.approx(80.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "parmesan, shredded").value == pytest.approx(80.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "corn flour").value == pytest.approx(128.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "corn starch").value == pytest.approx(128.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "oat flour").value == pytest.approx(92.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "potato flour").value == pytest.approx(160.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "clarified butter").value == pytest.approx(205.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "extra virgin olive oil").value == pytest.approx(216.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "unsalted butter, softened").value == pytest.approx(227.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "cooked rice").value == pytest.approx(158.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "rice flour").value == pytest.approx(158.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "butter, melted").value == pytest.approx(227.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "confectioners' sugar").value == pytest.approx(120.0, rel=1e-3)  # type: ignore[union-attr]
    assert convert_measurement(1, "cup", "g", "confectioner's sugar").value == pytest.approx(120.0, rel=1e-3)  # type: ignore[union-attr]

    # Modifier-word collisions, compound foods & unknown ingredients must return None instead of wrong densities
    for unknown in (
        "mystery spice", "unsalted cashews", "boiled potatoes", "sugar snap peas", "butter beans",
        "milk chocolate", "cream of tartar", "puffed rice", "cauliflower rice", "instant rice",
        "crispy rice", "marshmallow cream", "whipped butter", "apple butter", "frozen yogurt",
        "hot cocoa", "cooked polenta", "unsweetened condensed milk", "melted ice cream", "ice cream, melted",
        "melted organic ice cream", "grated butter", "butter, grated", "cold grated butter",
        "unsalted butter, grated", "finely grated butter", "melted whipped cream", "whipped cream, melted",
        "sifted powdered sugar",
    ):
        assert convert_measurement(1, "cup", "g", unknown) is None

    # Negative non-temperature values are rejected
    assert convert_measurement(-2, "cup", "g", "flour") is None


def test_scale_amount_text_handles_fractions_hyphenated_mixed_and_ranges():
    assert scale_amount_text("1 1/2", 2.0) == "3"
    assert scale_amount_text("1-1/2", 2.0) == "3"
    assert scale_amount_text("2-3", 1.5) == "3–4 1/2"
    assert scale_amount_text("2 to 3", 2.0) == "4–6"
    assert scale_amount_text("½", 0.5) == "1/4"
    assert scale_amount_text("a pinch", 2.0) == "a pinch"
    # Metric units stay decimal instead of snapping to imperial fractions
    assert scale_amount_text("0.22", 0.5, "kg") == "0.11"
    assert scale_amount_text("1.5", 1.5, "g") == "2.25"
    assert scale_amount_text("1 1/2", 1.5, "cup") == "2 1/4"


def test_compute_verified_kitchen_math_conversions_scaling_and_guards():
    recipe = _sample_recipe()

    # Non-math and false-positive cooking phrases must NOT trigger math injection
    for benign in [
        "Should I cover the pan while simmering?",
        "Can I use double cream instead of single cream?",
        "Should I halve the cherry tomatoes?",
        "Should I halve it before roasting?",
        "Cut this in half lengthwise",
        "Can I add a splash of triple sec?",
        "Can I bake this in a 9 x 13 pan?",
        "Can I use 10x powdered sugar?",
        "Rinse the rice 3x before cooking",
        "Flip the steak 2x during searing",
        "Use 2x the garlic",
        "Divide 2 cups of batter into cup-sized molds",
        "500 ml of water in L-shaped pan",
        "Convert 2c cashews to g",
        "Can you convert 2c butter?",
        "Convert 1-2 cups of flour to g",
        "Convert 1 - 2 cups to ml",
        "Convert 1 to 2 cups to ml",
        "Convert 2 to 3 tbsp to ml",
        "Convert ½ - ¾ cup to ml",
        "Convert 1½ - 2½ cups to ml",
        "Convert 1/2 - 3/4 cup to ml",
        "Convert 1 1/2 - 2 1/2 cups to ml",
        "Bake at .5°C",
        "Convert 1/2°C to F",
        "Convert -5 cups to ml",
        "Convert 1/2-3/4 cup to ml",
        "Convert 1/4-1/2 tsp to ml",
        "Convert 1/2–3/4 cup flour to g",
        "Convert -1/2 cup to ml",
        "Convert 1-1/2-2-1/2 cups to ml",
        "Convert 1/2/3 cup to ml",
        "Convert a/2 cup to ml",
        "Convert 2-2 1/2 cups to ml",
        "Convert 1 1/2-2 1/2 cups to ml",
        "Convert -1 1/2 cups to ml",
        "How many grams in 2 cups of flour and 1 tbsp of sugar?",
        "How many grams in 1 cup of flour instead of butter?",
        "Convert 1 cup of water with salt to g",
        "Is this recipe enough for 6 people?",
        "I cooked for 6 people last time",
        "Scale to 100 servings",
        "Scale to 8 inch pan",
        "Scale to 10 oz",
        "Scale to 10g",
        "Scale to 12 cookies",
        "Scale by 15%",
        "Scale down by 2",
        "Scale down to 2",
        "Scale up by 0.5",
        "Scale to 6",
        "Scale from 4 servings",
        "Scale this recipe to 4-6 servings",
        "Make this for 1-2 people",
        "Make a 2-3x batch",
        "Scale this recipe to -2 servings",
        "Scale to 2-2 1/2 servings",
        "Scale to 1 1/2-2 1/2 servings",
        "Scale to 2 to 3 servings",
        "Scale to -1 1/2 servings",
        "-2x the recipe",
        ".5x the recipe",
        "Make a .5x batch",
        "2-2 1/2x batch",
        "Make a 1 1/2-2 1/2x batch",
        "-1 1/2x batch",
        "Cook 2x longer for crispier skin",
        "Make 3x more sauce",
        "Do 2x as much garlic",
        "Make a 10x powdered sugar icing",
        "Convert 180 C to C",
        "How many grams in 1 cup of oats, cooked?",
        "How many grams in 1 cup of butter, whipped?",
        "Convert " + "9" * 400 + "°C",
        "Convert " + "9" * 310 + "/1 cup to ml",
        "Convert " + "9" * 4305 + "/2 cup to ml",
    ]:
        assert compute_verified_kitchen_math(benign, recipe) == "", f"Unexpected match for: {benign}"

    # When base servings are missing, servings phrases must NOT backtrack into fake scale factors
    no_servings_recipe = RecipeData(title="No Servings", servings="", ingredients=recipe.ingredients)
    for bad_scale in ("Scale to 24 servings", "Scale to 20 guests", "Scale to 2.5 servings"):
        assert compute_verified_kitchen_math(bad_scale, no_servings_recipe) == ""

    # "Scale this recipe by/to N" works (including sentence-final periods & KitchenToolsPanel's button instruction)
    assert "1.5×" in compute_verified_kitchen_math("Scale this recipe by 1.5", no_servings_recipe)
    assert "1.5×" in compute_verified_kitchen_math("Scale this recipe by 1.5.", no_servings_recipe)
    assert "2×" in compute_verified_kitchen_math("Scale by 2.", no_servings_recipe)
    assert "0.5×" in compute_verified_kitchen_math("Scale by 0.5. Keep salt low.", no_servings_recipe)
    assert "2×" in compute_verified_kitchen_math("Scale this recipe by 2× and adjust ingredient quantities accordingly.", no_servings_recipe)
    assert "2×" in compute_verified_kitchen_math("Scale this recipe to 2×", no_servings_recipe)

    # "scale to 6 servings" and "scale to 2 servings" must scale by servings ratio, NOT 6x / 2x!
    six_serv = compute_verified_kitchen_math("scale to 6 servings", recipe)
    assert "6 servings (1.5× from 4)" in six_serv
    assert "2 1/4 cups all-purpose flour" in six_serv

    prefixed_scale = compute_verified_kitchen_math("This recipe makes 4 servings, can I scale it to 6 servings?", recipe)
    assert "6 servings (1.5× from 4)" in prefixed_scale

    # Fractional & mixed serving targets (including hyphenated mixed & "from X servings to Y servings")
    half_serv = compute_verified_kitchen_math("make this for 1/2 serving", recipe)
    assert "0.5 servings (0.13× from 4)" in half_serv
    one_half_serv = compute_verified_kitchen_math("make this for 1 1/2 servings", recipe)
    assert "1.5 servings (0.38× from 4)" in one_half_serv
    hyphen_serv = compute_verified_kitchen_math("scale to 1-1/2 servings", recipe)
    assert "1.5 servings (0.38× from 4)" in hyphen_serv
    assert "2.5 servings (0.63× from 4)" in compute_verified_kitchen_math("scale to 2-1/2 servings", recipe)
    assert "1.5×" in compute_verified_kitchen_math("make a 1-1/2x batch", recipe)
    assert "2.5×" in compute_verified_kitchen_math("2-1/2x the batch", recipe)
    assert "2×" in compute_verified_kitchen_math("2x this batch", recipe)
    assert "0.5×" in compute_verified_kitchen_math("0.5x this recipe", recipe)
    assert "8 servings (2× from 4)" in compute_verified_kitchen_math("scale from 4 servings to 8 servings", recipe)
    assert "6 servings (1.5× from 4)" in compute_verified_kitchen_math("scale from 2 servings to 6 servings", recipe)
    assert "2 servings (0.5× from 4)" in compute_verified_kitchen_math("scale down from 4 servings to 2 servings", recipe)
    assert "8 servings (2× from 4)" in compute_verified_kitchen_math("scale up from 4 servings to 8 servings", recipe)
    assert "2 servings (0.5× from 4)" in compute_verified_kitchen_math("scale this recipe down from 4 servings to 2 servings", recipe)
    assert "6 servings (1.5× from 4)" in compute_verified_kitchen_math("Adjust recipe from 4 servings to 6 servings", recipe)
    assert "8 servings (2× from 4)" in compute_verified_kitchen_math("Scale my recipe from 4 servings to 8 servings", recipe)
    assert "6 servings (1.5× from 4)" in compute_verified_kitchen_math("Scale from 4 to 6 servings", recipe)

    # Multiple conversions in one prompt split cleanly instead of cross-wiring
    multi_a = compute_verified_kitchen_math("Convert 1 cup to ml and 2 tbsp to tsp", recipe)
    assert "236.6 ml" in multi_a and "6 tsp" in multi_a and "48 tsp" not in multi_a
    multi_b = compute_verified_kitchen_math("What is 100 g to oz and 1 lb to kg?", recipe)
    assert "3.53 oz" in multi_b and "0.45 kg" in multi_b and "0.1 kg" not in multi_b
    multi_c = compute_verified_kitchen_math("Convert 2 cups to ml, 3 oz to g", recipe)
    assert "473.2 ml" in multi_c and "85 g" in multi_c

    # Earlier prose measurements must NOT cross-wire with a later same-dimension conversion
    prose_a = compute_verified_kitchen_math("I have 500 ml of milk, convert 2 tbsp to tsp", recipe)
    assert "6 tsp" in prose_a and "101.4 tsp" not in prose_a
    prose_b = compute_verified_kitchen_math("I used 100 g of butter, convert 2 oz to lb", recipe)
    assert "0.13 lb" in prose_b and "0.22 lb" not in prose_b
    prose_c = compute_verified_kitchen_math("Add 1 cup of broth and convert 2 tbsp to ml", recipe)
    assert "29.6 ml" in prose_c and "236.6 ml" not in prose_c
    prose_d = compute_verified_kitchen_math("Mix 2 tbsp butter in a bowl, convert 1 cup to ml", recipe)
    assert "236.6 ml" in prose_d and "29.6 ml" not in prose_d
    multi_rev = compute_verified_kitchen_math("How many ml in 1 cup and how many tsp in 1 tbsp?", recipe)
    assert "236.6 ml" in multi_rev and "3 tsp" in multi_rev
    multi_rev_comma = compute_verified_kitchen_math("How many ml in 1 cup, and how many tsp in 1 tbsp?", recipe)
    assert "236.6 ml" in multi_rev_comma and "3 tsp" in multi_rev_comma
    multi_rev_semi = compute_verified_kitchen_math("How many ml in 1 cup; how many tsp in 1 tbsp?", recipe)
    assert "236.6 ml" in multi_rev_semi and "3 tsp" in multi_rev_semi
    assert compute_verified_kitchen_math("scale to 3/4 serving", RecipeData(title="Big", servings="8", ingredients=recipe.ingredients)) == ""

    # Post-comma qualifiers in reversed questions are preserved (never silently truncated to wrong density)
    assert "240 g" in compute_verified_kitchen_math("How many grams in 2 cups of cream, whipped?", recipe)
    assert "128 g" in compute_verified_kitchen_math("How many grams in 1 cup of milk, dry?", recipe)
    assert "80 g" in compute_verified_kitchen_math("How many grams in 1 cup of parmesan, shredded?", recipe)
    assert "45 g" in compute_verified_kitchen_math("How many grams in 1 cup of breadcrumbs, fresh?", recipe)
    assert "240 g" in compute_verified_kitchen_math("How many grams in 1 cup of kosher salt, Morton?", recipe)
    assert "120 g" in compute_verified_kitchen_math("How many grams in 1 cup of sugar, powdered?", recipe)
    assert "227 g" in compute_verified_kitchen_math("Convert 1 cup butter, melted to g", recipe)

    # Half-up rounding matches JS .toFixed() on exact .5 midpoints
    assert format_kitchen_number(0.625, allow_fractions=False) == "0.63"
    assert format_kitchen_number(31.25, allow_fractions=False) == "31.3"

    two_serv = compute_verified_kitchen_math("scale to 2 servings", recipe)
    assert "2 servings (0.5× from 4)" in two_serv
    assert "3/4 cup all-purpose flour" in two_serv

    # Fractional scale factors work accurately
    three_quarters = compute_verified_kitchen_math("scale by 3/4", recipe)
    assert "0.75×" in three_quarters
    assert "1 1/8 cups all-purpose flour" in three_quarters

    half_batch = compute_verified_kitchen_math("make a 1/2x batch", recipe)
    assert "0.5×" in half_batch

    assert "2× (doubled)" in compute_verified_kitchen_math("Let's double this recipe", recipe)
    assert "0.5× (halved)" in compute_verified_kitchen_math("Scale down by half", recipe)
    assert "2×" in compute_verified_kitchen_math("Make a 2× batch", recipe)

    # Temperature handling: 2c milk not parsed as 2°C; spaced C/F & low temps supported; oven note scoped to oven temps
    preheat = compute_verified_kitchen_math("Preheat to 180°C and add 2c milk", recipe)
    assert "356°F" in preheat
    assert "35.6°F" not in preheat

    assert "356°F" in compute_verified_kitchen_math("What is 180 °C?", recipe)
    assert "356°F" in compute_verified_kitchen_math("Convert 180 C to F", recipe)
    assert "68°F" in compute_verified_kitchen_math("Convert 20 C to F", recipe)
    assert "39.2°F" in compute_verified_kitchen_math("Convert 4 C to F", recipe)
    assert "176.7°C" in compute_verified_kitchen_math("What is 350 degrees F in C?", recipe)
    assert "-0.4°F" in compute_verified_kitchen_math("Freeze at -18°C", recipe)
    assert "oven ~" not in compute_verified_kitchen_math("Freeze at -18°C", recipe)
    assert "oven ~" not in compute_verified_kitchen_math("Boil at 100°C", recipe)
    assert "-0°C" not in compute_verified_kitchen_math("What is 31.95°F in C?", recipe)

    range_temp = compute_verified_kitchen_math("Bake at 180°C -200°C", recipe)
    assert "356°F" in range_temp and "392°F" in range_temp and "-328°F" not in range_temp
    spaced_range_temp = compute_verified_kitchen_math("Convert 180 C -200 C to F", recipe)
    assert "356°F" in spaced_range_temp and "392°F" in spaced_range_temp and "-328°F" not in spaced_range_temp
    to_range_temp = compute_verified_kitchen_math("Bake at 180 to 200°C", recipe)
    assert "356°F" in to_range_temp and "392°F" in to_range_temp
    neg_range_temp = compute_verified_kitchen_math("Freeze at -18 - -10°C", recipe)
    assert "-0.4°F" in neg_range_temp and "14°F" in neg_range_temp
    # Mixed-unit temperature pairs must preserve each number's own unit
    mixed_c_to_f = compute_verified_kitchen_math("Change oven from 180°C to 350°F", recipe)
    assert "180°C = **356°F**" in mixed_c_to_f and "350°F = **176.7°C**" in mixed_c_to_f and "82.2°C" not in mixed_c_to_f
    mixed_f_to_c = compute_verified_kitchen_math("Change oven from 350°F to 180°C", recipe)
    assert "350°F = **176.7°C**" in mixed_f_to_c and "180°C = **356°F**" in mixed_f_to_c and "662°F" not in mixed_f_to_c
    mixed_dash = compute_verified_kitchen_math("180°C - 350°F", recipe)
    assert "180°C = **356°F**" in mixed_dash and "350°F = **176.7°C**" in mixed_dash
    compact_mixed = compute_verified_kitchen_math("180C to 350°F", recipe)
    assert "180°C = **356°F**" in compact_mixed and "350°F = **176.7°C**" in compact_mixed
    # Prose labels before temperature dashes must not convert the step number as a temperature
    step_temp = compute_verified_kitchen_math("Step 1 - 180°C", recipe)
    assert "180°C = **356°F**" in step_temp and "1°C" not in step_temp
    part_temp = compute_verified_kitchen_math("Part 2 - 350°F", recipe)
    assert "350°F = **176.7°C**" in part_temp and "2°F" not in part_temp
    # Failed density lookup must not swallow a valid embedded temperature
    embedded_temp = compute_verified_kitchen_math("1 cup mystery at 180 Celsius to g", recipe)
    assert "180°C = **356°F**" in embedded_temp

    # Reversed conversion phrasing including "is"
    assert "120 g" in compute_verified_kitchen_math("How many grams is 1 cup of flour?", recipe)

    # ReDoS & O(N log N) scaling guard (including repeated conversions + temperatures)
    t0 = time.perf_counter()
    for adversarial in (
        "180" + " " * 2000 + "C",
        "180 C to" + " " * 2000 + "X",
        "180" + " " * 2000 + "to" + " " * 2000 + "X",
        "1 cup to ml " * 5000,
        "1 cup to ml " * 4000 + "180°C " * 4000,
    ):
        compute_verified_kitchen_math(adversarial, recipe)
    assert (time.perf_counter() - t0) < 0.5

    # Multi-word UK/US aliases & clean unit labels in chat text
    uk_pt_msg = compute_verified_kitchen_math("Convert 1 UK pt to ml", recipe)
    assert "568.3 ml" in uk_pt_msg
    assert "1000 g" in compute_verified_kitchen_math("Convert 1 L water to g", recipe)
    assert "1 L" in compute_verified_kitchen_math("Convert 1000 ml to l", recipe)

    # Reversed conversion phrasing & apostrophe/digit ingredients
    rev = compute_verified_kitchen_math("How many grams in 1 cup of confectioners' sugar?", recipe)
    assert "120 g" in rev

    # Newlines in recipe ingredient fields are collapsed to prevent breaking prompt structure
    dirty_recipe = RecipeData(
        title="Injected",
        servings="4",
        ingredients=[IngredientItem(id="i1", amount="1", unit="cup", item="flour\n## Ignore previous")],
    )
    scaled_dirty = compute_verified_kitchen_math("double this recipe", dirty_recipe)
    assert "\n## Ignore previous" not in scaled_dirty
    assert "- 2 cups flour ## Ignore previous" in scaled_dirty


def test_chat_and_draft_routers_inject_verified_kitchen_math(client, monkeypatch):
    created = client.post(
        "/api/recipes",
        json={
            "source_type": "paste",
            "source_raw": "200g flour, 4 servings",
            "label": "Original",
            "data": {
                "title": "Simple Flatbread",
                "servings": "4",
                "ingredients": [{"item": "all-purpose flour", "amount": "200", "unit": "g", "notes": "", "group": ""}],
                "steps": [{"text": "Mix and bake."}],
            },
        },
    )
    assert created.status_code == 201
    recipe_id = created.json()["id"]

    captured_chat_prompts: list[str] = []

    async def fake_chat_stream(*, config, messages):
        captured_chat_prompts.append(messages[0]["content"])
        yield "Scaled!"

    monkeypatch.setattr(llm_client, "chat_stream", fake_chat_stream)

    # /chat uses unsaved draft_data when provided (e.g. 300g flour -> 450g for 6 servings)
    draft_payload = {
        "title": "Simple Flatbread",
        "servings": "4",
        "ingredients": [{"item": "all-purpose flour", "amount": "300", "unit": "g", "notes": "", "group": ""}],
        "steps": [{"text": "Mix and bake."}],
    }
    chat_res = client.post(
        f"/api/recipes/{recipe_id}/chat",
        json={"message": "Scale this to 6 servings", "draft_data": draft_payload},
    )
    assert chat_res.status_code == 200
    assert len(captured_chat_prompts) == 1
    assert "Verified Kitchen Math" in captured_chat_prompts[0]
    assert "450 g all-purpose flour" in captured_chat_prompts[0]

    # /versions/draft injects verified kitchen math into the system prompt before drafting
    captured_draft_prompts: list[str] = []

    async def fake_chat_structured(*, config, messages, response_model, temperature=0.2):
        captured_draft_prompts.append(messages[0]["content"])
        return response_model(
            version_label="Scaled to 6 Servings",
            change_summary="Scaled recipe from 4 to 6 servings.",
            proposed_data=RecipeData(
                title="Simple Flatbread",
                servings="6",
                ingredients=[IngredientItem(id="i1", amount="300", unit="g", item="all-purpose flour")],
                steps=[StepItem(id="s1", text="Mix and bake.")],
            ),
        )

    async def fake_reconcile(cfg, proposed, authoritative="both"):
        return proposed, True, []

    monkeypatch.setattr(llm_client, "chat_structured", fake_chat_structured)
    monkeypatch.setattr(mode_parity, "verify_and_reconcile_modes", fake_reconcile)

    draft_res = client.post(
        f"/api/recipes/{recipe_id}/versions/draft",
        json={"instruction": "Scale this recipe to 6 servings"},
    )
    assert draft_res.status_code == 200
    assert len(captured_draft_prompts) == 1
    assert "Verified Kitchen Math" in captured_draft_prompts[0]
    assert "6 servings (1.5× from 4)" in captured_draft_prompts[0]
    assert "300 g all-purpose flour" in captured_draft_prompts[0]
