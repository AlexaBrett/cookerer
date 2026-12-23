"""Prep-bowl lettering, step bowl reference sanitization, and Prep-as-You-Go JIT normalization."""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from app.schemas.recipe import PrepBowlColor, PrepTaskItem, RecipeData, StepItem

_STEP_NUM_REF_RE = re.compile(r"^(?:step[\s-]+|#)?(\d{1,6})$", re.IGNORECASE)
_ING_NUM_REF_RE = re.compile(r"^(?:ingredient[\s-]+(?:#\s*)?|#\s*)?(\d{1,6})\.?$", re.IGNORECASE)
_STEP_BOWL_REF_RE = re.compile(r"[\(\[]\s*bowl\s+([A-Za-z]{1,2})\s*[\)\]]", re.IGNORECASE)
_MUST_BE_UPFRONT_RE = re.compile(
    r"\b(?:marina(?:de[ds]?|te[ds]?|ting|tion)|brin(?:e[ds]?|ing)|soak(?:ed|ing|s)?|"
    r"preheat(?:ed|ing|s)?|overnight|thaw(?:ed|ing|s)?|defrost(?:ed|ing|s)?|"
    r"refrigerat(?:e[ds]?|ing|ion)|chill(?:ed|ing|s)?|proof(?:ed|ing|s)?)\b",
    re.IGNORECASE,
)
DEFAULT_PREP_TASK_MINUTES = 3
ADVANCE_PREP_MIN_MINUTES = 30


def is_advance_prep_task(prep: PrepTaskItem) -> bool:
    """Match frontend prepSchedule.ts: advance prep is keyword-flagged or >= 30 minutes."""
    return bool(
        _MUST_BE_UPFRONT_RE.search(f"{prep.bowl} {prep.text}")
        or (prep.estimated_minutes is not None and prep.estimated_minutes >= ADVANCE_PREP_MIN_MINUTES)
    )


def bowl_index_to_letter(index: int) -> str:
    """Convert 0-based bowl index to spreadsheet-style letters: 0->A, 25->Z, 26->AA."""
    if index < 0:
        return ""
    n, chars = index, []
    while True:
        chars.append(chr(ord("A") + (n % 26)))
        n = n // 26 - 1
        if n < 0:
            break
    return "".join(reversed(chars))


def get_bowl_letter_map(prep_tasks: list[PrepTaskItem]) -> dict[str, str]:
    """Return lowercase bowl name -> sequential letter ('A', 'B', ...) in order of appearance."""
    mapping: dict[str, str] = {}
    for task in prep_tasks:
        key = task.bowl.strip().lower()
        if key and key not in mapping:
            mapping[key] = bowl_index_to_letter(len(mapping))
    return mapping


def sanitize_step_bowl_refs(text: str, valid_letters: set[str]) -> str:
    """Normalize valid [Bowl a]/(bowl a) markers to '(Bowl A)' and remove invalid bowl refs."""
    if not text or not _STEP_BOWL_REF_RE.search(text):
        return text
    cleaned = _STEP_BOWL_REF_RE.sub(
        lambda m: f"(Bowl {m.group(1).upper()})" if m.group(1).upper() in valid_letters else "",
        text,
    )
    return re.sub(r"\s+([,.;:!?])", r"\1", re.sub(r"[ \t]{2,}", " ", cleaned)).strip()


def sanitize_recipe_step_bowls(data: RecipeData) -> RecipeData:
    """Normalize valid (Bowl X) markers and strip stale/invalid bowl refs from Mise en Place steps."""
    if not data.steps:
        return data
    valid_letters = set(get_bowl_letter_map(data.prep_tasks).values())
    return data.model_copy(
        update={
            "steps": [
                s.model_copy(update={"text": sanitize_step_bowl_refs(s.text, valid_letters) or s.text})
                for s in data.steps
            ]
        }
    )


def safe_during_step_budget_minutes(timer_minutes: int | None) -> int:
    """Max safe prep minutes inside a passive timed step (never <5 min, reserves >=2 min and >=25%)."""
    if timer_minutes is None or timer_minutes < 5:
        return 0
    return min(int(timer_minutes * 0.75), timer_minutes - 2)


def _assign_unique_id(item: Any, used: set[str], prefix: str) -> str:
    item.id = item.id.strip()
    if not item.id or item.id in used:
        item.id = f"{prefix}_{uuid.uuid4().hex[:8]}"
    used.add(item.id)
    return item.id


@dataclass(frozen=True)
class _StepIndex:
    by_id: dict[str, StepItem]
    by_num: dict[int, StepItem]
    idx_by_id: dict[str, int]
    first_idx_by_letter: dict[str, int]
    total_steps: int


def _index_steps(steps: list[StepItem], used_step: set[str]) -> _StepIndex:
    step_by_id: dict[str, StepItem] = {}
    step_by_num: dict[int, StepItem] = {}
    step_idx_by_id: dict[str, int] = {}
    first_step_idx_by_letter: dict[str, int] = {}
    for idx0, step in enumerate(steps):
        _assign_unique_id(step, used_step, "step")
        step_by_id[step.id], step_by_num[idx0 + 1], step_idx_by_id[step.id] = step, step, idx0
        for m in _STEP_BOWL_REF_RE.finditer(step.text):
            first_step_idx_by_letter.setdefault(m.group(1).upper(), idx0)
    return _StepIndex(step_by_id, step_by_num, step_idx_by_id, first_step_idx_by_letter, len(steps))


def _resolve_prep_ingredient_ids(raw_refs: list[str], used_ing: set[str], ing_by_num: dict[int, str]) -> list[str]:
    resolved: list[str] = []
    for raw_ref in raw_refs:
        ref = raw_ref.strip()
        if ref in used_ing:
            resolved.append(ref)
        elif (m := _ING_NUM_REF_RE.fullmatch(ref)) and (mapped := ing_by_num.get(int(m.group(1)))):
            resolved.append(mapped)
    return list(dict.fromkeys(resolved))


def _resolve_target_step(jit_step_id: str, steps: _StepIndex) -> StepItem | None:
    if target := steps.by_id.get(jit_step_id):
        return target
    if m := _STEP_NUM_REF_RE.fullmatch(jit_step_id):
        return steps.by_num.get(int(m.group(1)))
    return None


def _normalize_prep_jit(
    prep: PrepTaskItem,
    *,
    steps: _StepIndex,
    upfront_bowls: set[str],
    bowl_letters: dict[str, str],
    used_minutes_by_step: dict[str, int],
) -> None:
    if prep.jit_placement != "during_step":
        prep.jit_step_id = ""
        return

    bowl_key = prep.bowl.strip().lower()
    must_be_upfront = bool((bowl_key and bowl_key in upfront_bowls) or is_advance_prep_task(prep))
    target_step = None if must_be_upfront else _resolve_target_step(prep.jit_step_id, steps)
    if target_step is None:
        prep.jit_placement, prep.jit_step_id = "upfront", ""
        return

    target_idx = steps.idx_by_id[target_step.id]
    first_used_idx = steps.first_idx_by_letter.get(bowl_letters.get(bowl_key, "")) if bowl_key else None
    order_ok = (target_idx < first_used_idx) if first_used_idx is not None else (target_idx < steps.total_steps - 1)
    budget = safe_during_step_budget_minutes(target_step.timer_minutes)
    task_mins = prep.estimated_minutes if prep.estimated_minutes is not None else DEFAULT_PREP_TASK_MINUTES
    used_mins = used_minutes_by_step.get(target_step.id, 0)
    if order_ok and budget > 0 and used_mins + task_mins <= budget:
        prep.jit_step_id = target_step.id
        used_minutes_by_step[target_step.id] = used_mins + task_mins
    else:
        prep.jit_placement, prep.jit_step_id = "upfront", ""


def ensure_item_ids(data: RecipeData) -> RecipeData:
    """Ensure every ingredient, prep task, and step has a unique stable ID and clean references."""
    cloned = data.model_copy(deep=True)

    used_ing: set[str] = set()
    ing_by_num = {idx0 + 1: _assign_unique_id(ing, used_ing, "ing") for idx0, ing in enumerate(cloned.ingredients)}

    used_step: set[str] = set()
    step_index = _index_steps(cloned.steps, used_step)

    bowl_letters = get_bowl_letter_map(cloned.prep_tasks)
    upfront_bowls = {k for p in cloned.prep_tasks if (k := p.bowl.strip().lower()) and is_advance_prep_task(p)}

    used_prep: set[str] = set()
    bowl_colors: dict[str, PrepBowlColor] = {}
    used_minutes_by_step: dict[str, int] = {}
    for prep in cloned.prep_tasks:
        _assign_unique_id(prep, used_prep, "prep")
        prep.ingredient_ids = _resolve_prep_ingredient_ids(prep.ingredient_ids, used_ing, ing_by_num)
        bowl_key = prep.bowl.strip().lower()
        if not bowl_key:
            prep.bowl_color = ""
        elif prep.bowl_color:
            bowl_colors.setdefault(bowl_key, prep.bowl_color)
        _normalize_prep_jit(
            prep,
            steps=step_index,
            upfront_bowls=upfront_bowls,
            bowl_letters=bowl_letters,
            used_minutes_by_step=used_minutes_by_step,
        )

    for prep in cloned.prep_tasks:
        if (bowl_key := prep.bowl.strip().lower()) and (shared := bowl_colors.get(bowl_key)):
            prep.bowl_color = shared

    used_cstep: set[str] = set(used_step)
    for cstep in cloned.cookbook_steps:
        _assign_unique_id(cstep, used_cstep, "cstep")
        cstep.text = sanitize_step_bowl_refs(cstep.text, set()) or cstep.text
    return cloned
