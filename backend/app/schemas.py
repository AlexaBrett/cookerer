from __future__ import annotations

import math
import re
import uuid
from datetime import datetime
from typing import Any, Literal
from urllib.parse import urlparse

from pydantic import BaseModel, Field, field_validator, model_validator


def _coerce_optional_int(v: Any) -> Any:
    if v is None:
        return None
    if isinstance(v, str) and not v.strip():
        return None
    return v


def _validate_http_url(v: str | None) -> str | None:
    if v is None:
        return None
    cleaned = str(v).strip()
    if not cleaned:
        return None
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("URL must use http:// or https:// with a valid host.")
    return cleaned


# ---------------------------------------------------------------------------
# Canonical Recipe Data Schema
# ---------------------------------------------------------------------------


class IngredientItem(BaseModel):
    id: str = ""
    item: str = Field(..., min_length=1)
    amount: str = ""
    unit: str = ""
    notes: str = ""
    group: str = ""

    @field_validator("id", "item", "amount", "unit", "notes", "group", mode="before")
    @classmethod
    def _coerce_str(cls, v: Any) -> str:
        if v is None:
            return ""
        return str(v).strip()


PrepBowlColor = Literal[
    "", "terracotta", "amber", "sage", "teal", "sky", "indigo", "plum", "rose"
]

_BOWL_COLOR_ALIASES: dict[str, PrepBowlColor] = {
    "terracotta": "terracotta",
    "red": "terracotta",
    "orange": "terracotta",
    "coral": "terracotta",
    "rust": "terracotta",
    "amber": "amber",
    "yellow": "amber",
    "gold": "amber",
    "ochre": "amber",
    "sage": "sage",
    "green": "sage",
    "olive": "sage",
    "emerald": "sage",
    "teal": "teal",
    "cyan": "teal",
    "turquoise": "teal",
    "mint": "teal",
    "sky": "sky",
    "blue": "sky",
    "azure": "sky",
    "slate": "sky",
    "indigo": "indigo",
    "navy": "indigo",
    "cobalt": "indigo",
    "plum": "plum",
    "purple": "plum",
    "violet": "plum",
    "lavender": "plum",
    "rose": "rose",
    "pink": "rose",
    "berry": "rose",
    "magenta": "rose",
}


PrepJitPlacement = Literal["", "upfront", "during_step"]
ModeSyncStale = Literal["", "mise_en_place", "cookbook"]

_JIT_PLACEMENT_ALIASES: dict[str, PrepJitPlacement] = {
    "": "",
    "upfront": "upfront",
    "before_cooking": "upfront",
    "before_start": "upfront",
    "start": "upfront",
    "first": "upfront",
    "during_step": "during_step",
    "during": "during_step",
    "inline": "during_step",
    "while_cooking": "during_step",
    "in_step": "during_step",
}

_STEP_NUM_REF_RE = re.compile(r"^(?:step[\s-]+|#)?(\d+)$", re.IGNORECASE)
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
    n = index
    chars: list[str] = []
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
        bowl_name = task.bowl.strip()
        if not bowl_name:
            continue
        key = bowl_name.lower()
        if key not in mapping:
            mapping[key] = bowl_index_to_letter(len(mapping))
    return mapping


def sanitize_step_bowl_refs(text: str, valid_letters: set[str]) -> str:
    """Normalize valid [Bowl a]/(bowl a) markers to '(Bowl A)' and remove invalid bowl refs."""
    if not text or not _STEP_BOWL_REF_RE.search(text):
        return text

    def _replace(match: re.Match[str]) -> str:
        letter = match.group(1).upper()
        if letter in valid_letters:
            return f"(Bowl {letter})"
        return ""

    cleaned = _STEP_BOWL_REF_RE.sub(_replace, text)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    cleaned = re.sub(r"\s+([,.;:!?])", r"\1", cleaned)
    return cleaned.strip()


def safe_during_step_budget_minutes(timer_minutes: int | None) -> int:
    """Return max safe prep minutes that can comfortably fit inside a passive timed step.

    Never schedules inline prep inside untimed or short (<5 min) steps, and always
    reserves headroom (>=2 min and >=25% of the timer) so the cook is never rushed.
    """
    if timer_minutes is None or timer_minutes < 5:
        return 0
    return min(int(timer_minutes * 0.75), timer_minutes - 2)


class PrepTaskItem(BaseModel):
    id: str = ""
    text: str = Field(
        ...,
        min_length=1,
        description="Single concise prep action/item going into this bowl (no redundant 'place in a bowl' prose).",
    )
    ingredient_ids: list[str] = Field(default_factory=list)
    bowl: str = Field(
        default="",
        max_length=60,
        description="Concrete name of ONE physical bowl/container whose contents enter the pan together (e.g. 'Onion & Carrot', 'Garlic & Ginger', 'Whole Spices').",
    )
    bowl_color: PrepBowlColor = Field(
        default="",
        description="Consistent color token for this physical bowl: terracotta, amber, sage, teal, sky, indigo, plum, or rose.",
    )
    estimated_minutes: int | None = Field(
        default=None,
        ge=1,
        le=1440,
        description="Realistic integer minutes to complete this single prep task (including marinating/soaking time if applicable).",
    )
    jit_placement: PrepJitPlacement = Field(
        default="",
        description="'upfront' (must be done before heat) or 'during_step' (fits safely inside an earlier passive timed step).",
    )
    jit_step_id: str = Field(
        default="",
        description="Step ID (or 1-based step number during initial parse) of the earlier passive timed step when jit_placement is 'during_step'.",
    )

    @field_validator("id", "text", mode="before")
    @classmethod
    def _strip_text(cls, v: Any) -> str:
        return "" if v is None else str(v).strip()

    @field_validator("bowl", mode="before")
    @classmethod
    def _clean_bowl(cls, v: Any) -> str:
        if v is None or isinstance(v, (bool, list, dict)):
            return ""
        return re.sub(r"\s+", " ", str(v)).strip()[:60].strip()

    @field_validator("bowl_color", mode="before")
    @classmethod
    def _coerce_bowl_color(cls, v: Any) -> PrepBowlColor:
        if v is None or isinstance(v, (bool, list, dict)):
            return ""
        cleaned = str(v).strip().lower()
        return _BOWL_COLOR_ALIASES.get(cleaned, "")

    @field_validator("estimated_minutes", mode="before")
    @classmethod
    def _coerce_estimated_minutes(cls, v: Any) -> int | None:
        if v is None or isinstance(v, (bool, list, dict)):
            return None
        if isinstance(v, (int, float)):
            if not math.isfinite(v):
                return None
            rounded = int(round(v))
            return min(1440, rounded) if rounded >= 1 else None
        if isinstance(v, str):
            stripped = v.strip()
            if not stripped or stripped.startswith("-"):
                return None
            # Handle combined/hour expressions like "1h 30m", "2 hours", "1.5 hr"
            hr_match = re.search(r"(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b", stripped, re.IGNORECASE)
            min_match = re.search(r"(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|m)\b", stripped, re.IGNORECASE)
            if hr_match or min_match:
                total = 0.0
                if hr_match:
                    total += float(hr_match.group(1)) * 60.0
                if min_match:
                    total += float(min_match.group(1))
                rounded = int(round(total))
                return min(1440, rounded) if rounded >= 1 else None
            m = re.search(r"\d+", stripped)
            if not m:
                return None
            parsed = int(m.group(0))
            return min(1440, parsed) if parsed >= 1 else None
        return None

    @field_validator("jit_placement", mode="before")
    @classmethod
    def _coerce_jit_placement(cls, v: Any) -> PrepJitPlacement:
        if v is None or isinstance(v, (bool, list, dict)):
            return ""
        cleaned = re.sub(r"[\s-]+", "_", str(v).strip().lower())
        return _JIT_PLACEMENT_ALIASES.get(cleaned, "")

    @field_validator("jit_step_id", mode="before")
    @classmethod
    def _clean_jit_step_id(cls, v: Any) -> str:
        if v is None or isinstance(v, (bool, list, dict)):
            return ""
        return str(v).strip()

    @model_validator(mode="after")
    def _normalize_optional_fields(self) -> PrepTaskItem:
        if not self.bowl:
            self.bowl_color = ""
        if self.jit_placement != "during_step":
            self.jit_step_id = ""
        elif not self.jit_step_id:
            self.jit_placement = "upfront"
        return self

    @field_validator("ingredient_ids", mode="before")
    @classmethod
    def _coerce_ing_ids(cls, v: Any) -> list[str]:
        if v is None:
            return []
        if isinstance(v, str):
            return [s.strip() for s in v.split(",") if s.strip()]
        if isinstance(v, (list, tuple, set)):
            return [str(s).strip() for s in v if s is not None and str(s).strip()]
        return []


class StepItem(BaseModel):
    id: str = ""
    text: str = Field(..., min_length=1)
    timer_minutes: int | None = Field(default=None, ge=0)

    @field_validator("id", "text", mode="before")
    @classmethod
    def _strip_text(cls, v: Any) -> str:
        return "" if v is None else str(v).strip()

    @field_validator("timer_minutes", mode="before")
    @classmethod
    def _coerce_timer(cls, v: Any) -> Any:
        return _coerce_optional_int(v)


class RecipeData(BaseModel):
    title: str = Field(..., min_length=1)
    description: str = ""
    servings: str = ""
    prep_time_minutes: int | None = Field(default=None, ge=0)
    cook_time_minutes: int | None = Field(default=None, ge=0)
    tags: list[str] = Field(default_factory=list)
    ingredients: list[IngredientItem] = Field(default_factory=list)
    prep_tasks: list[PrepTaskItem] = Field(default_factory=list)
    steps: list[StepItem] = Field(default_factory=list)
    cookbook_steps: list[StepItem] = Field(default_factory=list)
    mode_sync_stale: ModeSyncStale = ""

    @field_validator("title", "description", "servings", mode="before")
    @classmethod
    def _coerce_str(cls, v: Any) -> str:
        if v is None:
            return ""
        return str(v).strip()

    @field_validator("prep_time_minutes", "cook_time_minutes", mode="before")
    @classmethod
    def _coerce_times(cls, v: Any) -> Any:
        return _coerce_optional_int(v)

    @field_validator("ingredients", "prep_tasks", "steps", "cookbook_steps", mode="before")
    @classmethod
    def _coerce_lists(cls, v: Any) -> Any:
        if v is None:
            return []
        return v

    @field_validator("mode_sync_stale", mode="before")
    @classmethod
    def _coerce_mode_sync_stale(cls, v: Any) -> ModeSyncStale:
        if v in ("mise_en_place", "cookbook"):
            return v
        return ""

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
        seen: set[str] = set()
        out: list[str] = []
        for raw in raw_items:
            if raw is None:
                continue
            tag = str(raw).strip().lower()
            if tag and tag not in seen:
                seen.add(tag)
                out.append(tag)
        return out


def ensure_item_ids(data: RecipeData) -> RecipeData:
    """Ensure every ingredient, prep task, and step has a unique stable ID and clean references."""
    cloned = data.model_copy(deep=True)

    used_ing: set[str] = set()
    for ing in cloned.ingredients:
        ing.id = ing.id.strip()
        if not ing.id or ing.id in used_ing:
            ing.id = f"ing_{uuid.uuid4().hex[:8]}"
        used_ing.add(ing.id)

    used_step: set[str] = set()
    step_by_id: dict[str, StepItem] = {}
    step_by_num: dict[int, StepItem] = {}
    step_idx_by_id: dict[str, int] = {}
    first_step_idx_by_letter: dict[str, int] = {}
    for idx0, step in enumerate(cloned.steps):
        step.id = step.id.strip()
        if not step.id or step.id in used_step:
            step.id = f"step_{uuid.uuid4().hex[:8]}"
        used_step.add(step.id)
        step_by_id[step.id] = step
        step_by_num[idx0 + 1] = step
        step_idx_by_id[step.id] = idx0
        for m in _STEP_BOWL_REF_RE.finditer(step.text):
            letter = m.group(1).upper()
            if letter not in first_step_idx_by_letter:
                first_step_idx_by_letter[letter] = idx0

    bowl_letters = get_bowl_letter_map(cloned.prep_tasks)
    upfront_bowls: set[str] = {
        p.bowl.lower()
        for p in cloned.prep_tasks
        if p.bowl and _MUST_BE_UPFRONT_RE.search(f"{p.bowl} {p.text}")
    }

    used_prep: set[str] = set()
    bowl_colors: dict[str, PrepBowlColor] = {}
    used_minutes_by_step: dict[str, int] = {}
    for prep in cloned.prep_tasks:
        prep.id = prep.id.strip()
        if not prep.id or prep.id in used_prep:
            prep.id = f"prep_{uuid.uuid4().hex[:8]}"
        used_prep.add(prep.id)
        # Prune unknown or duplicate ingredient references
        seen_ref: set[str] = set()
        clean_refs: list[str] = []
        for ref in prep.ingredient_ids:
            if ref in used_ing and ref not in seen_ref:
                seen_ref.add(ref)
                clean_refs.append(ref)
        prep.ingredient_ids = clean_refs
        # Canonicalize bowl color per bowl name (first non-empty color wins)
        if not prep.bowl:
            prep.bowl_color = ""
        else:
            bowl_key = prep.bowl.lower()
            if bowl_key not in bowl_colors and prep.bowl_color:
                bowl_colors[bowl_key] = prep.bowl_color

        # Enforce Prep-as-You-Go safety rules:
        # 1) Advance-prep tasks (marinating, brining, preheating, thawing, refrigerating/chilling,
        #    proofing) and any bowl containing them must always be upfront.
        # 2) during_step tasks must target a strictly earlier step than the first step using that bowl.
        # 3) Cumulative prep minutes must fit safely inside the target step's timer budget.
        if prep.jit_placement == "during_step":
            bowl_key_for_jit = prep.bowl.lower() if prep.bowl else ""
            must_be_upfront = bool(
                (bowl_key_for_jit and bowl_key_for_jit in upfront_bowls)
                or _MUST_BE_UPFRONT_RE.search(f"{prep.bowl} {prep.text}")
            )
            target_step = None if must_be_upfront else step_by_id.get(prep.jit_step_id)
            if not must_be_upfront and target_step is None:
                m = _STEP_NUM_REF_RE.fullmatch(prep.jit_step_id)
                if m:
                    target_step = step_by_num.get(int(m.group(1)))
            if target_step is not None:
                target_idx = step_idx_by_id[target_step.id]
                bowl_letter = bowl_letters.get(prep.bowl.lower()) if prep.bowl else None
                first_used_idx = (
                    first_step_idx_by_letter.get(bowl_letter) if bowl_letter else None
                )
                order_ok = (
                    target_idx < first_used_idx
                    if first_used_idx is not None
                    else target_idx < len(cloned.steps) - 1
                )
                budget = safe_during_step_budget_minutes(target_step.timer_minutes)
                task_mins = (
                    prep.estimated_minutes
                    if prep.estimated_minutes is not None
                    else DEFAULT_PREP_TASK_MINUTES
                )
                used_mins = used_minutes_by_step.get(target_step.id, 0)
                if order_ok and budget > 0 and used_mins + task_mins <= budget:
                    prep.jit_step_id = target_step.id
                    used_minutes_by_step[target_step.id] = used_mins + task_mins
                else:
                    prep.jit_placement = "upfront"
                    prep.jit_step_id = ""
            else:
                prep.jit_placement = "upfront"
                prep.jit_step_id = ""
        else:
            prep.jit_step_id = ""
    for prep in cloned.prep_tasks:
        if prep.bowl:
            canonical_color = bowl_colors.get(prep.bowl.lower())
            if canonical_color:
                prep.bowl_color = canonical_color

    for cstep in cloned.cookbook_steps:
        cstep.id = cstep.id.strip()
        if not cstep.id or cstep.id in used_step:
            cstep.id = f"cstep_{uuid.uuid4().hex[:8]}"
        used_step.add(cstep.id)
        cleaned_text = sanitize_step_bowl_refs(cstep.text, set())
        if cleaned_text:
            cstep.text = cleaned_text

    return cloned


# ---------------------------------------------------------------------------
# Structured Diff Schemas
# ---------------------------------------------------------------------------


class FieldChange(BaseModel):
    field: str
    before: Any
    after: Any


class TagDiff(BaseModel):
    added: list[str] = Field(default_factory=list)
    removed: list[str] = Field(default_factory=list)


class IngredientModification(BaseModel):
    id: str
    before: IngredientItem
    after: IngredientItem
    changes: dict[str, dict[str, str]]


class IngredientDiff(BaseModel):
    added: list[IngredientItem] = Field(default_factory=list)
    removed: list[IngredientItem] = Field(default_factory=list)
    modified: list[IngredientModification] = Field(default_factory=list)
    reordered: bool = False


class TextDiffToken(BaseModel):
    op: Literal["equal", "delete", "insert"]
    text: str


class PrepTaskModification(BaseModel):
    id: str
    before: PrepTaskItem
    after: PrepTaskItem
    tokens: list[TextDiffToken] = Field(default_factory=list)
    ingredient_ids_changed: dict[str, list[str]] | None = None
    bowl_changed: dict[str, str] | None = None
    bowl_color_changed: dict[str, str] | None = None
    schedule_changed: dict[str, str] | None = None


class PrepTaskDiff(BaseModel):
    added: list[PrepTaskItem] = Field(default_factory=list)
    removed: list[PrepTaskItem] = Field(default_factory=list)
    modified: list[PrepTaskModification] = Field(default_factory=list)
    reordered: bool = False


class StepModification(BaseModel):
    id: str
    before_index: int
    after_index: int
    before: StepItem
    after: StepItem
    tokens: list[TextDiffToken] = Field(default_factory=list)
    timer_changed: dict[str, int | None] | None = None


class StepDiff(BaseModel):
    added: list[StepItem] = Field(default_factory=list)
    removed: list[StepItem] = Field(default_factory=list)
    modified: list[StepModification] = Field(default_factory=list)
    reordered: bool = False


class RecipeDiff(BaseModel):
    has_changes: bool = False
    metadata: list[FieldChange] = Field(default_factory=list)
    tags: TagDiff = Field(default_factory=TagDiff)
    ingredients: IngredientDiff = Field(default_factory=IngredientDiff)
    prep_tasks: PrepTaskDiff = Field(default_factory=PrepTaskDiff)
    steps: StepDiff = Field(default_factory=StepDiff)
    cookbook_steps: StepDiff = Field(default_factory=StepDiff)
    stats: dict[str, int] = Field(default_factory=dict)


# ---------------------------------------------------------------------------
# API DTOs
# ---------------------------------------------------------------------------


class NoteOut(BaseModel):
    id: str
    recipe_id: str
    version_id: str
    version_number: int | None = None
    content: str
    rating: int | None = None
    cooked_at: str | None = None
    target_type: str = "recipe"
    target_id: str | None = None
    created_at: datetime


class NoteCreate(BaseModel):
    version_id: str
    content: str = Field(..., min_length=1, max_length=10000)
    rating: int | None = Field(default=None, ge=1, le=5)
    cooked_at: str | None = Field(default=None, max_length=32)
    target_type: Literal["recipe", "ingredient", "step"] = "recipe"
    target_id: str | None = None

    @field_validator("content", mode="before")
    @classmethod
    def _strip_content(cls, v: Any) -> Any:
        return v.strip() if isinstance(v, str) else v

    @field_validator("cooked_at", mode="before")
    @classmethod
    def _normalize_cooked_at(cls, v: Any) -> Any:
        if v is None:
            return None
        cleaned = str(v).strip()
        return cleaned or None

    @model_validator(mode="after")
    def _validate_target(self) -> NoteCreate:
        cleaned_tid = self.target_id.strip() if isinstance(self.target_id, str) else None
        self.target_id = cleaned_tid or None
        if self.target_type == "recipe" and self.target_id is not None:
            raise ValueError("target_id must be omitted when target_type is 'recipe'.")
        if self.target_type != "recipe" and self.target_id is None:
            raise ValueError("target_id is required when target_type is 'ingredient' or 'step'.")
        return self


class NoteUpdate(BaseModel):
    content: str | None = Field(default=None, min_length=1, max_length=10000)
    rating: int | None = Field(default=None, ge=1, le=5)
    cooked_at: str | None = Field(default=None, max_length=32)

    @field_validator("content", mode="before")
    @classmethod
    def _strip_content(cls, v: Any) -> Any:
        if v is None:
            return None
        return v.strip() if isinstance(v, str) else v

    @field_validator("cooked_at", mode="before")
    @classmethod
    def _normalize_cooked_at(cls, v: Any) -> Any:
        if v is None:
            return None
        cleaned = str(v).strip()
        return cleaned or None


class VersionSummaryOut(BaseModel):
    id: str
    recipe_id: str
    version_number: int
    label: str
    parent_version_id: str | None
    change_summary: str
    diff_stats: dict[str, int] = Field(default_factory=dict)
    notes_count: int = 0
    created_at: datetime


class VersionDetailOut(BaseModel):
    id: str
    recipe_id: str
    version_number: int
    label: str
    parent_version_id: str | None
    data: RecipeData
    diff_from_parent: RecipeDiff | None = None
    change_summary: str
    created_at: datetime


class VersionCreate(BaseModel):
    parent_version_id: str | None = None
    label: str = ""
    change_summary: str = ""
    data: RecipeData
    set_as_current: bool = True


class VersionDeleteOut(BaseModel):
    deleted_version_id: str
    current_version_id: str | None = None


class RecipeCreate(BaseModel):
    source_url: str | None = None
    source_type: Literal["paste", "url", "manual"] = "paste"
    source_raw: str = Field(default="", max_length=100000)
    image_filename: str | None = None
    label: str = ""
    data: RecipeData

    @field_validator("source_url", mode="before")
    @classmethod
    def _check_source_url(cls, v: Any) -> str | None:
        return _validate_http_url(v)

    @field_validator("image_filename", mode="before")
    @classmethod
    def _clean_image_filename(cls, v: Any) -> str | None:
        if v is None:
            return None
        cleaned = str(v).strip()
        return cleaned or None


class ThumbnailFetchRequest(BaseModel):
    source_url: str | None = None

    @field_validator("source_url", mode="before")
    @classmethod
    def _check_source_url(cls, v: Any) -> str | None:
        return _validate_http_url(v)


class ImageUploadOut(BaseModel):
    image_filename: str
    image_url: str


class RecipeUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = None
    source_url: str | None = None

    @field_validator("title", mode="before")
    @classmethod
    def _strip_title(cls, v: Any) -> Any:
        if v is None:
            return None
        return v.strip() if isinstance(v, str) else v

    @field_validator("source_url", mode="before")
    @classmethod
    def _check_source_url(cls, v: Any) -> str | None:
        return _validate_http_url(v)


class RecipeListItemOut(BaseModel):
    id: str
    title: str
    description: str
    source_type: str
    image_url: str | None = None
    current_version_id: str | None
    current_version_number: int
    versions_count: int
    notes_count: int
    latest_rating: int | None
    tags: list[str]
    prep_time_minutes: int | None
    cook_time_minutes: int | None
    created_at: datetime
    updated_at: datetime


class RecipeDetailOut(BaseModel):
    id: str
    title: str
    description: str
    source_url: str | None
    source_type: str
    source_raw: str
    image_url: str | None = None
    current_version_id: str | None
    active_version: VersionDetailOut
    versions: list[VersionSummaryOut]
    notes: list[NoteOut]
    created_at: datetime
    updated_at: datetime


class CompareVersionsOut(BaseModel):
    from_version: VersionSummaryOut
    to_version: VersionSummaryOut
    diff: RecipeDiff
    summary_text: str


class IngestParseRequest(BaseModel):
    text: str = Field(default="", max_length=50000)
    url: str = Field(default="", max_length=2048)
    transcribe_mode: Literal["auto", "always", "never"] = "auto"

    @field_validator("url", mode="before")
    @classmethod
    def _check_url(cls, v: Any) -> str:
        if v is None or not str(v).strip():
            return ""
        validated = _validate_http_url(str(v))
        return validated or ""


class IngestParseResponse(BaseModel):
    source_type: Literal["paste", "url"]
    source_url: str | None = None
    source_raw: str
    extraction_method: str
    image_filename: str | None = None
    image_url: str | None = None
    data: RecipeData


class ChatTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(..., min_length=1, max_length=8000)

    @field_validator("content", mode="before")
    @classmethod
    def _strip_content(cls, v: Any) -> Any:
        return v.strip() if isinstance(v, str) else v


class DraftVersionRequest(BaseModel):
    base_version_id: str | None = None
    instruction: str = Field(default="", max_length=4000)
    include_notes: bool = True
    include_chat: bool = True
    draft_data: RecipeData | None = None
    chat_history: list[ChatTurn] | None = Field(default=None, max_length=40)


class DraftVersionResponse(BaseModel):
    base_version_id: str
    base_version_number: int
    proposed_data: RecipeData
    suggested_label: str = ""
    change_summary: str
    diff: RecipeDiff
    incremental_diff: RecipeDiff | None = None


class DiffPreviewRequest(BaseModel):
    base_version_id: str | None = None
    proposed_data: RecipeData


class DiffPreviewResponse(BaseModel):
    base_version_id: str
    base_version_number: int
    diff: RecipeDiff


class MiseEnPlaceGenerateRequest(BaseModel):
    version_id: str | None = None


class MiseEnPlaceGenerateResponse(BaseModel):
    prep_tasks: list[PrepTaskItem]
    steps: list[StepItem] | None = None
    cookbook_steps: list[StepItem] | None = None
    parity_verified: bool = True
    parity_notes: list[str] = Field(default_factory=list)


class ModeSyncRequest(BaseModel):
    data: RecipeData
    source_mode: Literal["cookbook", "mise_en_place"]


class ModeSyncResponse(BaseModel):
    data: RecipeData
    parity_verified: bool = True
    parity_notes: list[str] = Field(default_factory=list)


class ChatMessageOut(BaseModel):
    id: str
    recipe_id: str | None
    version_id: str | None
    role: Literal["user", "assistant"]
    content: str
    model_used: str
    created_at: datetime


class ChatContextSummary(BaseModel):
    active_version_number: int
    versions_count: int
    diffs_count: int
    notes_count: int


class ChatHistoryOut(BaseModel):
    messages: list[ChatMessageOut]
    context_summary: ChatContextSummary


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=8000)
    version_id: str | None = None
    draft_data: RecipeData | None = None

    @field_validator("message", mode="before")
    @classmethod
    def _strip_message(cls, v: Any) -> Any:
        return v.strip() if isinstance(v, str) else v


class UpdateChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=8000)
    version_id: str | None = None
    draft_data: RecipeData | None = None
    history: list[ChatTurn] = Field(default_factory=list, max_length=40)

    @field_validator("message", mode="before")
    @classmethod
    def _strip_message(cls, v: Any) -> Any:
        return v.strip() if isinstance(v, str) else v


class SettingsOut(BaseModel):
    llm_provider: Literal["ollama", "gemini"] = "ollama"
    ollama_base_url: str
    ollama_model: str
    gemini_model: str = "gemini-2.5-flash"
    gemini_api_key_set: bool = False
    whisper_base_url: str = ""
    whisper_model: str = ""
    cookies_file_present: bool = False
    ytdlp_cookies_path: str = ""
    database_path: str
    env_defaults: dict[str, str]


class SettingsUpdate(BaseModel):
    llm_provider: Literal["ollama", "gemini"] | None = None
    ollama_base_url: str | None = None
    ollama_model: str | None = None
    gemini_api_key: str | None = None
    gemini_model: str | None = None
    whisper_base_url: str | None = None
    whisper_model: str | None = None

    @field_validator("ollama_base_url", mode="before")
    @classmethod
    def _check_ollama_url(cls, v: Any) -> str | None:
        if v is None:
            return None
        return _validate_http_url(str(v))

    @field_validator("whisper_base_url", mode="before")
    @classmethod
    def _check_whisper_url(cls, v: Any) -> str | None:
        if v is None:
            return None
        cleaned = str(v).strip()
        if not cleaned:
            return ""
        return _validate_http_url(cleaned)


class GeminiTestRequest(BaseModel):
    api_key: str | None = None
