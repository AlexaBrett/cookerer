from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

from app.config import get_effective_llm_config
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


def test_context_builder_prioritizes_active_ancestry_over_newer_versions():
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
        change_summary="Origin v1",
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
        change_summary="Active v2 summary",
        created_at=now,
    )
    v3 = RecipeVersion(
        id="v3",
        recipe_id="r1",
        version_number=3,
        label="v3",
        parent_version_id="v2",
        data_json=v1_data.model_dump(),
        diff_from_parent_json=None,
        change_summary="Huge newer v3 " + ("x" * 250),
        created_at=now,
    )

    # Chatting on v2: budget fits v2 + its ancestor v1, omitting huge v3
    prompt, summary = build_recipe_system_prompt(recipe, [v1, v2, v3], [], v2, max_history_chars=260)
    assert "Active v2 summary" in prompt
    assert "Origin v1" in prompt
    assert "Omitted v3" in prompt
    assert summary.versions_count == 2
    assert summary.diffs_count == 0


def test_sqlite_in_memory_utc_roundtrip_parent_set_null_and_cascades():
    eng = make_engine(":memory:")
    init_db(eng)
    Session = sessionmaker(bind=eng, autoflush=False, autocommit=False)
    try:
        with Session() as db:
            plus_two = timezone(timedelta(hours=2))
            explicit_dt = datetime(2026, 10, 12, 14, 30, 0, tzinfo=plus_two)

            recipe = Recipe(title="Chili", source_type="manual", created_at=explicit_dt)
            db.add(recipe)
            db.flush()

            # Flush v1 first so v1.id is populated before linking v2.parent_version_id
            v1 = RecipeVersion(
                recipe_id=recipe.id,
                version_number=1,
                data_json=RecipeData(title="Chili").model_dump(),
            )
            db.add(v1)
            db.flush()
            assert v1.id is not None

            v2 = RecipeVersion(
                recipe_id=recipe.id,
                version_number=2,
                parent_version_id=v1.id,
                data_json=RecipeData(title="Chili v2").model_dump(),
            )
            db.add(v2)
            db.commit()

            recipe_id, v1_id, v2_id = recipe.id, v1.id, v2.id

            # Expire identity map to force a real SQLite SELECT through UTCDateTime.process_result_value
            db.expire_all()
            loaded = db.get(Recipe, recipe_id)
            assert loaded is not None
            assert loaded.created_at.tzinfo == timezone.utc
            assert loaded.created_at == datetime(2026, 10, 12, 12, 30, 0, tzinfo=timezone.utc)

            loaded_v2 = db.get(RecipeVersion, v2_id)
            assert loaded_v2 is not None
            assert loaded_v2.parent_version_id == v1_id

            # Duplicate (recipe_id, version_number) rejected by UniqueConstraint
            dup = RecipeVersion(
                recipe_id=recipe_id,
                version_number=1,
                data_json=RecipeData(title="Chili dup").model_dump(),
            )
            db.add(dup)
            with pytest.raises(IntegrityError):
                db.commit()
            db.rollback()

            note_v1 = Note(recipe_id=recipe_id, version_id=v1_id, content="Loaded note on v1", rating=4)
            note_v2 = Note(recipe_id=recipe_id, version_id=v2_id, content="Note on v2", rating=5)
            msg = ChatMessage(recipe_id=recipe_id, version_id=v1_id, role="user", content="Tips?")
            global_msg = ChatMessage(recipe_id=None, version_id=None, role="user", content="Global hi")
            db.add_all([note_v1, note_v2, msg, global_msg])
            db.commit()
            note_v1_id, note_v2_id = note_v1.id, note_v2.id
            msg_id, global_msg_id = msg.id, global_msg.id

            # Global chat row CANNOT carry a version_id (ck_chat_global_no_version)
            bad_global = ChatMessage(recipe_id=None, version_id=v1_id, role="user", content="Invalid")
            db.add(bad_global)
            with pytest.raises(IntegrityError):
                db.commit()
            db.rollback()

            # Deleting parent v1 with loaded notes cascades note_v1 AND sets v2.parent_version_id & msg.version_id to NULL
            v1_loaded = db.get(RecipeVersion, v1_id)
            assert v1_loaded is not None
            assert len(v1_loaded.notes) == 1
            db.delete(v1_loaded)
            db.commit()
            db.expire_all()
            assert db.get(Note, note_v1_id) is None
            v2_after = db.get(RecipeVersion, v2_id)
            assert v2_after is not None and v2_after.parent_version_id is None
            msg_after = db.get(ChatMessage, msg_id)
            assert msg_after is not None and msg_after.version_id is None

            # Deleting the Recipe cascades remaining version, notes, and recipe chat (leaving global chat intact)
            rec_loaded = db.get(Recipe, recipe_id)
            assert rec_loaded is not None
            db.delete(rec_loaded)
            db.commit()
            assert db.get(RecipeVersion, v2_id) is None
            assert db.get(Note, note_v2_id) is None
            assert db.get(ChatMessage, msg_id) is None
            assert db.get(ChatMessage, global_msg_id) is not None

            # Whitespace-only DB setting override must be ignored
            db.add(AppSetting(key="ollama_model", value="   "))
            db.commit()
            model = get_effective_llm_config(db).ollama_model
            assert model.strip() != ""
    finally:
        eng.dispose()


def test_chat_action_tags_strip_and_scope_timer_note_out_of_update_mode():
    from app.services.context_builder import build_chat_draft_action_instructions, strip_chat_action_tags

    raw_reply = (
        "Simmer gently for 12 minutes.\n"
        "[[START_TIMER: 12 | Simmer sauce]]\n"
        "`[[SAVE_NOTE: Used 200ml cream instead of 150ml — much richer]]`\n"
        "[[DRAFT_VERSION: Increase cream to 200ml]]"
    )
    assert strip_chat_action_tags(raw_reply) == "Simmer gently for 12 minutes."
    assert strip_chat_action_tags("Rest dough\n[[START_TIMER: 10 | Rest") == "Rest dough"
    assert strip_chat_action_tags("Good batch\n[[SAVE_NOTE: Less salt next time]") == "Good batch"

    cook_prompt = build_chat_draft_action_instructions(in_update_mode=False)
    assert "[[START_TIMER:" in cook_prompt and "[[SAVE_NOTE:" in cook_prompt and "Open Update Screen & Draft" in cook_prompt

    update_prompt = build_chat_draft_action_instructions(in_update_mode=True)
    assert "[[APPLY_DRAFT:" in update_prompt and "[[START_TIMER:" not in update_prompt and "[[SAVE_NOTE:" not in update_prompt


def test_context_builder_resolves_cookbook_step_target_labels():
    from app.services import context_builder

    ver = RecipeVersion(
        id="ver_1",
        recipe_id="rec_1",
        version_number=1,
        data_json=RecipeData(
            title="Soup",
            steps=[StepItem(id="step_1", text="Simmer")],
            cookbook_steps=[StepItem(id="cstep_2", text="Simmer gently")],
        ).model_dump(),
    )
    ing_names, step_labels = context_builder._build_target_lookup(ver)
    assert context_builder._resolve_target_label("step", "cstep_2", ing_names, step_labels) == "on cookbook step 1"
    assert context_builder._resolve_target_label("step", "step_1", ing_names, step_labels) == "on step 1"


def test_strip_chat_action_tags_linear_perf_nested_brackets_and_non_action_tags():
    import time

    from app.services.context_builder import strip_chat_action_tags

    assert strip_chat_action_tags("[[DRAFT_VERSION: use [2 tbsp]]] keep") == "keep"
    assert strip_chat_action_tags("Keep [[foo]] intact\n[[SAVE_NOTE: less salt]]") == "Keep [[foo]] intact"

    payload = "[[DRAFT_VERSION: " * 1200  # ~20 KB of repeated unclosed openers
    t0 = time.monotonic()
    assert strip_chat_action_tags(payload) == ""
    assert (time.monotonic() - t0) < 3.0
