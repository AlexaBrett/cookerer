from __future__ import annotations

from app.services.context_builder import build_chat_draft_action_instructions, strip_chat_action_tags


def test_strip_chat_action_tags_handles_complete_and_unclosed_timer_and_note_tags():
    raw_reply = (
        "Simmer gently for 12 minutes.\n"
        "[[START_TIMER: 12 | Simmer sauce]]\n"
        "`[[SAVE_NOTE: Used 200ml cream instead of 150ml — much richer]]`\n"
        "[[DRAFT_VERSION: Increase cream to 200ml]]"
    )
    assert strip_chat_action_tags(raw_reply) == "Simmer gently for 12 minutes."
    assert strip_chat_action_tags("Rest dough\n[[START_TIMER: 10 | Rest") == "Rest dough"
    assert strip_chat_action_tags("Good batch\n[[SAVE_NOTE: Less salt next time]") == "Good batch"


def test_chat_action_instructions_scope_timer_and_note_tags_out_of_update_mode():
    cook_prompt = build_chat_draft_action_instructions(in_update_mode=False)
    assert "[[START_TIMER:" in cook_prompt
    assert "[[SAVE_NOTE:" in cook_prompt
    assert "Open Update Screen & Draft" in cook_prompt

    update_prompt = build_chat_draft_action_instructions(in_update_mode=True)
    assert "[[APPLY_DRAFT:" in update_prompt
    assert "[[START_TIMER:" not in update_prompt
    assert "[[SAVE_NOTE:" not in update_prompt
