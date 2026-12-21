from __future__ import annotations

import math
import re
from typing import Annotated, Any, Literal

from pydantic import BaseModel, BeforeValidator, Field, field_validator, model_validator

from app.services.prep_planner import (
    DEFAULT_PREP_TASK_MINUTES,
    bowl_index_to_letter,
    ensure_item_ids,
    get_bowl_letter_map,
    safe_during_step_budget_minutes,
    sanitize_step_bowl_refs,
)

from .common import TrimmedStr, coerce_list, scalar_str

__all__ = [
    "DEFAULT_PREP_TASK_MINUTES",
    "IngredientItem",
    "ModeSyncStale",
    "PrepBowlColor",
    "PrepJitPlacement",
    "PrepTaskItem",
    "RecipeData",
    "StepItem",
    "bowl_index_to_letter",
    "ensure_item_ids",
    "get_bowl_letter_map",
    "safe_during_step_budget_minutes",
    "sanitize_step_bowl_refs",
]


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
