from __future__ import annotations

from app.models import Note, Recipe, RecipeVersion
from app.schemas import ChatContextSummary, RecipeData, RecipeDiff
from app.services.diff_engine import format_diff_for_llm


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
            line = f"- [{ing.id}] "
            if ing.group:
                line += f"({ing.group}) "
            line += f"{qty} {ing.item}".strip()
            if ing.notes:
                line += f" — {ing.notes}"
            lines.append(line)

    if data.prep_tasks:
        lines.append("\n## Mise en Place (Prep Tasks)")
        for idx, task in enumerate(data.prep_tasks, start=1):
            lines.append(f"{idx}. [{task.id}] {task.text}")

    lines.append("\n## Steps")
    if not data.steps:
        lines.append("1. (No steps listed)")
    else:
        for idx, step in enumerate(data.steps, start=1):
            timer = f" ({step.timer_minutes} min)" if step.timer_minutes else ""
            lines.append(f"{idx}. [{step.id}]{timer} {step.text}")

    return "\n".join(lines)


def build_recipe_system_prompt(
    recipe: Recipe,
    versions: list[RecipeVersion],
    notes: list[Note],
    active_version: RecipeVersion,
) -> tuple[str, ChatContextSummary]:
    """Assemble a concise, high-signal system prompt with the active recipe, diffs, and version-pinned notes."""
    sorted_versions = sorted(versions, key=lambda v: v.version_number)
    version_by_id = {v.id: v for v in sorted_versions}

    notes_by_version: dict[str, list[Note]] = {}
    for note in sorted(notes, key=lambda n: n.created_at):
        notes_by_version.setdefault(note.version_id, []).append(note)

    active_data = RecipeData.model_validate(active_version.data_json)
    recipe_md = format_recipe_markdown(active_data, active_version.version_number, active_version.label)

    timeline_lines: list[str] = []
    diffs_count = 0

    for ver in sorted_versions:
        ver_header = f"### v{ver.version_number}"
        if ver.label:
            ver_header += f" ({ver.label})"
        if ver.id == active_version.id:
            ver_header += " [ACTIVE]"
        timeline_lines.append(ver_header)

        if ver.version_number == 1:
            source_hint = recipe.source_type
            if recipe.source_url:
                source_hint += f" ({recipe.source_url})"
            timeline_lines.append(f"Origin: Initial version from {source_hint}.")
            if ver.change_summary:
                timeline_lines.append(f"Summary: {ver.change_summary}")
        elif ver.diff_from_parent_json:
            diffs_count += 1
            parent = version_by_id.get(ver.parent_version_id or "")
            from_lbl = f"v{parent.version_number}" if parent else "previous"
            diff_obj = RecipeDiff.model_validate(ver.diff_from_parent_json)
            timeline_lines.append(
                format_diff_for_llm(
                    diff_obj,
                    from_label=from_lbl,
                    to_label=f"v{ver.version_number}",
                    change_summary=ver.change_summary,
                )
            )
        elif ver.change_summary:
            timeline_lines.append(f"Summary: {ver.change_summary}")

        ver_notes = notes_by_version.get(ver.id, [])
        for note in ver_notes:
            meta_bits = [f"v{ver.version_number} note"]
            if note.cooked_at:
                meta_bits.append(f"cooked {note.cooked_at}")
            if note.rating is not None:
                meta_bits.append(f"rated {note.rating}/5")
            if note.target_type != "recipe" and note.target_id:
                meta_bits.append(f"on {note.target_type} {note.target_id}")
            timeline_lines.append(f'  * [{", ".join(meta_bits)}]: "{note.content}"')

    timeline_block = "\n".join(timeline_lines)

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
        notes_count=len(notes),
    )
    return system_prompt, summary
