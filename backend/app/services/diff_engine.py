from __future__ import annotations

import difflib
import re

from app.schemas import (
    FieldChange,
    IngredientDiff,
    IngredientItem,
    IngredientModification,
    PrepTaskDiff,
    PrepTaskItem,
    PrepTaskModification,
    RecipeData,
    RecipeDiff,
    StepDiff,
    StepItem,
    StepModification,
    TagDiff,
    TextDiffToken,
)

_METADATA_FIELDS = ("title", "description", "servings", "prep_time_minutes", "cook_time_minutes")
_INGREDIENT_FIELDS = ("item", "amount", "unit", "notes", "group")


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip().lower())


def compute_word_diff_tokens(before: str, after: str) -> list[TextDiffToken]:
    """Produce word-level diff tokens for readable inline diffs."""
    before_tokens = re.findall(r"\S+\s*", before or "")
    after_tokens = re.findall(r"\S+\s*", after or "")
    matcher = difflib.SequenceMatcher(a=before_tokens, b=after_tokens, autojunk=False)
    result: list[TextDiffToken] = []

    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            text = "".join(before_tokens[i1:i2])
            if text:
                result.append(TextDiffToken(op="equal", text=text))
        elif tag == "delete":
            text = "".join(before_tokens[i1:i2])
            if text:
                result.append(TextDiffToken(op="delete", text=text))
        elif tag == "insert":
            text = "".join(after_tokens[j1:j2])
            if text:
                result.append(TextDiffToken(op="insert", text=text))
        elif tag == "replace":
            del_text = "".join(before_tokens[i1:i2])
            ins_text = "".join(after_tokens[j1:j2])
            if del_text:
                result.append(TextDiffToken(op="delete", text=del_text))
            if ins_text:
                result.append(TextDiffToken(op="insert", text=ins_text))

    return result


def _diff_ingredients(before_list: list[IngredientItem], after_list: list[IngredientItem]) -> IngredientDiff:
    matched_pairs: list[tuple[int, IngredientItem, int, IngredientItem]] = []
    used_before: set[int] = set()
    used_after: set[int] = set()

    # Pass 1: Match by stable ID
    after_by_id = {ing.id: idx for idx, ing in enumerate(after_list) if ing.id}
    for b_idx, b_ing in enumerate(before_list):
        if b_ing.id and b_ing.id in after_by_id:
            a_idx = after_by_id[b_ing.id]
            matched_pairs.append((b_idx, b_ing, a_idx, after_list[a_idx]))
            used_before.add(b_idx)
            used_after.add(a_idx)

    # Pass 2: Fallback match by normalized ingredient item name
    unmatched_after_by_name: dict[str, list[int]] = {}
    for a_idx, a_ing in enumerate(after_list):
        if a_idx not in used_after:
            unmatched_after_by_name.setdefault(_norm(a_ing.item), []).append(a_idx)

    for b_idx, b_ing in enumerate(before_list):
        if b_idx in used_before:
            continue
        key = _norm(b_ing.item)
        candidates = unmatched_after_by_name.get(key)
        if candidates:
            a_idx = candidates.pop(0)
            matched_pairs.append((b_idx, b_ing, a_idx, after_list[a_idx]))
            used_before.add(b_idx)
            used_after.add(a_idx)

    modified: list[IngredientModification] = []
    for _, b_ing, _, a_ing in sorted(matched_pairs, key=lambda t: t[2]):
        changes: dict[str, dict[str, str]] = {}
        for field in _INGREDIENT_FIELDS:
            b_val = getattr(b_ing, field) or ""
            a_val = getattr(a_ing, field) or ""
            if b_val != a_val:
                changes[field] = {"before": b_val, "after": a_val}
        if changes:
            modified.append(
                IngredientModification(
                    id=a_ing.id or b_ing.id,
                    before=b_ing,
                    after=a_ing,
                    changes=changes,
                )
            )

    removed = [ing for idx, ing in enumerate(before_list) if idx not in used_before]
    added = [ing for idx, ing in enumerate(after_list) if idx not in used_after]

    # Check if relative order of matched items changed
    before_order = [pair[2] for pair in sorted(matched_pairs, key=lambda t: t[0])]
    reordered = before_order != sorted(before_order)

    return IngredientDiff(added=added, removed=removed, modified=modified, reordered=reordered)


def _diff_prep_tasks(before_list: list[PrepTaskItem], after_list: list[PrepTaskItem]) -> PrepTaskDiff:
    matched_pairs: list[tuple[int, PrepTaskItem, int, PrepTaskItem]] = []
    used_before: set[int] = set()
    used_after: set[int] = set()

    after_by_id = {p.id: idx for idx, p in enumerate(after_list) if p.id}
    for b_idx, b_item in enumerate(before_list):
        if b_item.id and b_item.id in after_by_id:
            a_idx = after_by_id[b_item.id]
            matched_pairs.append((b_idx, b_item, a_idx, after_list[a_idx]))
            used_before.add(b_idx)
            used_after.add(a_idx)

    # Pass 2: Similarity fallback >= 0.65
    for b_idx, b_item in enumerate(before_list):
        if b_idx in used_before:
            continue
        best_ratio = 0.0
        best_a_idx: int | None = None
        for a_idx, a_item in enumerate(after_list):
            if a_idx in used_after:
                continue
            ratio = difflib.SequenceMatcher(a=_norm(b_item.text), b=_norm(a_item.text)).ratio()
            if ratio >= 0.65 and ratio > best_ratio:
                best_ratio = ratio
                best_a_idx = a_idx
        if best_a_idx is not None:
            matched_pairs.append((b_idx, b_item, best_a_idx, after_list[best_a_idx]))
            used_before.add(b_idx)
            used_after.add(best_a_idx)

    modified: list[PrepTaskModification] = []
    for _, b_item, _, a_item in sorted(matched_pairs, key=lambda t: t[2]):
        if b_item.text != a_item.text or set(b_item.ingredient_ids) != set(a_item.ingredient_ids):
            modified.append(
                PrepTaskModification(
                    id=a_item.id or b_item.id,
                    before=b_item,
                    after=a_item,
                    tokens=compute_word_diff_tokens(b_item.text, a_item.text),
                )
            )

    removed = [p for idx, p in enumerate(before_list) if idx not in used_before]
    added = [p for idx, p in enumerate(after_list) if idx not in used_after]

    before_order = [pair[2] for pair in sorted(matched_pairs, key=lambda t: t[0])]
    reordered = before_order != sorted(before_order)

    return PrepTaskDiff(added=added, removed=removed, modified=modified, reordered=reordered)


def _diff_steps(before_list: list[StepItem], after_list: list[StepItem]) -> StepDiff:
    matched_pairs: list[tuple[int, StepItem, int, StepItem]] = []
    used_before: set[int] = set()
    used_after: set[int] = set()

    # Pass 1: Stable ID match
    after_by_id = {s.id: idx for idx, s in enumerate(after_list) if s.id}
    for b_idx, b_step in enumerate(before_list):
        if b_step.id and b_step.id in after_by_id:
            a_idx = after_by_id[b_step.id]
            matched_pairs.append((b_idx, b_step, a_idx, after_list[a_idx]))
            used_before.add(b_idx)
            used_after.add(a_idx)

    # Pass 2: Text similarity fallback >= 0.60
    for b_idx, b_step in enumerate(before_list):
        if b_idx in used_before:
            continue
        best_ratio = 0.0
        best_a_idx: int | None = None
        for a_idx, a_step in enumerate(after_list):
            if a_idx in used_after:
                continue
            ratio = difflib.SequenceMatcher(a=_norm(b_step.text), b=_norm(a_step.text)).ratio()
            if ratio >= 0.60 and ratio > best_ratio:
                best_ratio = ratio
                best_a_idx = a_idx
        if best_a_idx is not None:
            matched_pairs.append((b_idx, b_step, best_a_idx, after_list[best_a_idx]))
            used_before.add(b_idx)
            used_after.add(best_a_idx)

    modified: list[StepModification] = []
    for b_idx, b_step, a_idx, a_step in sorted(matched_pairs, key=lambda t: t[2]):
        text_changed = b_step.text != a_step.text
        timer_changed = (
            {"before": b_step.timer_minutes, "after": a_step.timer_minutes}
            if b_step.timer_minutes != a_step.timer_minutes
            else None
        )
        if text_changed or timer_changed is not None:
            modified.append(
                StepModification(
                    id=a_step.id or b_step.id,
                    before_index=b_idx,
                    after_index=a_idx,
                    before=b_step,
                    after=a_step,
                    tokens=compute_word_diff_tokens(b_step.text, a_step.text),
                    timer_changed=timer_changed,
                )
            )

    removed = [s for idx, s in enumerate(before_list) if idx not in used_before]
    added = [s for idx, s in enumerate(after_list) if idx not in used_after]

    before_order = [pair[2] for pair in sorted(matched_pairs, key=lambda t: t[0])]
    reordered = before_order != sorted(before_order)

    return StepDiff(added=added, removed=removed, modified=modified, reordered=reordered)


def compute_recipe_diff(before: RecipeData, after: RecipeData) -> RecipeDiff:
    metadata: list[FieldChange] = []
    for field in _METADATA_FIELDS:
        b_val = getattr(before, field)
        a_val = getattr(after, field)
        if b_val != a_val:
            metadata.append(FieldChange(field=field, before=b_val, after=a_val))

    before_tags = set(before.tags)
    after_tags = set(after.tags)
    tags = TagDiff(
        added=sorted(after_tags - before_tags),
        removed=sorted(before_tags - after_tags),
    )

    ingredients = _diff_ingredients(before.ingredients, after.ingredients)
    prep_tasks = _diff_prep_tasks(before.prep_tasks, after.prep_tasks)
    steps = _diff_steps(before.steps, after.steps)

    stats = {
        "metadata_changed": len(metadata),
        "tags_added": len(tags.added),
        "tags_removed": len(tags.removed),
        "ingredients_added": len(ingredients.added),
        "ingredients_removed": len(ingredients.removed),
        "ingredients_modified": len(ingredients.modified),
        "prep_added": len(prep_tasks.added),
        "prep_removed": len(prep_tasks.removed),
        "prep_modified": len(prep_tasks.modified),
        "steps_added": len(steps.added),
        "steps_removed": len(steps.removed),
        "steps_modified": len(steps.modified),
    }

    has_changes = (
        any(v > 0 for v in stats.values())
        or ingredients.reordered
        or prep_tasks.reordered
        or steps.reordered
    )

    return RecipeDiff(
        has_changes=has_changes,
        metadata=metadata,
        tags=tags,
        ingredients=ingredients,
        prep_tasks=prep_tasks,
        steps=steps,
        stats=stats,
    )


def _fmt_ingredient(ing: IngredientItem) -> str:
    parts = [p for p in [ing.amount, ing.unit, ing.item] if p]
    base = " ".join(parts)
    if ing.notes:
        base += f" ({ing.notes})"
    return base


def format_diff_for_llm(
    diff: RecipeDiff,
    from_label: str = "previous",
    to_label: str = "current",
    change_summary: str = "",
) -> str:
    """Render a compact human/LLM-readable summary of a structured RecipeDiff."""
    header = f"Changes {from_label} -> {to_label}"
    if change_summary:
        header += f' ("{change_summary}")'
    if not diff.has_changes:
        return f"{header}: No structural changes."

    lines = [header + ":"]

    for fc in diff.metadata:
        lines.append(f"  - {fc.field}: {fc.before!r} -> {fc.after!r}")

    if diff.tags.added:
        lines.append(f"  - Tags added: {', '.join(diff.tags.added)}")
    if diff.tags.removed:
        lines.append(f"  - Tags removed: {', '.join(diff.tags.removed)}")

    for ing in diff.ingredients.added:
        lines.append(f"  + Ingredient added: {_fmt_ingredient(ing)}")
    for ing in diff.ingredients.removed:
        lines.append(f"  - Ingredient removed: {_fmt_ingredient(ing)}")
    for mod in diff.ingredients.modified:
        change_bits = [f"{k}: {v['before'] or '(none)'} -> {v['after'] or '(none)'}" for k, v in mod.changes.items()]
        lines.append(f"  ~ Ingredient modified ({mod.after.item}): {', '.join(change_bits)}")
    if diff.ingredients.reordered:
        lines.append("  ~ Ingredients reordered")

    for p in diff.prep_tasks.added:
        lines.append(f"  + Prep task added: {p.text}")
    for p in diff.prep_tasks.removed:
        lines.append(f"  - Prep task removed: {p.text}")
    for mod in diff.prep_tasks.modified:
        lines.append(f'  ~ Prep task modified: "{mod.before.text}" -> "{mod.after.text}"')

    for s in diff.steps.added:
        lines.append(f"  + Step added: {s.text}")
    for s in diff.steps.removed:
        lines.append(f"  - Step removed: {s.text}")
    for mod in diff.steps.modified:
        step_num = mod.after_index + 1
        extra = ""
        if mod.timer_changed:
            extra = f" [timer: {mod.timer_changed['before']}m -> {mod.timer_changed['after']}m]"
        lines.append(f'  ~ Step {step_num} modified{extra}: "{mod.before.text}" -> "{mod.after.text}"')
    if diff.steps.reordered:
        lines.append("  ~ Steps reordered")

    return "\n".join(lines)
