from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy.orm import sessionmaker

import app.db as db_module
from app.main import create_app
from app.schemas import ActiveTimerContext, ChatRequest, CookModeContext, RecipeData
from app.services import ollama_client
from app.services.context_builder import format_cook_context_block
from app.services.kitchen_math import (
    _scale_inline_note_measurements,
    _scale_servings_label,
    compute_verified_kitchen_math,
    format_live_scale_context,
)


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_file = tmp_path / "test_cook_context.db"
    test_engine = db_module.make_engine(str(db_file))
    TestSessionLocal = sessionmaker(bind=test_engine, autoflush=False, autocommit=False, expire_on_commit=False)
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


def test_cook_mode_context_validation_clamping_and_edge_cases():
    long_step = "Simmer gently. " * 60  # > 500 chars
    ctx = CookModeContext(
        stage="cook",
        mode="prepare_first",
        done_prep_count=6,
        total_prep_count=8,
        done_steps_count=2,
        total_steps_count=5,
        current_step_number=3,
        current_step_text=long_step,
        active_timers=[
            ActiveTimerContext(label="Overnight\nbrine", remaining_seconds=90000, total_seconds=90000, status="running"),
            ActiveTimerContext(label="Negative clamp", remaining_seconds=-5, total_seconds=0, status="finished"),
        ],
    )
    assert ctx.current_step_text is not None and len(ctx.current_step_text) <= 500
    assert ctx.active_timers[0].remaining_seconds == 86400
    assert ctx.active_timers[0].total_seconds == 86400
    assert ctx.active_timers[1].remaining_seconds == 0
    assert ctx.active_timers[1].total_seconds == 1

    # Whitespace-only step text normalizes to None
    ws_ctx = CookModeContext(stage="cook", mode="cookbook_prose", current_step_text="   ")
    assert ws_ctx.current_step_text is None

    # Oversized integers clamp cleanly without OverflowError (no HTTP 500)
    huge_timer = ActiveTimerContext(label="Huge", remaining_seconds=10**400, total_seconds=10**400, status="running")
    assert huge_timer.remaining_seconds == 86400
    assert huge_timer.total_seconds == 86400

    # Non-finite floats (Infinity/NaN) and booleans are rejected cleanly with ValidationError (422)
    with pytest.raises(ValidationError):
        ActiveTimerContext(label="Bad", remaining_seconds=float("inf"), total_seconds=60, status="running")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        ActiveTimerContext(label="Bad", remaining_seconds=True, total_seconds=60, status="running")  # type: ignore[arg-type]

    # >20 timers rejected cleanly
    with pytest.raises(ValidationError):
        CookModeContext(
            stage="cook",
            mode="prepare_first",
            active_timers=[
                ActiveTimerContext(label=f"T{i}", remaining_seconds=60, total_seconds=60, status="running")
                for i in range(21)
            ],
        )


def test_format_cook_context_block_covers_all_modes_and_stages():
    assert format_cook_context_block(None) == ""

    # Prepare stage omits Current step so LLM focuses on prep
    prep_ctx = CookModeContext(
        stage="prep",
        mode="prepare_first",
        done_prep_count=3,
        total_prep_count=8,
        done_steps_count=0,
        total_steps_count=5,
        current_step_number=1,
        current_step_text="Heat oil",
    )
    prep_block = format_cook_context_block(prep_ctx)
    assert "Prepare stage · Prepare First" in prep_block
    assert "3/8 items checked" in prep_block
    assert "Current step" not in prep_block
    assert "Active timers: none running" in prep_block

    # Cookbook prose with total_prep_count=0 omits prep checklist line
    prose_ctx = CookModeContext(
        stage="cook",
        mode="cookbook_prose",
        done_prep_count=0,
        total_prep_count=0,
        done_steps_count=5,
        total_steps_count=5,
    )
    prose_block = format_cook_context_block(prose_ctx)
    assert "Cookbook Prose" in prose_block
    assert "Prep checklist progress" not in prose_block
    assert "All cooking steps are checked off." in prose_block

    # Current step number without step text still renders gracefully
    step_only = CookModeContext(stage="cook", mode="prep_as_you_go", current_step_number=3, current_step_text=None)
    assert "- Current step: Step 3" in format_cook_context_block(step_only)

    # Full cooking context with timers & newline sanitization
    ctx = CookModeContext(
        stage="cook",
        mode="prepare_first",
        done_prep_count=6,
        total_prep_count=8,
        done_steps_count=2,
        total_steps_count=5,
        current_step_number=3,
        current_step_text="Add Bowl B spices\nand toast for 1 minute.",
        active_timers=[
            ActiveTimerContext(label="Rice\nsimmer", remaining_seconds=425, total_seconds=720, status="running"),
        ],
    )
    req = ChatRequest(message="Is the rice ready?", cook_context=ctx)
    assert req.cook_context is not None
    block = format_cook_context_block(ctx)
    assert "Add Bowl B spices and toast for 1 minute." in block
    assert "Rice simmer (running, 07:05 left of 12:00)" in block


def test_chat_endpoint_injects_cook_context_only_on_non_isolated_turns(client: TestClient, monkeypatch):
    created = client.post(
        "/api/recipes",
        json={
            "source_type": "manual",
            "data": {
                "title": "Context Test Stew",
                "ingredients": [{"amount": "1", "unit": "cup", "item": "stock"}],
                "steps": [{"text": "Simmer gently for 10 minutes.", "timer_minutes": 10}],
            },
        },
    ).json()
    recipe_id = created["id"]
    ver_id = created["active_version"]["id"]

    captured: list[str] = []

    async def fake_stream(base_url, model, messages, temperature=0.6):
        captured.append(messages[0]["content"])
        yield "Looks good!"

    monkeypatch.setattr(ollama_client, "chat_stream", fake_stream)

    cook_payload = {
        "stage": "cook",
        "mode": "prepare_first",
        "done_prep_count": 2,
        "total_prep_count": 2,
        "done_steps_count": 0,
        "total_steps_count": 1,
        "current_step_number": 1,
        "current_step_text": "Simmer gently for 10 minutes.",
        "active_timers": [{"label": "Step 1", "remaining_seconds": 300, "total_seconds": 600, "status": "running"}],
    }

    r_with = client.post(f"/api/recipes/{recipe_id}/chat", json={"message": "Almost done?", "version_id": ver_id, "cook_context": cook_payload})
    assert r_with.status_code == 200
    assert len(captured) == 1
    assert "Live Kitchen State" in captured[-1]
    assert "Step 1 (running, 05:00 left of 10:00)" in captured[-1]

    r_without = client.post(f"/api/recipes/{recipe_id}/chat", json={"message": "Any tips?", "version_id": ver_id})
    assert r_without.status_code == 200
    assert len(captured) == 2
    assert "Live Kitchen State" not in captured[-1]

    r_update = client.post(
        f"/api/recipes/{recipe_id}/chat/update",
        json={"message": "Should we add garlic?", "version_id": ver_id, "cook_context": cook_payload, "history": []},
    )
    assert r_update.status_code == 200
    assert len(captured) == 3
    assert "Live Kitchen State" not in captured[-1]


def test_live_scale_context_and_chat_endpoint_do_not_create_version(client: TestClient, monkeypatch):
    recipe_data = RecipeData(
        title="Scalable Risotto",
        servings="4 servings",
        ingredients=[
            {"amount": "1,000", "unit": "g", "item": "risotto rice"},
            {"amount": ".5", "unit": "cup", "item": "wine"},
            {"amount": "1,5", "unit": "L", "item": "broth"},
            {"amount": "1 1/2", "unit": "cup", "item": "stock", "notes": "about 350ml, plus 2 tbsp extra"},
            {"amount": "2", "unit": "cans", "item": "chickpeas", "notes": "400g each"},
        ],
        steps=[{"text": "Simmer 18 minutes.", "timer_minutes": 18}],
    )
    assert format_live_scale_context(recipe_data, None) == ""
    assert format_live_scale_context(recipe_data, 1.0) == ""
    assert format_live_scale_context(recipe_data, 1.00005) == ""
    assert format_live_scale_context(recipe_data, 25.0) == ""

    doubled = format_live_scale_context(recipe_data, 2.0)
    assert "Active Live Scale" in doubled
    assert "**2×** (8 servings, scaled from 4 servings)" in doubled
    assert "- 2000 g risotto rice" in doubled
    assert "- 1 cup wine" in doubled
    assert "- 1,5 L broth" in doubled
    assert "- 3 cup stock — about 700ml, plus 4 tbsp extra" in doubled
    assert "- 4 cans chickpeas — 400g each" in doubled

    # Inline note scaling parity: dual-units, ratios, hyphen/to ranges, prose labels, every/container/paren guards
    assert _scale_inline_note_measurements("200g/7oz flour", 2.0) == "400g/14oz flour"
    assert _scale_inline_note_measurements("200g/7oz each", 2.0) == "200g/7oz each"
    assert _scale_inline_note_measurements("1 cup/240ml per serving", 2.0) == "1 cup/240ml per serving"
    assert _scale_inline_note_measurements("50g/100ml brine and 50g / 1 l water", 2.0) == "50g/100ml brine and 50g / 1 l water"
    assert _scale_inline_note_measurements("1 l / 1000ml stock and 1 l / 50g brine", 2.0) == "1 l / 1000ml stock and 1 l / 50g brine"
    assert _scale_inline_note_measurements("about 200g-300g", 2.0) == "about 400g-600g"
    assert _scale_inline_note_measurements("100g-150g each and 100g to 150g per serving", 2.0) == "100g-150g each and 100g to 150g per serving"
    assert _scale_inline_note_measurements("100-200g/3.5-7oz each and 1 cup/240ml/8 fl oz each", 2.0) == "100-200g/3.5-7oz each and 1 cup/240ml/8 fl oz each"
    assert _scale_inline_note_measurements("Bowl 1 — 200 g and Layer 1 — 100 g", 2.0) == "Bowl 1 — 400 g and Layer 1 — 200 g"
    assert _scale_inline_note_measurements("Add 200 ml stock and stir every 5 minutes.", 2.0) == "Add 400 ml stock and stir every 5 minutes."
    assert _scale_inline_note_measurements("Use 1 tsp salt for every 500 g flour in a 2 lb (900 g) loaf tin", 2.0) == "Use 1 tsp salt for every 500 g flour in a 2 lb (900 g) loaf tin"
    assert _scale_inline_note_measurements("Use 10 g salt per .5 kg flour and 10 g salt per 500 g (1 lb) flour", 2.0) == "Use 10 g salt per .5 kg flour and 10 g salt per 500 g (1 lb) flour"
    assert _scale_inline_note_measurements("Divide into 150 g (5 oz) each.", 2.0) == "Divide into 150 g (5 oz) each."

    # Servings label & Verified Kitchen Math parity on complex yield strings
    assert _scale_servings_label("4-6 servings", 2.0) == "8–12 servings"
    assert _scale_servings_label("1-2 servings", 0.505) == "0.51–1 serving"
    assert _scale_servings_label("4 Servings", 2.0) == "8 Servings"
    assert _scale_servings_label("9-inch pie (8 servings)", 2.0) == "9-inch pie (16 servings)"
    assert _scale_servings_label("9×13 pan (12 servings)", 2.0) == "9×13 pan (24 servings)"
    assert _scale_servings_label("2 L (8 servings)", 2.0) == "2 L (16 servings)"
    assert _scale_servings_label("Serves 4 — 1 cup each", 2.0) == "Serves 8 — 1 cup each"
    assert _scale_servings_label("30 minutes prep, 4 servings", 2.0) == "30 minutes prep, 8 servings"
    assert _scale_servings_label("2 hours chill (6 servings)", 2.0) == "2 hours chill (12 servings)"
    assert _scale_servings_label("2nd batch (4 servings)", 2.0) == "2nd batch (8 servings)"
    assert _scale_servings_label("100% whole wheat (4 servings)", 2.0) == "100% whole wheat (8 servings)"
    assert _scale_servings_label("1,5 servings", 2.0) == "1,5 servings"
    long_servings = "1" * 600
    assert _scale_servings_label(long_servings, 2.0) == long_servings

    pie_recipe = RecipeData(
        title="Pie",
        servings="9-inch pie (8 servings)",
        ingredients=[{"amount": "200", "unit": "g", "item": "flour"}],
        steps=[],
    )
    math_block = compute_verified_kitchen_math("Scale this recipe to 16 servings", pie_recipe)
    assert "2× from 8" in math_block
    assert "- 400 g flour" in math_block

    # Range servings, non-serving yields, near-1 factors, and empty ingredients
    range_recipe = RecipeData(title="Stew", servings="4-6 servings", ingredients=[], steps=[])
    range_ctx = format_live_scale_context(range_recipe, 2.0)
    assert "**2×** (8–12 servings, scaled from 4-6 servings)" in range_ctx
    assert range_ctx.endswith(".") and not range_ctx.endswith(":")

    cookie_recipe = RecipeData(title="Cookies", servings="Makes 12 cookies", ingredients=[], steps=[])
    cookie_ctx = format_live_scale_context(cookie_recipe, 1.5)
    assert "**1.5×** (Makes 18 cookies, scaled from Makes 12 cookies)" in cookie_ctx
    assert "**1.01×**" in format_live_scale_context(cookie_recipe, 1.01)
    assert "**0.9995×**" in format_live_scale_context(cookie_recipe, 0.9995)

    # ChatRequest boundary & rejection validation
    assert ChatRequest(message="Hi", scale_factor=0.1).scale_factor == 0.1
    assert ChatRequest(message="Hi", scale_factor=20.0).scale_factor == 20.0
    for bad_scale in (True, False, 0, -1, 0.01, 20.1, 10**400, float("nan"), float("inf"), float("-inf")):
        with pytest.raises(ValidationError):
            ChatRequest(message="Hi", scale_factor=bad_scale)  # type: ignore[arg-type]

    created = client.post(
        "/api/recipes",
        json={"source_type": "manual", "data": recipe_data.model_dump()},
    ).json()
    recipe_id = created["id"]
    ver_id = created["active_version"]["id"]

    # Invalid scale_factor returns HTTP 422 cleanly
    r_bad = client.post(
        f"/api/recipes/{recipe_id}/chat",
        json={"message": "Hi", "version_id": ver_id, "scale_factor": 25},
    )
    assert r_bad.status_code == 422

    captured: list[str] = []

    async def fake_stream(base_url, model, messages, temperature=0.6):
        captured.append(messages[0]["content"])
        yield "Use a wider pan."

    monkeypatch.setattr(ollama_client, "chat_stream", fake_stream)

    r_scaled = client.post(
        f"/api/recipes/{recipe_id}/chat",
        json={
            "message": "Is my pan big enough?",
            "version_id": ver_id,
            "scale_factor": 2,
            "cook_context": {"stage": "cook", "mode": "prepare_first", "current_step_number": 1},
        },
    )
    assert r_scaled.status_code == 200
    assert "Active Live Scale" in captured[-1]
    assert "Live Kitchen State" in captured[-1]
    assert "- 2000 g risotto rice" in captured[-1]
    assert "about 700ml" in captured[-1]

    r_unscaled = client.post(
        f"/api/recipes/{recipe_id}/chat",
        json={"message": "Any tips?", "version_id": ver_id, "scale_factor": 1},
    )
    assert r_unscaled.status_code == 200
    assert "Active Live Scale" not in captured[-1]

    r_update = client.post(
        f"/api/recipes/{recipe_id}/chat/update",
        json={"message": "Tweak salt?", "version_id": ver_id, "scale_factor": 2, "history": []},
    )
    assert r_update.status_code == 200
    assert "Active Live Scale" not in captured[-1]

    detail = client.get(f"/api/recipes/{recipe_id}").json()
    assert len(detail["versions"]) == 1
    assert detail["active_version"]["data"]["servings"] == "4 servings"
    assert detail["active_version"]["data"]["ingredients"][0]["amount"] == "1,000"
