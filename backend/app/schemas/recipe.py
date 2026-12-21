from __future__ import annotations

import math
import re
import uuid
from typing import Annotated, Any, Literal

from pydantic import BaseModel, BeforeValidator, Field, field_validator, model_validator

from .common import TrimmedStr, coerce_list, scalar_str


class IngredientItem(BaseModel):
    id: TrimmedStr = ""
    item: TrimmedStr = Field(..., min_length=1)
    amount: TrimmedStr = ""
    unit: TrimmedStr = ""
    notes: TrimmedStr = ""
    group: TrimmedStr = ""


PrepBowlColor = Literal["", "terracotta", "amber", "sage", "teal", "sky", "indigo", "plum", "rose"]
PrepJitPlacement = Literal["", "upfront", "during_step"]
ModeSyncStale = Literal["", "mise_en_place", "cookbook"]

_BOWL_COLOR_ALIASES: dict[str, PrepBowlColor] = {
    **{k: "terracotta" for k in ("terracotta", "red", "orange", "coral", "rust")},
    **{k: "amber" for k in ("amber", "yellow", "gold", "ochre")},
    **{k: "sage" for k in ("sage", "green", "olive", "emerald")},
    **{k: "teal" for k in ("teal", "cyan", "turquoise", "mint")},
    **{k: "sky" for k in ("sky", "blue", "azure", "slate")},
    **{k: "indigo" for k in ("indigo", "navy", "cobalt")},
    **{k: "plum" for k in ("plum", "purple", "violet", "lavender")},
    **{k: "rose" for k in ("rose", "pink", "berry", "magenta")},
}
_JIT_PLACEMENT_ALIASES: dict[str, PrepJitPlacement] = {
    "": "",
    **{k: "upfront" for k in ("upfront", "before_cooking", "before_start", "start", "first")},
    **{k: "during_step" for k in ("during_step", "during", "inline", "while_cooking", "in_step")},
}
_STEP_NUM_REF_RE = re.compile(r"^(?:step[\s-]+|#)?(\d+)$", re.IGNORECASE)
_ING_NUM_REF_RE = re.compile(r"^(?:ingredient[\s-]+(?:#\s*)?|#\s*)?(\d+)\.?$", re.IGNORECASE)
_STEP_BOWL_REF_RE = re.compile(r"[\(\[]\s*bowl\s+([A-Za-z]{1,2})\s*[\)\]]", re.IGNORECASE)
_MUST_BE_UPFRONT_RE = re.compile(
    r"\b(?:marina(?:de[ds]?|te[ds]?|ting|tion)|brin(?:e[ds]?|ing)|soak(?:ed|ing|s)?|"
    r"preheat(?:ed|ing|s)?|overnight|thaw(?:ed|ing|s)?|defrost(?:ed|ing|s)?|"
    r"refrigerat(?:e[ds]?|ing|ion)|chill(?:ed|ing|s)?|proof(?:ed|ing|s)?)\b",
    re.IGNORECASE,
)
DEFAULT_PREP_TASK_MINUTES = 3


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


def safe_during_step_budget_minutes(timer_minutes: int | None) -> int:
    """Max safe prep minutes inside a passive timed step (never <5 min, reserves >=2 min and >=25%)."""
    if timer_minutes is None or timer_minutes < 5:
        return 0
    return min(int(timer_minutes * 0.75), timer_minutes - 2)


def _clamp_minutes(val: float, *, allow_zero: bool = False, max_minutes: int | None = 1440) -> int | None:
    if not math.isfinite(val):
        return None
    rounded = int(round(val))
    min_val = 0 if allow_zero else 1
    if rounded < min_val:
        return None
    return min(max_minutes, rounded) if max_minutes is not None else rounded


def _parse_minutes_string(raw: str, *, allow_zero: bool = False, max_minutes: int | None = 1440) -> int | None:
    stripped = raw.strip()
    if not stripped or stripped.startswith("-"):
        return None
    dy = re.search(r"(\d+(?:\.\d+)?)\s*(?:days?|d)\b", stripped, re.IGNORECASE)
    hr = re.search(r"(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b", stripped, re.IGNORECASE)
    mn = re.search(r"(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|m)\b", stripped, re.IGNORECASE)
    sc = re.search(r"(\d+(?:\.\d+)?)\s*(?:seconds?|secs?|s)\b", stripped, re.IGNORECASE)
    if dy or hr or mn or sc:
        total = (
            (float(dy.group(1)) * 1440.0 if dy else 0.0)
            + (float(hr.group(1)) * 60.0 if hr else 0.0)
            + (float(mn.group(1)) if mn else 0.0)
            + (float(sc.group(1)) / 60.0 if sc else 0.0)
        )
        return _clamp_minutes(total, allow_zero=allow_zero, max_minutes=max_minutes)
    if m := re.search(r"\d+(?:\.\d+)?", stripped):
        return _clamp_minutes(float(m.group(0)), allow_zero=allow_zero, max_minutes=max_minutes)
    return None


def _coerce_minutes(v: Any, *, allow_zero: bool = False, max_minutes: int | None = 1440) -> int | None:
    if v is None or isinstance(v, (bool, list, dict)):
        return None
    if isinstance(v, (int, float)):
        return _clamp_minutes(v, allow_zero=allow_zero, max_minutes=max_minutes) if math.isfinite(v) else None
    if isinstance(v, str):
        return _parse_minutes_string(v, allow_zero=allow_zero, max_minutes=max_minutes)
    return None


class PrepTaskItem(BaseModel):
    id: TrimmedStr = ""
    text: TrimmedStr = Field(..., min_length=1, description="Concise prep action/item for this bowl.")
    ingredient_ids: list[str] = Field(
        default_factory=list,
        description="Ingredient IDs (`ing_*`) or 1-based ingredient numbers (`'1'`, `'2'`) used by this prep task.",
    )
    bowl: str = Field(default="", max_length=60, description="Name of ONE physical bowl/container entering the pan together.")
    bowl_color: PrepBowlColor = Field(default="", description="Color token: terracotta, amber, sage, teal, sky, indigo, plum, or rose.")
    estimated_minutes: int | None = Field(default=None, ge=1, le=1440, description="Integer minutes for this single prep task.")
    jit_placement: PrepJitPlacement = Field(default="", description="'upfront' (before heat) or 'during_step' (fits earlier passive timed step).")
    jit_step_id: str = Field(default="", description="Step ID (or 1-based step number during parse) of that earlier passive step.")

    @field_validator("bowl", mode="before")
    @classmethod
    def _clean_bowl(cls, v: Any) -> str:
        return re.sub(r"\s+", " ", scalar_str(v))[:60].strip()

    @field_validator("bowl_color", mode="before")
    @classmethod
    def _coerce_bowl_color(cls, v: Any) -> PrepBowlColor:
        return _BOWL_COLOR_ALIASES.get(scalar_str(v).lower(), "")

    @field_validator("estimated_minutes", mode="before")
    @classmethod
    def _coerce_est(cls, v: Any) -> int | None:
        return _coerce_minutes(v, allow_zero=False, max_minutes=1440)

    @field_validator("jit_placement", mode="before")
    @classmethod
    def _coerce_jit(cls, v: Any) -> PrepJitPlacement:
        return _JIT_PLACEMENT_ALIASES.get(re.sub(r"[\s-]+", "_", scalar_str(v).lower()), "")

    @field_validator("jit_step_id", mode="before")
    @classmethod
    def _clean_jit_step_id(cls, v: Any) -> str:
        return scalar_str(v)

    @field_validator("ingredient_ids", mode="before")
    @classmethod
    def _coerce_ing_ids(cls, v: Any) -> list[str]:
        if isinstance(v, str):
            return [s.strip() for s in v.split(",") if s.strip()]
        if isinstance(v, (list, tuple, set)):
            return [str(s).strip() for s in v if s is not None and str(s).strip()]
        return []

    @model_validator(mode="after")
    def _normalize_optional_fields(self) -> PrepTaskItem:
        if not self.bowl:
            self.bowl_color = ""
        if self.jit_placement != "during_step":
            self.jit_step_id = ""
        elif not self.jit_step_id:
            self.jit_placement = "upfront"
        return self


class StepItem(BaseModel):
    id: TrimmedStr = ""
    text: TrimmedStr = Field(..., min_length=1)
    timer_minutes: int | None = Field(default=None, ge=1)

    @field_validator("timer_minutes", mode="before")
    @classmethod
    def _coerce_timer(cls, v: Any) -> int | None:
        return _coerce_minutes(v, allow_zero=False, max_minutes=1440)


class RecipeData(BaseModel):
    title: TrimmedStr = Field(..., min_length=1)
    description: TrimmedStr = ""
    servings: TrimmedStr = ""
    prep_time_minutes: int | None = Field(default=None, ge=0)
    cook_time_minutes: int | None = Field(default=None, ge=0)
    tags: list[str] = Field(default_factory=list)
    ingredients: Annotated[list[IngredientItem], BeforeValidator(coerce_list)] = Field(default_factory=list)
    prep_tasks: Annotated[list[PrepTaskItem], BeforeValidator(coerce_list)] = Field(default_factory=list)
    steps: Annotated[list[StepItem], BeforeValidator(coerce_list)] = Field(default_factory=list)
    cookbook_steps: Annotated[list[StepItem], BeforeValidator(coerce_list)] = Field(default_factory=list)
    mode_sync_stale: ModeSyncStale = ""

    @field_validator("prep_time_minutes", "cook_time_minutes", mode="before")
    @classmethod
    def _coerce_recipe_times(cls, v: Any) -> int | None:
        return _coerce_minutes(v, allow_zero=True, max_minutes=None)

    @field_validator("mode_sync_stale", mode="before")
    @classmethod
    def _coerce_mode_sync_stale(cls, v: Any) -> ModeSyncStale:
        return v if v in ("mise_en_place", "cookbook") else ""

    @field_validator("tags", mode="before")
    @classmethod
    def _normalize_tags(cls, v: Any) -> list[str]:
        if not v:
            return []
        if isinstance(v, str):
            raw_items: list[Any] = v.split(",")
        elif isinstance(v, (list, tuple, set)):
            raw_items = list(v)
        else:
            raise ValueError("tags must be a list of strings or comma-separated string.")
        return list(dict.fromkeys(tag for raw in raw_items if raw is not None and (tag := str(raw).strip().lower())))


def _assign_unique_id(item: Any, used: set[str], prefix: str) -> str:
    item.id = item.id.strip()
    if not item.id or item.id in used:
        item.id = f"{prefix}_{uuid.uuid4().hex[:8]}"
    used.add(item.id)
    return item.id


def _index_steps(steps: list[StepItem], used_step: set[str]) -> tuple[dict[str, StepItem], dict[int, StepItem], dict[str, int], dict[str, int]]:
    step_by_id: dict[str, StepItem] = {}
    step_by_num: dict[int, StepItem] = {}
    step_idx_by_id: dict[str, int] = {}
    first_step_idx_by_letter: dict[str, int] = {}
    for idx0, step in enumerate(steps):
        _assign_unique_id(step, used_step, "step")
        step_by_id[step.id], step_by_num[idx0 + 1], step_idx_by_id[step.id] = step, step, idx0
        for m in _STEP_BOWL_REF_RE.finditer(step.text):
            first_step_idx_by_letter.setdefault(m.group(1).upper(), idx0)
    return step_by_id, step_by_num, step_idx_by_id, first_step_idx_by_letter


def _resolve_prep_ingredient_ids(raw_refs: list[str], used_ing: set[str], ing_by_num: dict[int, str]) -> list[str]:
    resolved: list[str] = []
    for raw_ref in raw_refs:
        ref = raw_ref.strip()
        if ref in used_ing:
            resolved.append(ref)
        elif (m := _ING_NUM_REF_RE.fullmatch(ref)) and (mapped := ing_by_num.get(int(m.group(1)))):
            resolved.append(mapped)
    return list(dict.fromkeys(resolved))


def _resolve_target_step(
    jit_step_id: str,
    step_by_id: dict[str, StepItem],
    step_by_num: dict[int, StepItem],
) -> StepItem | None:
    if target := step_by_id.get(jit_step_id):
        return target
    if m := _STEP_NUM_REF_RE.fullmatch(jit_step_id):
        return step_by_num.get(int(m.group(1)))
    return None


def _normalize_prep_jit(
    prep: PrepTaskItem,
    *,
    upfront_bowls: set[str],
    bowl_letters: dict[str, str],
    step_by_id: dict[str, StepItem],
    step_by_num: dict[int, StepItem],
    step_idx_by_id: dict[str, int],
    first_step_idx_by_letter: dict[str, int],
    total_steps: int,
    used_minutes_by_step: dict[str, int],
) -> None:
    if prep.jit_placement != "during_step":
        prep.jit_step_id = ""
        return

    bowl_key = prep.bowl.lower() if prep.bowl else ""
    must_be_upfront = bool(
        (bowl_key and bowl_key in upfront_bowls) or _MUST_BE_UPFRONT_RE.search(f"{prep.bowl} {prep.text}")
    )
    target_step = None if must_be_upfront else _resolve_target_step(prep.jit_step_id, step_by_id, step_by_num)
    if target_step is None:
        prep.jit_placement, prep.jit_step_id = "upfront", ""
        return

    target_idx = step_idx_by_id[target_step.id]
    first_used_idx = first_step_idx_by_letter.get(bowl_letters.get(bowl_key, "")) if bowl_key else None
    order_ok = (target_idx < first_used_idx) if first_used_idx is not None else (target_idx < total_steps - 1)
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
    step_by_id, step_by_num, step_idx_by_id, first_step_idx_by_letter = _index_steps(cloned.steps, used_step)

    bowl_letters = get_bowl_letter_map(cloned.prep_tasks)
    upfront_bowls = {
        p.bowl.lower() for p in cloned.prep_tasks if p.bowl and _MUST_BE_UPFRONT_RE.search(f"{p.bowl} {p.text}")
    }

    used_prep: set[str] = set()
    bowl_colors: dict[str, PrepBowlColor] = {}
    used_minutes_by_step: dict[str, int] = {}
    for prep in cloned.prep_tasks:
        _assign_unique_id(prep, used_prep, "prep")
        prep.ingredient_ids = _resolve_prep_ingredient_ids(prep.ingredient_ids, used_ing, ing_by_num)
        if not prep.bowl:
            prep.bowl_color = ""
        elif prep.bowl_color:
            bowl_colors.setdefault(prep.bowl.lower(), prep.bowl_color)
        _normalize_prep_jit(
            prep,
            upfront_bowls=upfront_bowls,
            bowl_letters=bowl_letters,
            step_by_id=step_by_id,
            step_by_num=step_by_num,
            step_idx_by_id=step_idx_by_id,
            first_step_idx_by_letter=first_step_idx_by_letter,
            total_steps=len(cloned.steps),
            used_minutes_by_step=used_minutes_by_step,
        )

    for prep in cloned.prep_tasks:
        if prep.bowl and (canonical := bowl_colors.get(prep.bowl.lower())):
            prep.bowl_color = canonical

    for cstep in cloned.cookbook_steps:
        _assign_unique_id(cstep, used_step, "cstep")
        if cleaned_text := sanitize_step_bowl_refs(cstep.text, set()):
            cstep.text = cleaned_text

    return cloned
