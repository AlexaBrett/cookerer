from __future__ import annotations

from app.schemas import ActiveTimerContext, ChatRequest, CookModeContext
from app.services.context_builder import format_cook_context_block


def test_cook_mode_context_clamps_long_steps_and_timers():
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
        ],
    )
    assert ctx.current_step_text is not None and len(ctx.current_step_text) <= 500
    assert ctx.active_timers[0].remaining_seconds == 86400
    assert ctx.active_timers[0].total_seconds == 86400


def test_format_cook_context_block_includes_stage_step_and_timers():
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
    assert "Live Kitchen State" in block
    assert "6/8 items checked" in block
    assert "Step 3" in block
    assert "Add Bowl B spices and toast for 1 minute." in block
    assert "Rice simmer (running, 07:05 left of 12:00)" in block
