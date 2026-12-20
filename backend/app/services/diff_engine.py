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
    b_toks = re.findall(r"\S+|\s+", before or "")
    a_toks = re.findall(r"\S+|\s+", after or "")
    result: list[TextDiffToken] = []
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(a=b_toks, b=a_toks, autojunk=False).get_opcodes():
        if tag in ("equal", "delete") and (txt := "".join(b_toks[i1:i2])):
            result.append(TextDiffToken(op=tag, text=txt))
        elif tag == "insert" and (txt := "".join(a_toks[j1:j2])):
            result.append(TextDiffToken(op="insert", text=txt))
        elif tag == "replace":
            if del_txt := "".join(b_toks[i1:i2]):
                result.append(TextDiffToken(op="delete", text=del_txt))
            if ins_txt := "".join(a_toks[j1:j2]):
                result.append(TextDiffToken(op="insert", text=ins_txt))
    return result


def _match_by_id_pass(
    before_list: list[_T], after_list: list[_T], get_id: Callable[[_T], str]
) -> tuple[list[tuple[int, _T, int, _T]], set[int], set[int]]:
    """Match items 1-to-1 by stable ID using queues so duplicate IDs never collide."""
    after_queues: dict[str, list[int]] = {}
    for a_idx, item in enumerate(after_list):
        if item_id := get_id(item).strip():
            after_queues.setdefault(item_id, []).append(a_idx)

    matched: list[tuple[int, _T, int, _T]] = []
    used_before: set[int] = set()
    used_after: set[int] = set()
    for b_idx, b_item in enumerate(before_list):
        if (item_id := get_id(b_item).strip()) and (queue := after_queues.get(item_id)):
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
        if b_idx not in used_before and (candidates := after_by_key.get(key_fn(b_item))):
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
        before_list, after_list, used_before, used_after, matched, key_fn=lambda item: (_norm(get_text(item)),)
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
                candidates.append((ratio, -abs(b_idx - a_idx), b_idx, a_idx))
    for _, _, b_idx, a_idx in sorted(candidates, reverse=True):
        if b_idx not in used_before and a_idx not in used_after:
            matched.append((b_idx, before_list[b_idx], a_idx, after_list[a_idx]))
            used_before.add(b_idx)
            used_after.add(a_idx)


def _finalize_list_diff(
    before_list: list[_T],
    after_list: list[_T],
    matched_pairs: list[tuple[int, _T, int, _T]],
    used_before: set[int],
    used_after: set[int],
) -> tuple[list[_T], list[_T], bool]:
    added = [item for idx, item in enumerate(after_list) if idx not in used_after]
    removed = [item for idx, item in enumerate(before_list) if idx not in used_before]
    before_order = [pair[2] for pair in sorted(matched_pairs, key=lambda t: t[0])]
    return added, removed, before_order != sorted(before_order)


def _diff_ingredients(before_list: list[IngredientItem], after_list: list[IngredientItem]) -> IngredientDiff:
    matched, used_b, used_a = _match_by_id_pass(before_list, after_list, lambda ing: ing.id)
    for key_fn in (
        lambda i: (_norm(i.item), _norm(i.group), _norm(i.amount), _norm(i.unit), _norm(i.notes)),
        lambda i: (_norm(i.item), _norm(i.group)),
        lambda i: (_norm(i.item),),
    ):
        _match_by_key_tier(before_list, after_list, used_b, used_a, matched, key_fn=key_fn)

    modified: list[IngredientModification] = []
    for _, b_ing, _, a_ing in sorted(matched, key=lambda t: t[2]):
        changes = {
            f: {"before": bv, "after": av}
            for f in _INGREDIENT_FIELDS
            if (bv := getattr(b_ing, f) or "") != (av := getattr(a_ing, f) or "")
        }
        if changes:
            modified.append(
                IngredientModification(id=a_ing.id or b_ing.id, before=b_ing, after=a_ing, changes=changes)
            )

    added, removed, reordered = _finalize_list_diff(before_list, after_list, matched, used_b, used_a)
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


def _build_prep_task_modification(
    b_item: PrepTaskItem,
    a_item: PrepTaskItem,
    b_map: dict[str, int],
    a_map: dict[str, int],
) -> PrepTaskModification | None:
    b_refs, a_refs = set(b_item.ingredient_ids), set(a_item.ingredient_ids)
    refs_ch = {"added": sorted(a_refs - b_refs), "removed": sorted(b_refs - a_refs)} if b_refs != a_refs else None
    bowl_ch = {"before": b_item.bowl, "after": a_item.bowl} if b_item.bowl != a_item.bowl else None
    color_ch = {"before": b_item.bowl_color, "after": a_item.bowl_color} if b_item.bowl_color != a_item.bowl_color else None
    b_sched, a_sched = _fmt_prep_schedule(b_item, b_map), _fmt_prep_schedule(a_item, a_map)
    sched_fields_differ = (
        b_item.jit_placement != a_item.jit_placement
        or b_item.jit_step_id != a_item.jit_step_id
        or b_item.estimated_minutes != a_item.estimated_minutes
    )
    sched_ch = {"before": b_sched, "after": a_sched} if sched_fields_differ and b_sched != a_sched else None
    if not (b_item.text != a_item.text or refs_ch or bowl_ch or color_ch or sched_ch):
        return None
    return PrepTaskModification(
        id=a_item.id or b_item.id,
        before=b_item,
        after=a_item,
        tokens=compute_word_diff_tokens(b_item.text, a_item.text),
        ingredient_ids_changed=refs_ch,
        bowl_changed=bowl_ch,
        bowl_color_changed=color_ch,
        schedule_changed=sched_ch,
    )


def _diff_prep_tasks(
    before_list: list[PrepTaskItem],
    after_list: list[PrepTaskItem],
    before_step_nums: dict[str, int] | None = None,
    after_step_nums: dict[str, int] | None = None,
) -> PrepTaskDiff:
    b_map, a_map = before_step_nums or {}, after_step_nums or {}
    matched, used_b, used_a = _match_by_id_pass(before_list, after_list, lambda p: p.id)
    _match_by_key_tier(before_list, after_list, used_b, used_a, matched, key_fn=lambda p: (_norm(p.text), _norm(p.bowl)))
    _match_by_text_similarity(before_list, after_list, used_b, used_a, matched, get_text=lambda p: p.text, threshold=0.65)

    modified = [
        mod
        for _, b_item, _, a_item in sorted(matched, key=lambda t: t[2])
        if (mod := _build_prep_task_modification(b_item, a_item, b_map, a_map)) is not None
    ]
    added, removed, reordered = _finalize_list_diff(before_list, after_list, matched, used_b, used_a)
    return PrepTaskDiff(added=added, removed=removed, modified=modified, reordered=reordered)


def _diff_steps(before_list: list[StepItem], after_list: list[StepItem]) -> StepDiff:
    matched, used_b, used_a = _match_by_id_pass(before_list, after_list, lambda s: s.id)
    _match_by_text_similarity(before_list, after_list, used_b, used_a, matched, get_text=lambda s: s.text, threshold=0.60)

    modified: list[StepModification] = []
    for b_idx, b_step, a_idx, a_step in sorted(matched, key=lambda t: t[2]):
        timer_ch = (
            {"before": b_step.timer_minutes, "after": a_step.timer_minutes}
            if b_step.timer_minutes != a_step.timer_minutes
            else None
        )
        if b_step.text != a_step.text or timer_ch is not None:
            modified.append(
                StepModification(
                    id=a_step.id or b_step.id,
                    before_index=b_idx,
                    after_index=a_idx,
                    before=b_step,
                    after=a_step,
                    tokens=compute_word_diff_tokens(b_step.text, a_step.text),
                    timer_changed=timer_ch,
                )
            )

    added, removed, reordered = _finalize_list_diff(before_list, after_list, matched, used_b, used_a)
    return StepDiff(added=added, removed=removed, modified=modified, reordered=reordered)


def compute_recipe_diff(before: RecipeData, after: RecipeData) -> RecipeDiff:
    metadata = [
        FieldChange(field=f, before=bv, after=av)
        for f in _METADATA_FIELDS
        if (bv := getattr(before, f)) != (av := getattr(after, f))
    ]
    b_tags, a_tags = set(before.tags), set(after.tags)
    tags = TagDiff(added=sorted(a_tags - b_tags), removed=sorted(b_tags - a_tags))

    b_step_nums = {s.id: i for i, s in enumerate(before.steps, start=1) if s.id}
    a_step_nums = {s.id: i for i, s in enumerate(after.steps, start=1) if s.id}
    ingredients = _diff_ingredients(before.ingredients, after.ingredients)
    prep_tasks = _diff_prep_tasks(before.prep_tasks, after.prep_tasks, b_step_nums, a_step_nums)
    steps = _diff_steps(before.steps, after.steps)
    cookbook_steps = _diff_steps(before.cookbook_steps, after.cookbook_steps)

    stats = {
        "metadata_changed": len(metadata),
        "tags_added": len(tags.added),
        "tags_removed": len(tags.removed),
        **{
            f"{prefix}_{k}": val
            for prefix, section in (
                ("ingredients", ingredients),
                ("prep", prep_tasks),
                ("steps", steps),
                ("cookbook_steps", cookbook_steps),
            )
            for k, val in (
                ("added", len(section.added)),
                ("removed", len(section.removed)),
                ("modified", len(section.modified)),
                ("reordered", 1 if section.reordered else 0),
            )
        },
    }
    return RecipeDiff(
        has_changes=any(v > 0 for v in stats.values()),
        metadata=metadata,
        tags=tags,
        ingredients=ingredients,
        prep_tasks=prep_tasks,
        steps=steps,
        cookbook_steps=cookbook_steps,
        stats=stats,
    )


def _fmt_ingredient(ing: IngredientItem) -> str:
    base = " ".join(p for p in (ing.amount, ing.unit, ing.item) if p)
    if ing.group:
        base = f"[{ing.group}] {base}"
    return f"{base} ({ing.notes})" if ing.notes else base


def _fmt_timer(minutes: int | None) -> str:
    return f"{minutes}m" if minutes is not None else "none"


def _format_step_diff_lines(step_diff: StepDiff, singular: str, plural: str) -> list[str]:
    lines = [f"  + {singular} added: {s.text}" for s in step_diff.added]
    lines += [f"  - {singular} removed: {s.text}" for s in step_diff.removed]
    for mod in step_diff.modified:
        num = mod.after_index + 1
        extra = (
            f" [timer: {_fmt_timer(mod.timer_changed['before'])} -> {_fmt_timer(mod.timer_changed['after'])}]"
            if mod.timer_changed
            else ""
        )
        if mod.before.text != mod.after.text:
            lines.append(f'  ~ {singular} {num} modified{extra}: "{mod.before.text}" -> "{mod.after.text}"')
        elif extra:
            lines.append(f'  ~ {singular} {num} timer modified{extra}: "{mod.after.text}"')
    if step_diff.reordered:
        lines.append(f"  ~ {plural} reordered")
    return lines


def _format_ingredient_diff_lines(ingredients: IngredientDiff) -> list[str]:
    lines = [f"  + Ingredient added: {_fmt_ingredient(ing)}" for ing in ingredients.added]
    lines += [f"  - Ingredient removed: {_fmt_ingredient(ing)}" for ing in ingredients.removed]
    for mod in ingredients.modified:
        bits = [f"{k}: {v['before'] or '(none)'} -> {v['after'] or '(none)'}" for k, v in mod.changes.items()]
        lines.append(f"  ~ Ingredient modified ({mod.after.item}): {', '.join(bits)}")
    if ingredients.reordered:
        lines.append("  ~ Ingredients reordered")
    return lines


def _format_prep_mod_line(mod: PrepTaskModification) -> str | None:
    extras: list[str] = []
    for field_lbl, ch, empty in (
        ("bowl", mod.bowl_changed, "(none)"),
        ("color", mod.bowl_color_changed, "(auto)"),
        ("timing", mod.schedule_changed, "(unscheduled)"),
    ):
        if ch:
            extras.append(f"{field_lbl}: {ch.get('before') or empty} -> {ch.get('after') or empty}")
    if mod.ingredient_ids_changed:
        extras.append(
            f"links: +{mod.ingredient_ids_changed.get('added', [])} -{mod.ingredient_ids_changed.get('removed', [])}"
        )
    suffix = f" [{'; '.join(extras)}]" if extras else ""
    if mod.before.text != mod.after.text:
        return f'  ~ Prep task modified{suffix}: "{mod.before.text}" -> "{mod.after.text}"'
    return f'  ~ Prep task updated ("{mod.after.text}"){suffix}' if suffix else None


def _format_prep_diff_lines(prep_tasks: PrepTaskDiff) -> list[str]:
    lines: list[str] = []
    for sign, label, items in (("+", "added", prep_tasks.added), ("-", "removed", prep_tasks.removed)):
        for p in items:
            lines.append(f"  {sign} Prep task {label}: {f'[{p.bowl}] ' if p.bowl else ''}{p.text}")
    for mod in prep_tasks.modified:
        if line := _format_prep_mod_line(mod):
            lines.append(line)
    if prep_tasks.reordered:
        lines.append("  ~ Prep tasks reordered")
    return lines


def format_diff_for_llm(
    diff: RecipeDiff,
    from_label: str = "previous",
    to_label: str = "current",
    change_summary: str = "",
) -> str:
    """Render a compact human/LLM-readable summary of a structured RecipeDiff."""
    header = f"Changes {from_label} -> {to_label}" + (f' ("{change_summary}")' if change_summary else "")
    if not diff.has_changes:
        return f"{header}: No structural changes."

    lines = [header + ":"]
    lines += [f"  - {fc.field}: {fc.before!r} -> {fc.after!r}" for fc in diff.metadata]
    if diff.tags.added:
        lines.append(f"  - Tags added: {', '.join(diff.tags.added)}")
    if diff.tags.removed:
        lines.append(f"  - Tags removed: {', '.join(diff.tags.removed)}")
    lines += _format_ingredient_diff_lines(diff.ingredients)
    lines += _format_prep_diff_lines(diff.prep_tasks)
    lines += _format_step_diff_lines(diff.steps, "Step", "Steps")
    lines += _format_step_diff_lines(diff.cookbook_steps, "Cookbook step", "Cookbook steps")
    return "\n".join(lines)
