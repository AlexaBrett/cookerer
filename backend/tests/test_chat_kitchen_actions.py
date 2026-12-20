from __future__ import annotations

from app.services.context_builder import build_chat_draft_action_instructions, strip_chat_action_tags


def test_strip_chat_action_tags_handles_timer_and_note_tags():
    raw_reply = (
        "Simmer gently for 12 minutes.\n"
        "[[START_TIMER: 12 | Simmer sauce]]\n"
        "`[[SAVE_NOTE: Used 200ml cream instead of 150ml — much richer]]`\n"
        "[[DRAFT_VERSION: Increase cream to 200ml]]"
    )
    assert strip_chat_action_tags(raw_reply) == "Simmer gently for 12 minutes."


def test_chat_action_instructions_include_timer_and_note_tags():
    prompt = build_chat_draft_action_instructions(in_update_mode=False)
    assert "[[START_TIMER:" in prompt
    assert "[[SAVE_NOTE:" in prompt
    assert "Open Update Screen & Draft" in prompt
