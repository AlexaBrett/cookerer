from __future__ import annotations

from pydantic import ValidationError

from app.models import Note, Recipe, RecipeVersion
from app.schemas import ChatContextSummary, RecipeData, RecipeDiff
from app.services.diff_engine import format_diff_for_llm

DEFAULT_MAX_HISTORY_CHARS = 12000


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
        for idx, task in enumerate(data.prep_tasks, start=1):
            id_tag = f"[{task.id}] " if task.id else ""
            lines.append(f"{idx}. {id_tag}{task.text}")

    lines.append("\n## Steps")
    if not data.steps:
        lines.append("1. (No steps listed)")
    else:
        for idx, step in enumerate(data.steps, start=1):
            id_tag = f"[{step.id}]" if step.id else ""
            timer = f" ({step.timer_minutes} min)" if step.timer_minutes is not None and step.timer_minutes > 0 else ""
            prefix = f"{id_tag}{timer} " if (id_tag or timer) else ""
            lines.append(f"{idx}. {prefix}{step.text}")

    return "\n".join(lines)


def _resolve_target_label(ver: RecipeVersion, target_type: str, target_id: str | None) -> str:
    if not target_id or target_type == "recipe":
        return ""
    try:
        data = RecipeData.model_validate(ver.data_json)
        if target_type == "ingredient":
            for ing in data.ingredients:
                if ing.id == target_id:
                    return f"on ingredient '{ing.item}'"
        elif target_type == "step":
            for idx, step in enumerate(data.steps, start=1):
                if step.id == target_id:
                    return f"on step {idx}"
    except ValidationError:
        pass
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

    # Render each version block so we can prioritize recent history if over budget
    version_blocks: list[tuple[bool, int, int, str]] = []  # (is_active, has_diff, notes_in_block, text)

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
        for note in ver_notes:
            meta_bits = [f"v{ver.version_number} note"]
            if note.cooked_at:
                meta_bits.append(f"cooked {note.cooked_at}")
            if note.rating is not None:
                meta_bits.append(f"rated {note.rating}/5")
            target_lbl = _resolve_target_label(ver, note.target_type, note.target_id)
            if target_lbl:
                meta_bits.append(target_lbl)
            lines.append(f'  * [{", ".join(meta_bits)}]: "{note.content}"')

        version_blocks.append((ver.id == active_version.id, has_diff, len(ver_notes), "\n".join(lines)))

    # Enforce history character budget, keeping newest & active versions first
    selected_indices: list[int] = []
    used_chars = 0
    for idx in range(len(version_blocks) - 1, -1, -1):
        is_active, _, _, block_text = version_blocks[idx]
        block_len = len(block_text) + 1
        if is_active or used_chars + block_len <= max_history_chars:
            selected_indices.append(idx)
            used_chars += block_len

    selected_indices.sort()
    omitted = len(version_blocks) - len(selected_indices)

    rendered_blocks = [version_blocks[i][3] for i in selected_indices]
    if omitted > 0:
        rendered_blocks.insert(0, f"({omitted} earlier version(s) omitted to fit context budget.)")

    diffs_count = sum(version_blocks[i][1] for i in selected_indices)
    rendered_notes_count = sum(version_blocks[i][2] for i in selected_indices)

    timeline_block = "\n".join(rendered_blocks)

    system_prompt = f"""You are Cookerer, a knowledgeable, practical home-cooking assistant helping the user cook, troubleshoot, and iteratively improve their personal recipes.

Guidelines:
- Give clear, actionable culinary advice grounded in the active recipe version below.
- Actively reference the user's recipe evolution (diffs between versions) and their version-pinned cook notes so you understand what they already tried, liked, or disliked.
- Help with substitutions, scaling, timing, flavor balancing, troubleshooting, and mise-en-place prep strategy.
- Keep responses concise and well-structured for someone who may be reading on a phone in the kitchen.

=== ACTIVE RECIPE VERSION ===
{recipe_md}

=== VERSION HISTORY, DIFFS & COOK NOTES ===
{timeline_block}
"""

    summary = ChatContextSummary(
        active_version_number=active_version.version_number,
        versions_count=len(sorted_versions),
        diffs_count=diffs_count,
        notes_count=rendered_notes_count,
    )
    return system_prompt, summary
