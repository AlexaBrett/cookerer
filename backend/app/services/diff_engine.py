from __future__ import annotations

import difflib
import re
from collections.abc import Callable
from typing import TypeVar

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

_T = TypeVar("_T")


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip().lower())


def compute_word_diff_tokens(before: str, after: str) -> list[TextDiffToken]:
    """Produce word-level diff tokens (keeping whitespace separate so appended words stay clean)."""
    before_tokens = re.findall(r"\S+|\s+", before or "")
    after_tokens = re.findall(r"\S+|\s+", after or "")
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


def _match_by_id_pass(
    before_list: list[_T],
    after_list: list[_T],
    get_id: Callable[[_T], str],
) -> tuple[list[tuple[int, _T, int, _T]], set[int], set[int]]:
    """Match items 1-to-1 by stable ID using queues so duplicate IDs never collide."""
    after_queues: dict[str, list[int]] = {}
    for a_idx, item in enumerate(after_list):
        item_id = get_id(item).strip()
        if item_id:
            after_queues.setdefault(item_id, []).append(a_idx)

    matched: list[tuple[int, _T, int, _T]] = []
    used_before: set[int] = set()
    used_after: set[int] = set()

    for b_idx, b_item in enumerate(before_list):
        item_id = get_id(b_item).strip()
        if not item_id:
            continue
        queue = after_queues.get(item_id)
        if queue:
            a_idx = queue.pop(0)
            matched.append((b_idx, b_item, a_idx, after_list[a_idx]))
            used_before.add(b_idx)
            used_after.add(a_idx)

    return matched, used_before, used_after


def _match_by_key_tier(
    before_list: list[_T],
    after_list: list[_T],
    used_before: set[int],
    used_after: set[int],
    matched: list[tuple[int, _T, int, _T]],
    key_fn: Callable[[_T], tuple],
) -> None:
    after_by_key: dict[tuple, list[int]] = {}
    for a_idx, a_item in enumerate(after_list):
        if a_idx not in used_after:
            after_by_key.setdefault(key_fn(a_item), []).append(a_idx)

    for b_idx, b_item in enumerate(before_list):
        if b_idx in used_before:
            continue
        candidates = after_by_key.get(key_fn(b_item))
        if candidates:
            a_idx = candidates.pop(0)
            matched.append((b_idx, b_item, a_idx, after_list[a_idx]))
            used_before.add(b_idx)
            used_after.add(a_idx)


def _match_by_text_similarity(
    before_list: list[_T],
    after_list: list[_T],
    used_before: set[int],
    used_after: set[int],
    matched: list[tuple[int, _T, int, _T]],
    get_text: Callable[[_T], str],
    threshold: float,
) -> None:
    """Exact normalized text pass first, then best-first global similarity matching."""
    _match_by_key_tier(
        before_list,
        after_list,
        used_before,
        used_after,
        matched,
        key_fn=lambda item: (_norm(get_text(item)),),
    )

    candidates: list[tuple[float, int, int, int]] = []
    for b_idx, b_item in enumerate(before_list):
        if b_idx in used_before:
            continue
        b_norm = _norm(get_text(b_item))
        for a_idx, a_item in enumerate(after_list):
            if a_idx in used_after:
                continue
            ratio = difflib.SequenceMatcher(a=b_norm, b=_norm(get_text(a_item)), autojunk=False).ratio()
            if ratio >= threshold:
                # Prefer highest similarity, then closest index position
                candidates.append((ratio, -abs(b_idx - a_idx), b_idx, a_idx))

    candidates.sort(reverse=True)
    for _, _, b_idx, a_idx in candidates:
        if b_idx in used_before or a_idx in used_after:
            continue
        matched.append((b_idx, before_list[b_idx], a_idx, after_list[a_idx]))
        used_before.add(b_idx)
        used_after.add(a_idx)


def _diff_ingredients(
    before_list: list[IngredientItem], after_list: list[IngredientItem]
) -> IngredientDiff:
    matched_pairs, used_before, used_after = _match_by_id_pass(
        before_list, after_list, lambda ing: ing.id
    )

    # Pass 2 (tiered fallback): full exact -> (item, group) -> item
    _match_by_key_tier(
        before_list,
        after_list,
        used_before,
        used_after,
        matched_pairs,
        key_fn=lambda i: (_norm(i.item), _norm(i.group), _norm(i.amount), _norm(i.unit), _norm(i.notes)),
    )
    _match_by_key_tier(
        before_list,
        after_list,
        used_before,
        used_after,
        matched_pairs,
        key_fn=lambda i: (_norm(i.item), _norm(i.group)),
    )
    _match_by_key_tier(
        before_list,
        after_list,
        used_before,
        used_after,
        matched_pairs,
        key_fn=lambda i: (_norm(i.item),),
    )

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

    before_order = [pair[2] for pair in sorted(matched_pairs, key=lambda t: t[0])]
    reordered = before_order != sorted(before_order)

    return IngredientDiff(added=added, removed=removed, modified=modified, reordered=reordered)


def _fmt_prep_schedule(task: PrepTaskItem, step_num_by_id: dict[str, int]) -> str:
    if task.jit_placement == "during_step" and task.jit_step_id:
        step_num = step_num_by_id.get(task.jit_step_id)
        base = f"During Step {step_num}" if step_num is not None else "During step"
    elif task.jit_placement == "upfront":
        base = "Upfront"
    else:
        base = ""
    if task.estimated_minutes is not None:
        return f"{base} (~{task.estimated_minutes}m)" if base else f"~{task.estimated_minutes}m"
    return base


def _diff_prep_tasks(
    before_list: list[PrepTaskItem],
    after_list: list[PrepTaskItem],
    before_step_nums: dict[str, int] | None = None,
    after_step_nums: dict[str, int] | None = None,
) -> PrepTaskDiff:
    b_step_map = before_step_nums or {}
    a_step_map = after_step_nums or {}
    matched_pairs, used_before, used_after = _match_by_id_pass(
        before_list, after_list, lambda p: p.id
    )
    _match_by_key_tier(
        before_list,
        after_list,
        used_before,
        used_after,
        matched_pairs,
        key_fn=lambda p: (_norm(p.text), _norm(p.bowl)),
    )
    _match_by_text_similarity(
        before_list,
        after_list,
        used_before,
        used_after,
        matched_pairs,
        get_text=lambda p: p.text,
        threshold=0.65,
    )

    modified: list[PrepTaskModification] = []
    for _, b_item, _, a_item in sorted(matched_pairs, key=lambda t: t[2]):
        before_refs = set(b_item.ingredient_ids)
        after_refs = set(a_item.ingredient_ids)
        refs_changed = (
            {"added": sorted(after_refs - before_refs), "removed": sorted(before_refs - after_refs)}
            if before_refs != after_refs
            else None
        )
        bowl_changed = (
            {"before": b_item.bowl, "after": a_item.bowl}
            if b_item.bowl != a_item.bowl
            else None
        )
        bowl_color_changed = (
            {"before": b_item.bowl_color, "after": a_item.bowl_color}
            if b_item.bowl_color != a_item.bowl_color
            else None
        )
        before_sched = _fmt_prep_schedule(b_item, b_step_map)
        after_sched = _fmt_prep_schedule(a_item, a_step_map)
        schedule_changed = (
            {"before": before_sched, "after": after_sched}
            if (
                b_item.jit_placement != a_item.jit_placement
                or b_item.jit_step_id != a_item.jit_step_id
                or b_item.estimated_minutes != a_item.estimated_minutes
            )
            and before_sched != after_sched
            else None
        )
        if (
            b_item.text != a_item.text
            or refs_changed is not None
            or bowl_changed is not None
            or bowl_color_changed is not None
            or schedule_changed is not None
        ):
            modified.append(
                PrepTaskModification(
                    id=a_item.id or b_item.id,
                    before=b_item,
                    after=a_item,
                    tokens=compute_word_diff_tokens(b_item.text, a_item.text),
                    ingredient_ids_changed=refs_changed,
                    bowl_changed=bowl_changed,
                    bowl_color_changed=bowl_color_changed,
                    schedule_changed=schedule_changed,
                )
            )

    removed = [p for idx, p in enumerate(before_list) if idx not in used_before]
    added = [p for idx, p in enumerate(after_list) if idx not in used_after]

    before_order = [pair[2] for pair in sorted(matched_pairs, key=lambda t: t[0])]
    reordered = before_order != sorted(before_order)

    return PrepTaskDiff(added=added, removed=removed, modified=modified, reordered=reordered)


def _diff_steps(before_list: list[StepItem], after_list: list[StepItem]) -> StepDiff:
    matched_pairs, used_before, used_after = _match_by_id_pass(
        before_list, after_list, lambda s: s.id
    )
    _match_by_text_similarity(
        before_list,
        after_list,
        used_before,
        used_after,
        matched_pairs,
        get_text=lambda s: s.text,
        threshold=0.60,
    )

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

    before_step_nums = {s.id: idx for idx, s in enumerate(before.steps, start=1) if s.id}
    after_step_nums = {s.id: idx for idx, s in enumerate(after.steps, start=1) if s.id}
    ingredients = _diff_ingredients(before.ingredients, after.ingredients)
    prep_tasks = _diff_prep_tasks(
        before.prep_tasks,
        after.prep_tasks,
        before_step_nums=before_step_nums,
        after_step_nums=after_step_nums,
    )
    steps = _diff_steps(before.steps, after.steps)
    cookbook_steps = _diff_steps(before.cookbook_steps, after.cookbook_steps)

    stats = {
        "metadata_changed": len(metadata),
        "tags_added": len(tags.added),
        "tags_removed": len(tags.removed),
        "ingredients_added": len(ingredients.added),
        "ingredients_removed": len(ingredients.removed),
        "ingredients_modified": len(ingredients.modified),
        "ingredients_reordered": 1 if ingredients.reordered else 0,
        "prep_added": len(prep_tasks.added),
        "prep_removed": len(prep_tasks.removed),
        "prep_modified": len(prep_tasks.modified),
        "prep_reordered": 1 if prep_tasks.reordered else 0,
        "steps_added": len(steps.added),
        "steps_removed": len(steps.removed),
        "steps_modified": len(steps.modified),
        "steps_reordered": 1 if steps.reordered else 0,
        "cookbook_steps_added": len(cookbook_steps.added),
        "cookbook_steps_removed": len(cookbook_steps.removed),
        "cookbook_steps_modified": len(cookbook_steps.modified),
        "cookbook_steps_reordered": 1 if cookbook_steps.reordered else 0,
    }

    has_changes = any(v > 0 for v in stats.values())

    return RecipeDiff(
        has_changes=has_changes,
        metadata=metadata,
        tags=tags,
        ingredients=ingredients,
        prep_tasks=prep_tasks,
        steps=steps,
        cookbook_steps=cookbook_steps,
        stats=stats,
    )


def _fmt_ingredient(ing: IngredientItem) -> str:
    parts = [p for p in [ing.amount, ing.unit, ing.item] if p]
    base = " ".join(parts)
    if ing.group:
        base = f"[{ing.group}] {base}"
    if ing.notes:
        base += f" ({ing.notes})"
    return base


def _fmt_timer(minutes: int | None) -> str:
    return f"{minutes}m" if minutes is not None else "none"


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
        change_bits = [
            f"{k}: {v['before'] or '(none)'} -> {v['after'] or '(none)'}"
            for k, v in mod.changes.items()
        ]
        lines.append(f"  ~ Ingredient modified ({mod.after.item}): {', '.join(change_bits)}")
    if diff.ingredients.reordered:
        lines.append("  ~ Ingredients reordered")

    for p in diff.prep_tasks.added:
        bowl_prefix = f"[{p.bowl}] " if p.bowl else ""
        lines.append(f"  + Prep task added: {bowl_prefix}{p.text}")
    for p in diff.prep_tasks.removed:
        bowl_prefix = f"[{p.bowl}] " if p.bowl else ""
        lines.append(f"  - Prep task removed: {bowl_prefix}{p.text}")
    for mod in diff.prep_tasks.modified:
        extras: list[str] = []
        if mod.bowl_changed:
            extras.append(
                f"bowl: {mod.bowl_changed.get('before') or '(none)'} -> {mod.bowl_changed.get('after') or '(none)'}"
            )
        if mod.bowl_color_changed:
            extras.append(
                f"color: {mod.bowl_color_changed.get('before') or '(auto)'} -> {mod.bowl_color_changed.get('after') or '(auto)'}"
            )
        if mod.schedule_changed:
            extras.append(
                f"timing: {mod.schedule_changed.get('before') or '(unscheduled)'} -> {mod.schedule_changed.get('after') or '(unscheduled)'}"
            )
        if mod.ingredient_ids_changed:
            extras.append(
                f"links: +{mod.ingredient_ids_changed.get('added', [])}"
                f" -{mod.ingredient_ids_changed.get('removed', [])}"
            )
        extra_suffix = f" [{'; '.join(extras)}]" if extras else ""
        if mod.before.text != mod.after.text:
            lines.append(
                f'  ~ Prep task modified{extra_suffix}: "{mod.before.text}" -> "{mod.after.text}"'
            )
        elif extra_suffix:
            lines.append(f'  ~ Prep task updated ("{mod.after.text}"){extra_suffix}')
    if diff.prep_tasks.reordered:
        lines.append("  ~ Prep tasks reordered")

    for s in diff.steps.added:
        lines.append(f"  + Step added: {s.text}")
    for s in diff.steps.removed:
        lines.append(f"  - Step removed: {s.text}")
    for mod in diff.steps.modified:
        step_num = mod.after_index + 1
        extra = ""
        if mod.timer_changed:
            extra = (
                f" [timer: {_fmt_timer(mod.timer_changed['before'])}"
                f" -> {_fmt_timer(mod.timer_changed['after'])}]"
            )
        if mod.before.text != mod.after.text:
            lines.append(
                f'  ~ Step {step_num} modified{extra}: "{mod.before.text}" -> "{mod.after.text}"'
            )
        elif extra:
            lines.append(f'  ~ Step {step_num} timer modified{extra}: "{mod.after.text}"')
    if diff.steps.reordered:
        lines.append("  ~ Steps reordered")

    for s in diff.cookbook_steps.added:
        lines.append(f"  + Cookbook step added: {s.text}")
    for s in diff.cookbook_steps.removed:
        lines.append(f"  - Cookbook step removed: {s.text}")
    for mod in diff.cookbook_steps.modified:
        step_num = mod.after_index + 1
        extra = ""
        if mod.timer_changed:
            extra = (
                f" [timer: {_fmt_timer(mod.timer_changed['before'])}"
                f" -> {_fmt_timer(mod.timer_changed['after'])}]"
            )
        if mod.before.text != mod.after.text:
            lines.append(
                f'  ~ Cookbook step {step_num} modified{extra}: "{mod.before.text}" -> "{mod.after.text}"'
            )
        elif extra:
            lines.append(f'  ~ Cookbook step {step_num} timer modified{extra}: "{mod.after.text}"')
    if diff.cookbook_steps.reordered:
        lines.append("  ~ Cookbook steps reordered")

    return "\n".join(lines)
