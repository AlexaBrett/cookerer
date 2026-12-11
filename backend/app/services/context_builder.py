from __future__ import annotations

import re

from pydantic import ValidationError

from app.models import Note, Recipe, RecipeVersion
from app.schemas import ChatContextSummary, RecipeData, RecipeDiff, get_bowl_letter_map
from app.services.diff_engine import format_diff_for_llm

DEFAULT_MAX_HISTORY_CHARS = 12000

_COMPLETE_CHAT_ACTION_TAG_RE = re.compile(
    r"(?:(?:^|(?<=\s))`\[\[\s*(?:DRAFT_VERSION|APPLY_DRAFT)\s*:[\s\S]*?\]\](?!\])`|\[\[\s*(?:DRAFT_VERSION|APPLY_DRAFT)\s*:[\s\S]*?\]\](?!\]))",
    re.IGNORECASE,
)

_UNCLOSED_TRAILING_ACTION_TAG_RE = re.compile(
    r"(?:(?:^|(?<=\s))`\[\[\s*(?:DRAFT_VERSION|APPLY_DRAFT)\s*:[\s\S]*|\[\[\s*(?:DRAFT_VERSION|APPLY_DRAFT)\s*:[\s\S]*)$",
    re.IGNORECASE,
)


def strip_chat_action_tags(text: str) -> str:
    """Remove internal UI action tags (e.g. [[DRAFT_VERSION: ...]], [[APPLY_DRAFT: ...]]) from chat text."""
    if not text:
        return ""
    cleaned = _COMPLETE_CHAT_ACTION_TAG_RE.sub("", text)
    cleaned = _UNCLOSED_TRAILING_ACTION_TAG_RE.sub("", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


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
        "\n\n## Suggesting Recipe Updates (Action Tag)\n"
        "Cookerer has a dedicated Update Recipe screen where the user can review a live side-by-side diff, "
        "edit the recipe, and commit a new version. The app renders the tag below as a one-click "
        "'Open Update Screen & Draft' button directly under your message.\n"
        "- Whenever the user asks to draft, apply, save, or create a new version — OR whenever you recommend "
        "concrete recipe changes worth saving as a new version (ingredient swaps, quantity tweaks, timing/temp "
        "fixes, flavor balancing) — do NOT paste a full rewritten recipe into chat.\n"
        "- Instead, give a concise bullet list of the exact key changes and append ONE action tag on its own "
        "final line in this exact format:\n"
        "  [[DRAFT_VERSION: <short 1-sentence instruction summarizing the exact changes to apply>]]\n"
        "- Omit the tag for pure Q&A, timing checks, or general cooking tips that do not change the saved recipe.\n"
        "- Never mention or explain the [[DRAFT_VERSION: ...]] syntax to the user — it is hidden and turned into a button."
    )


def format_recipe_markdown(data: RecipeData, version_number: int, label: str = "") -> str:
    heading = f"# {data.title} (v{version_number}"
    if label:
        heading += f" — {label}"
    heading += ")"

    lines = [heading]
    if data.description:
        lines.append(data.description)

    meta: list[str] = []
    if data.servings:
        meta.append(f"Servings: {data.servings}")
    if data.prep_time_minutes is not None:
        meta.append(f"Prep: {data.prep_time_minutes} min")
    if data.cook_time_minutes is not None:
        meta.append(f"Cook: {data.cook_time_minutes} min")
    if data.tags:
        meta.append(f"Tags: {', '.join(data.tags)}")
    if meta:
        lines.append(" | ".join(meta))

    lines.append("\n## Ingredients")
    if not data.ingredients:
        lines.append("- (None listed)")
    else:
        for ing in data.ingredients:
            qty = " ".join(p for p in [ing.amount, ing.unit] if p).strip()
            id_tag = f"[{ing.id}] " if ing.id else ""
            line = f"- {id_tag}"
            if ing.group:
                line += f"({ing.group}) "
            line += f"{qty} {ing.item}".strip()
            if ing.notes:
                line += f" — {ing.notes}"
            lines.append(line)

    if data.prep_tasks:
        lines.append("\n## Mise en Place (Prep Tasks)")
        bowl_letters = get_bowl_letter_map(data.prep_tasks)
        for idx, task in enumerate(data.prep_tasks, start=1):
            id_tag = f"[{task.id}] " if task.id else ""
            meta_parts: list[str] = []
            if task.bowl:
                letter = bowl_letters.get(task.bowl.lower(), "")
                bowl_label = f"Bowl {letter}: {task.bowl}" if letter else f"Bowl: {task.bowl}"
                color_bit = f", color: {task.bowl_color}" if task.bowl_color else ""
                meta_parts.append(f"{bowl_label}{color_bit}")
            if task.estimated_minutes is not None:
                meta_parts.append(f"~{task.estimated_minutes}m")
            if task.jit_placement == "during_step" and task.jit_step_id:
                meta_parts.append(f"during {task.jit_step_id}")
            elif task.jit_placement == "upfront":
                meta_parts.append("upfront")
            if task.ingredient_ids:
                meta_parts.append(f"ingredients: {', '.join(task.ingredient_ids)}")
            meta_tag = f"({'; '.join(meta_parts)}) " if meta_parts else ""
            lines.append(f"{idx}. {id_tag}{meta_tag}{task.text}")

    if data.steps or not data.cookbook_steps:
        lines.append("\n## Steps")
        if not data.steps:
            lines.append("1. (No steps listed)")
        else:
            for idx, step in enumerate(data.steps, start=1):
                id_tag = f"[{step.id}]" if step.id else ""
                timer = (
                    f"({step.timer_minutes} min)"
                    if step.timer_minutes is not None and step.timer_minutes > 0
                    else ""
                )
                prefix_parts = [p for p in (id_tag, timer) if p]
                prefix = f"{' '.join(prefix_parts)} " if prefix_parts else ""
                lines.append(f"{idx}. {prefix}{step.text}")

    if data.cookbook_steps:
        lines.append("\n## Cookbook Method (Prose / Non-Mise-en-Place)")
        for idx, cstep in enumerate(data.cookbook_steps, start=1):
            id_tag = f"[{cstep.id}]" if cstep.id else ""
            timer = (
                f"({cstep.timer_minutes} min)"
                if cstep.timer_minutes is not None and cstep.timer_minutes > 0
                else ""
            )
            prefix_parts = [p for p in (id_tag, timer) if p]
            prefix = f"{' '.join(prefix_parts)} " if prefix_parts else ""
            lines.append(f"{idx}. {prefix}{cstep.text}")

    return "\n".join(lines)


def _build_target_lookup(ver: RecipeVersion) -> tuple[dict[str, str], dict[str, int]]:
    """Parse version data once to resolve ingredient names and 1-based step indices."""
    ing_names: dict[str, str] = {}
    step_nums: dict[str, int] = {}
    try:
        data = RecipeData.model_validate(ver.data_json)
        for ing in data.ingredients:
            if ing.id:
                ing_names[ing.id] = ing.item
        for idx, step in enumerate(data.steps, start=1):
            if step.id:
                step_nums[step.id] = idx
    except ValidationError:
        pass
    return ing_names, step_nums


def _resolve_target_label(
    target_type: str,
    target_id: str | None,
    ing_names: dict[str, str],
    step_nums: dict[str, int],
) -> str:
    if not target_id or target_type == "recipe":
        return ""
    if target_type == "ingredient" and target_id in ing_names:
        return f"on ingredient '{ing_names[target_id]}'"
    if target_type == "step" and target_id in step_nums:
        return f"on step {step_nums[target_id]}"
    return f"on {target_type} {target_id}"


def build_recipe_system_prompt(
    recipe: Recipe,
    versions: list[RecipeVersion],
    notes: list[Note],
    active_version: RecipeVersion,
    *,
    max_history_chars: int = DEFAULT_MAX_HISTORY_CHARS,
) -> tuple[str, ChatContextSummary]:
    """Assemble a bounded, high-signal system prompt with active recipe, diffs, and version-pinned notes."""
    sorted_versions = sorted(versions, key=lambda v: v.version_number)
    version_by_id = {v.id: v for v in sorted_versions}

    notes_by_version: dict[str, list[Note]] = {}
    for note in sorted(notes, key=lambda n: n.created_at):
        notes_by_version.setdefault(note.version_id, []).append(note)

    active_data = RecipeData.model_validate(active_version.data_json)
    recipe_md = format_recipe_markdown(active_data, active_version.version_number, active_version.label)

    # Render each version block: (version_number, is_active, has_diff, notes_in_block, text)
    version_blocks: list[tuple[int, bool, int, int, str]] = []

    for ver in sorted_versions:
        lines: list[str] = []
        ver_header = f"### v{ver.version_number}"
        if ver.label:
            ver_header += f" ({ver.label})"
        if ver.id == active_version.id:
            ver_header += " [ACTIVE]"
        lines.append(ver_header)

        has_diff = 0
        if ver.parent_version_id is None and not ver.diff_from_parent_json:
            source_hint = recipe.source_type
            if recipe.source_url:
                source_hint += f" ({recipe.source_url})"
            lines.append(f"Origin: Initial version from {source_hint}.")
            if ver.change_summary:
                lines.append(f"Summary: {ver.change_summary}")
        elif ver.diff_from_parent_json:
            parent = version_by_id.get(ver.parent_version_id or "")
            from_lbl = f"v{parent.version_number}" if parent else "previous"
            try:
                diff_obj = RecipeDiff.model_validate(ver.diff_from_parent_json)
                has_diff = 1
                lines.append(
                    format_diff_for_llm(
                        diff_obj,
                        from_label=from_lbl,
                        to_label=f"v{ver.version_number}",
                        change_summary=ver.change_summary,
                    )
                )
            except ValidationError:
                if ver.change_summary:
                    lines.append(f"Summary ({from_lbl} -> v{ver.version_number}): {ver.change_summary}")
        elif ver.change_summary:
            lines.append(f"Summary: {ver.change_summary}")

        ver_notes = notes_by_version.get(ver.id, [])
        if ver_notes:
            has_targets = any(n.target_type != "recipe" and n.target_id for n in ver_notes)
            ing_names, step_nums = _build_target_lookup(ver) if has_targets else ({}, {})
            for note in ver_notes:
                meta_bits = [f"v{ver.version_number} note"]
                if note.cooked_at:
                    meta_bits.append(f"cooked {note.cooked_at}")
                if note.rating is not None:
                    meta_bits.append(f"rated {note.rating}/5")
                target_lbl = _resolve_target_label(
                    note.target_type, note.target_id, ing_names, step_nums
                )
                if target_lbl:
                    meta_bits.append(target_lbl)
                lines.append(f'  * [{", ".join(meta_bits)}]: "{note.content}"')

        version_blocks.append(
            (ver.version_number, ver.id == active_version.id, has_diff, len(ver_notes), "\n".join(lines))
        )

    # Reserve active version first, then prioritize its ancestry chain (parent_version_id walk),
    # followed by remaining newest versions within max_history_chars.
    idx_by_ver_id = {ver.id: idx for idx, ver in enumerate(sorted_versions)}
    selected_set: set[int] = set()
    used_chars = 0

    active_idx = idx_by_ver_id.get(active_version.id)
    if active_idx is not None:
        selected_set.add(active_idx)
        used_chars += len(version_blocks[active_idx][4]) + 1

    # Walk active version's parent ancestry chain first (handles viewing older versions & branching)
    ancestor_indices: list[int] = []
    seen_anc: set[str] = {active_version.id}
    cursor_parent_id = active_version.parent_version_id
    while cursor_parent_id and cursor_parent_id not in seen_anc:
        seen_anc.add(cursor_parent_id)
        p_idx = idx_by_ver_id.get(cursor_parent_id)
        if p_idx is None:
            break
        ancestor_indices.append(p_idx)
        cursor_parent_id = sorted_versions[p_idx].parent_version_id

    for idx in ancestor_indices:
        block_len = len(version_blocks[idx][4]) + 1
        if used_chars + block_len > max_history_chars:
            break
        selected_set.add(idx)
        used_chars += block_len

    # Fill any remaining budget with newest non-ancestor versions
    for idx in range(len(version_blocks) - 1, -1, -1):
        if idx in selected_set or idx in ancestor_indices:
            continue
        block_len = len(version_blocks[idx][4]) + 1
        if used_chars + block_len > max_history_chars:
            break
        selected_set.add(idx)
        used_chars += block_len

    selected_indices = sorted(selected_set)
    omitted_versions = [
        f"v{version_blocks[i][0]}" for i in range(len(version_blocks)) if i not in selected_set
    ]

    rendered_blocks = [version_blocks[i][4] for i in selected_indices]
    if omitted_versions:
        rendered_blocks.insert(
            0,
            f"(Omitted {', '.join(omitted_versions)} to fit context budget.)",
        )

    diffs_count = sum(version_blocks[i][2] for i in selected_indices)
    rendered_notes_count = sum(version_blocks[i][3] for i in selected_indices)

    timeline_block = "\n".join(rendered_blocks)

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
{timeline_block}
"""

    summary = ChatContextSummary(
        active_version_number=active_version.version_number,
        versions_count=len(selected_indices),
        diffs_count=diffs_count,
        notes_count=rendered_notes_count,
    )
    return system_prompt, summary
