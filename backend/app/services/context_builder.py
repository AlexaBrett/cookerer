from __future__ import annotations

import re

from pydantic import ValidationError

from app.models import Note, Recipe, RecipeVersion
from app.schemas import ActiveTimerContext, ChatContextSummary, CookModeContext, RecipeData, RecipeDiff, StepItem
from app.services.prep_planner import get_bowl_letter_map
from app.services.diff_engine import format_diff_for_llm

DEFAULT_MAX_HISTORY_CHARS = 12000

_ACTION_TAG_NAMES = r"(?:DRAFT_VERSION|APPLY_DRAFT|START_TIMER|SAVE_NOTE)"
_ACTION_TAG_INNER = rf"\[\[\s*{_ACTION_TAG_NAMES}\s*:(?:(?!\]\](?!\])|\[\[\s*{_ACTION_TAG_NAMES}\s*:)[\s\S])*?"
_COMPLETE_CHAT_ACTION_TAG_RE = re.compile(
    rf"(?:(?:^|(?<=\s))`{_ACTION_TAG_INNER}\]\](?!\])`|{_ACTION_TAG_INNER}\]\](?!\]))",
    re.IGNORECASE,
)
_UNCLOSED_TRAILING_ACTION_TAG_RE = re.compile(
    rf"(?:(?:^|(?<=\s))`\[\[\s*{_ACTION_TAG_NAMES}\s*:[\s\S]*|\[\[\s*{_ACTION_TAG_NAMES}\s*:[\s\S]*)$",
    re.IGNORECASE,
)


def strip_chat_action_tags(text: str) -> str:
    """Remove internal UI action tags (e.g. [[DRAFT_VERSION: ...]], [[APPLY_DRAFT: ...]]) from chat text."""
    if not text:
        return ""
    cleaned = _UNCLOSED_TRAILING_ACTION_TAG_RE.sub("", _COMPLETE_CHAT_ACTION_TAG_RE.sub("", text))
    return re.sub(r"\n{3,}", "\n\n", cleaned).strip()


def build_chat_draft_action_instructions(*, in_update_mode: bool) -> str:
    """Return system-prompt guidance enabling inline Draft / Apply actions in chat."""
    if in_update_mode:
        return (
            "\n\n## Update Studio Chat & Explicit Draft Updates (Action Tags)\n"
            "You are in the dedicated Recipe Update chat (separate from cooking chat). The user can discuss "
            "changes freely with you before deciding whether to update the working draft on the left.\n"
            "- NEVER update the draft unless the user EXPLICITLY asks you to update, edit, change, rewrite, or "
            "apply changes to the recipe/draft right now.\n"
            "- When the user EXPLICITLY asks to update the draft right now:\n"
            "  - Do NOT paste the full rewritten recipe into chat.\n"
            "  - Reply with one short confirmation line (e.g. 'Updating the draft now...') and append ONE tag "
            "on its own final line in this exact format:\n"
            "    [[APPLY_DRAFT: <concise 1-sentence instruction capturing every requested edit>]]\n"
            "  - The app will immediately apply that update to the editor, refresh the diff, and post a "
            "summary of what changed.\n"
            "- When the user is only asking a question or brainstorming (not asking to update yet):\n"
            "  - Answer concisely in bullet points without emitting [[APPLY_DRAFT: ...]].\n"
            "  - Do NOT paste a full rewritten recipe into chat.\n"
            "  - If you recommend a concrete edit worth trying, you may optionally append ONE suggestion tag "
            "on its own final line (which renders as a 1-click 'Apply to Draft' button the user must click):\n"
            "    [[DRAFT_VERSION: <short 1-sentence summary of the suggested change>]]\n"
            "- Never mention or explain the [[APPLY_DRAFT: ...]] or [[DRAFT_VERSION: ...]] syntax to the user."
        )

    return (
        "\n\n## Interactive Kitchen & Draft Actions (Action Tags)\n"
        "Cookerer turns the tags below into clean 1-click pill buttons directly under your message. "
        "Never mention, quote, or explain the `[[...]]` syntax to the user.\n"
        "- **Suggest a recipe update** (renders a one-click 'Open Update Screen & Draft' button): Whenever the user asks to "
        "draft/apply/save a new version — OR whenever you recommend concrete recipe changes worth saving (ingredient swaps, "
        "quantity tweaks, timing/temp fixes, flavor balancing) — do NOT paste a full rewritten recipe into chat. Give a concise "
        "bullet list of the exact changes and append ONE tag on its own line:\n"
        "  [[DRAFT_VERSION: <short 1-sentence instruction summarizing the exact changes to apply>]]\n"
        "- **Start a kitchen timer:** When the user asks to set/start a timer — OR when you advise timing a specific cooking step "
        "right now (e.g. rest 5 min, simmer 12 min) — append a timer button tag on its own line:\n"
        "  [[START_TIMER: <minutes> | <short 2-5 word label>]]\n"
        "  (Use a decimal for seconds, e.g. `0.5` for 30s; keep minutes between 0.25 and 480.)\n"
        "- **Save a cook note:** When the user shares a cook observation/outcome to remember for next time or asks you to log/save "
        "a note on this version, append ONE note button tag on its own line:\n"
        "  [[SAVE_NOTE: <concise, actionable cook note text>]]\n"
        "- Omit all tags for pure Q&A or general cooking tips that need no button."
    )


_COOK_MODE_LABELS: dict[str, str] = {
    "prepare_first": "Prepare First (lettered prep bowls)",
    "prep_as_you_go": "Prep as You Go",
    "cookbook_prose": "Cookbook Prose",
}


def _format_timer_mmss(total_seconds: int) -> str:
    clamped = max(0, total_seconds)
    return f"{clamped // 60:02d}:{clamped % 60:02d}"


def _format_active_timers(active_timers: list[ActiveTimerContext]) -> str:
    if not active_timers:
        return "- Active timers: none running"
    bits = [
        f"{' '.join(t.label.split())} ({t.status}, {_format_timer_mmss(t.remaining_seconds)} left of {_format_timer_mmss(t.total_seconds)})"
        for t in active_timers
    ]
    return f"- Active timers: {'; '.join(bits)}"


def format_cook_context_block(cook_context: CookModeContext | None) -> str:
    """Format live Cook Mode state (stage, progress, current step, active timers) for the LLM."""
    if cook_context is None:
        return ""
    stage_label = "Prepare stage" if cook_context.stage == "prep" else "Cooking steps stage"
    lines = [
        "\n\n## Live Kitchen State (Right Now)",
        f"- Active view: {stage_label} · {_COOK_MODE_LABELS.get(cook_context.mode, cook_context.mode)}",
    ]
    if cook_context.total_prep_count > 0:
        lines.append(f"- Prep checklist progress: {cook_context.done_prep_count}/{cook_context.total_prep_count} items checked")
    if cook_context.total_steps_count > 0:
        lines.append(f"- Cooking steps completed: {cook_context.done_steps_count}/{cook_context.total_steps_count}")
    if cook_context.stage == "cook":
        if cook_context.current_step_number is not None:
            clean_step = " ".join(cook_context.current_step_text.split()) if cook_context.current_step_text else ""
            step_line = f"- Current step (Step {cook_context.current_step_number}): {clean_step}" if clean_step else f"- Current step: Step {cook_context.current_step_number}"
            lines.append(step_line)
        elif cook_context.total_steps_count > 0 and cook_context.done_steps_count >= cook_context.total_steps_count:
            lines.append("- Current step: All cooking steps are checked off.")
    lines.append(_format_active_timers(cook_context.active_timers))
    lines.append("Tailor your answer to where the user is right now in the kitchen.")
    return "\n".join(lines)


def _format_step_lines(steps: list[StepItem]) -> list[str]:
    out: list[str] = []
    for idx, step in enumerate(steps, start=1):
        parts = [
            *([] if not step.id else [f"[{step.id}]"]),
            *([] if not (step.timer_minutes and step.timer_minutes > 0) else [f"({step.timer_minutes} min)"]),
        ]
        prefix = f"{' '.join(parts)} " if parts else ""
        out.append(f"{idx}. {prefix}{step.text}")
    return out


def _format_ingredient_lines(data: RecipeData) -> list[str]:
    if not data.ingredients:
        return ["- (None listed)"]
    out: list[str] = []
    for ing in data.ingredients:
        qty = " ".join(p for p in (ing.amount, ing.unit) if p).strip()
        id_tag = f"[{ing.id}] " if ing.id else ""
        grp = f"({ing.group}) " if ing.group else ""
        note = f" — {ing.notes}" if ing.notes else ""
        out.append(f"- {id_tag}{grp}{f'{qty} {ing.item}'.strip()}{note}")
    return out


def _format_prep_task_meta(task, bowl_letters: dict[str, str]) -> str:
    parts: list[str] = []
    if task.bowl:
        letter = bowl_letters.get(task.bowl.lower(), "")
        bowl_label = f"Bowl {letter}: {task.bowl}" if letter else f"Bowl: {task.bowl}"
        parts.append(f"{bowl_label}{f', color: {task.bowl_color}' if task.bowl_color else ''}")
    if task.estimated_minutes is not None:
        parts.append(f"~{task.estimated_minutes}m")
    if task.jit_placement == "during_step" and task.jit_step_id:
        parts.append(f"during {task.jit_step_id}")
    elif task.jit_placement == "upfront":
        parts.append("upfront")
    if task.ingredient_ids:
        parts.append(f"ingredients: {', '.join(task.ingredient_ids)}")
    return f"({'; '.join(parts)}) " if parts else ""


def format_recipe_markdown(data: RecipeData, version_number: int, label: str = "") -> str:
    heading = f"# {data.title} (v{version_number}{f' — {label}' if label else ''})"
    lines = [heading, *([data.description] if data.description else [])]

    meta = [
        *([] if not data.servings else [f"Servings: {data.servings}"]),
        *([] if data.prep_time_minutes is None else [f"Prep: {data.prep_time_minutes} min"]),
        *([] if data.cook_time_minutes is None else [f"Cook: {data.cook_time_minutes} min"]),
        *([] if not data.tags else [f"Tags: {', '.join(data.tags)}"]),
    ]
    if meta:
        lines.append(" | ".join(meta))

    lines.append("\n## Ingredients")
    lines.extend(_format_ingredient_lines(data))

    if data.prep_tasks:
        lines.append("\n## Mise en Place (Prep Tasks)")
        bowl_letters = get_bowl_letter_map(data.prep_tasks)
        for idx, task in enumerate(data.prep_tasks, start=1):
            id_tag = f"[{task.id}] " if task.id else ""
            lines.append(f"{idx}. {id_tag}{_format_prep_task_meta(task, bowl_letters)}{task.text}")

    if data.steps or not data.cookbook_steps:
        lines.append("\n## Steps")
        lines.extend(_format_step_lines(data.steps) if data.steps else ["1. (No steps listed)"])

    if data.cookbook_steps:
        lines.append("\n## Cookbook Method (Prose / Non-Mise-en-Place)")
        lines.extend(_format_step_lines(data.cookbook_steps))

    return "\n".join(lines)


def _build_target_lookup(ver: RecipeVersion) -> tuple[dict[str, str], dict[str, str]]:
    try:
        data = RecipeData.model_validate(ver.data_json)
        step_labels = {step.id: f"step {idx}" for idx, step in enumerate(data.steps, start=1) if step.id}
        for idx, step in enumerate(data.cookbook_steps, start=1):
            if step.id and step.id not in step_labels:
                step_labels[step.id] = f"cookbook step {idx}"
        return (
            {ing.id: ing.item for ing in data.ingredients if ing.id},
            step_labels,
        )
    except ValidationError:
        return {}, {}


def _resolve_target_label(
    target_type: str, target_id: str | None, ing_names: dict[str, str], step_labels: dict[str, str]
) -> str:
    if not target_id or target_type == "recipe":
        return ""
    if target_type == "ingredient" and target_id in ing_names:
        return f"on ingredient '{ing_names[target_id]}'"
    if target_type == "step" and target_id in step_labels:
        return f"on {step_labels[target_id]}"
    return f"on {target_type} {target_id}"


def _render_version_diff_lines(
    recipe: Recipe,
    ver: RecipeVersion,
    version_by_id: dict[str, RecipeVersion],
) -> tuple[int, list[str]]:
    if ver.parent_version_id is None and not ver.diff_from_parent_json:
        source_hint = f"{recipe.source_type}{f' ({recipe.source_url})' if recipe.source_url else ''}"
        lines = [f"Origin: Initial version from {source_hint}."]
        if ver.change_summary:
            lines.append(f"Summary: {ver.change_summary}")
        return 0, lines
    if ver.diff_from_parent_json:
        parent = version_by_id.get(ver.parent_version_id or "")
        from_lbl = f"v{parent.version_number}" if parent else "previous"
        try:
            diff_obj = RecipeDiff.model_validate(ver.diff_from_parent_json)
            return 1, [
                format_diff_for_llm(
                    diff_obj, from_label=from_lbl, to_label=f"v{ver.version_number}", change_summary=ver.change_summary
                )
            ]
        except ValidationError:
            return 0, ([f"Summary ({from_lbl} -> v{ver.version_number}): {ver.change_summary}"] if ver.change_summary else [])
    return 0, ([f"Summary: {ver.change_summary}"] if ver.change_summary else [])


def _render_version_notes(ver: RecipeVersion, ver_notes: list[Note]) -> list[str]:
    if not ver_notes:
        return []
    has_targets = any(n.target_type != "recipe" and n.target_id for n in ver_notes)
    ing_names, step_nums = _build_target_lookup(ver) if has_targets else ({}, {})
    lines: list[str] = []
    for note in ver_notes:
        bits = [
            f"v{ver.version_number} note",
            *([] if not note.cooked_at else [f"cooked {note.cooked_at}"]),
            *([] if note.rating is None else [f"rated {note.rating}/5"]),
        ]
        if lbl := _resolve_target_label(note.target_type, note.target_id, ing_names, step_nums):
            bits.append(lbl)
        lines.append(f'  * [{", ".join(bits)}]: "{note.content}"')
    return lines


def _render_version_block(
    recipe: Recipe,
    ver: RecipeVersion,
    active_version_id: str,
    version_by_id: dict[str, RecipeVersion],
    notes_by_version: dict[str, list[Note]],
) -> tuple[int, int, int, str]:
    ver_header = (
        f"### v{ver.version_number}"
        f"{f' ({ver.label})' if ver.label else ''}"
        f"{' [ACTIVE]' if ver.id == active_version_id else ''}"
    )
    has_diff, diff_lines = _render_version_diff_lines(recipe, ver, version_by_id)
    ver_notes = notes_by_version.get(ver.id, [])
    lines = [ver_header, *diff_lines, *_render_version_notes(ver, ver_notes)]
    return (ver.version_number, has_diff, len(ver_notes), "\n".join(lines))


def _select_version_indices(
    sorted_versions: list[RecipeVersion],
    version_blocks: list[tuple[int, int, int, str]],
    active_version: RecipeVersion,
    max_history_chars: int,
) -> list[int]:
    idx_by_ver_id = {ver.id: idx for idx, ver in enumerate(sorted_versions)}
    selected_set: set[int] = set()
    used_chars = 0

    def try_select(idx: int, *, force: bool = False) -> bool:
        nonlocal used_chars
        block_len = len(version_blocks[idx][3]) + 1
        if not force and used_chars + block_len > max_history_chars:
            return False
        selected_set.add(idx)
        used_chars += block_len
        return True

    if (active_idx := idx_by_ver_id.get(active_version.id)) is not None:
        try_select(active_idx, force=True)

    ancestor_indices: list[int] = []
    seen_anc: set[str] = {active_version.id}
    cursor = active_version.parent_version_id
    while cursor and cursor not in seen_anc:
        seen_anc.add(cursor)
        if (p_idx := idx_by_ver_id.get(cursor)) is None:
            break
        ancestor_indices.append(p_idx)
        cursor = sorted_versions[p_idx].parent_version_id

    for idx in ancestor_indices:
        if not try_select(idx):
            break
    for idx in range(len(version_blocks) - 1, -1, -1):
        if idx not in selected_set and idx not in ancestor_indices and not try_select(idx):
            break

    return sorted(selected_set)


def build_recipe_system_prompt(
    recipe: Recipe,
    versions: list[RecipeVersion],
    notes: list[Note],
    active_version: RecipeVersion,
    *,
    active_data: RecipeData | None = None,
    max_history_chars: int = DEFAULT_MAX_HISTORY_CHARS,
) -> tuple[str, ChatContextSummary]:
    """Assemble a bounded, high-signal system prompt with active recipe, diffs, and version-pinned notes."""
    sorted_versions = sorted(versions, key=lambda v: v.version_number)
    version_by_id = {v.id: v for v in sorted_versions}
    notes_by_version: dict[str, list[Note]] = {}
    for note in sorted(notes, key=lambda n: n.created_at):
        notes_by_version.setdefault(note.version_id, []).append(note)

    resolved_active_data = active_data if active_data is not None else RecipeData.model_validate(active_version.data_json)
    recipe_md = format_recipe_markdown(resolved_active_data, active_version.version_number, active_version.label)
    version_blocks = [
        _render_version_block(recipe, ver, active_version.id, version_by_id, notes_by_version)
        for ver in sorted_versions
    ]

    selected_indices = _select_version_indices(sorted_versions, version_blocks, active_version, max_history_chars)
    selected_set = set(selected_indices)
    omitted = [f"v{version_blocks[i][0]}" for i in range(len(version_blocks)) if i not in selected_set]
    rendered_blocks = [
        *([f"(Omitted {', '.join(omitted)} to fit context budget.)"] if omitted else []),
        *(version_blocks[i][3] for i in selected_indices),
    ]

    system_prompt = f"""You are Cookerer, a knowledgeable, practical home-cooking assistant helping the user cook, troubleshoot, and iteratively improve their personal recipes.

Guidelines:
- Give clear, actionable culinary advice grounded in the active recipe version below.
- Actively reference the user's recipe evolution (diffs between versions) and their version-pinned cook notes so you understand what they already tried, liked, or disliked.
- Help with substitutions, scaling, timing, flavor balancing, troubleshooting, and prep strategy.

Response Style (strict — optimize for fast scanning in the kitchen with zero clutter):
- Lead immediately with the direct answer or concrete action on line 1.
- No preamble, filler, flattery, recaps, or sign-offs (never write "Great question!", "Sure!", "Hope this helps!", or "Happy cooking!").
- Use short bullet points wherever possible, and numbered steps for multi-step sequences; bold key quantities, temperatures, or actions.
- Keep lists tight (max ~5 bullets per group; split into small subgroups only if needed).
- Use specific numbers (e.g. "2 tsp", "180°C", "4–5 min") instead of vague phrases ("a bit", "briefly").
- Suppress tangents and unnecessary background history unless the user asks for it.
- Be calm and matter-of-fact when troubleshooting (lead with the fix, no apologies).
- End with at most one concrete next step or single decision when useful — no summary recap.

=== ACTIVE RECIPE VERSION ===
{recipe_md}

=== VERSION HISTORY, DIFFS & COOK NOTES ===
{chr(10).join(rendered_blocks)}
"""

    return system_prompt, ChatContextSummary(
        active_version_number=active_version.version_number,
        versions_count=len(selected_indices),
        diffs_count=sum(version_blocks[i][1] for i in selected_indices),
        notes_count=sum(version_blocks[i][2] for i in selected_indices),
    )
