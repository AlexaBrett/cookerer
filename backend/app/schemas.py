from __future__ import annotations

import math
import re
import uuid
from datetime import datetime
from typing import Annotated, Any, Generic, Literal, TypeVar
from urllib.parse import urlparse

from pydantic import BaseModel, BeforeValidator, Field, field_validator, model_validator


def _coerce_str(v: Any) -> str:
    return "" if v is None else str(v).strip()


def _strip_if_str(v: Any) -> Any:
    return v.strip() if isinstance(v, str) else v


def _coerce_opt_str(v: Any) -> str | None:
    return (str(v).strip() or None) if v is not None else None


def _coerce_optional_int(v: Any) -> Any:
    return None if v is None or (isinstance(v, str) and not v.strip()) else v


def _validate_http_url(v: Any) -> str | None:
    if v is None or not (cleaned := str(v).strip()):
        return None
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("URL must use http:// or https:// with a valid host.")
    return cleaned


def _validate_http_url_or_empty(v: Any) -> str:
    return "" if (v is None or not str(v).strip()) else (_validate_http_url(v) or "")


def _coerce_list(v: Any) -> Any:
    return [] if v is None else v


def _scalar_str(v: Any) -> str:
    return "" if v is None or isinstance(v, (bool, list, dict)) else str(v).strip()


TrimmedStr = Annotated[str, BeforeValidator(_coerce_str)]
StrippedText = Annotated[str, BeforeValidator(_strip_if_str)]
OptStrippedText = Annotated[str | None, BeforeValidator(lambda v: None if v is None else _strip_if_str(v))]
OptTrimmedStr = Annotated[str | None, BeforeValidator(_coerce_opt_str)]
OptInt = Annotated[int | None, BeforeValidator(_coerce_optional_int)]
OptHttpUrl = Annotated[str | None, BeforeValidator(_validate_http_url)]


# ---------------------------------------------------------------------------
# Canonical Recipe Data Schema
# ---------------------------------------------------------------------------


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


def _coerce_estimated_minutes(v: Any) -> int | None:
    if v is None or isinstance(v, (bool, list, dict)):
        return None
    if isinstance(v, (int, float)):
        if not math.isfinite(v):
            return None
        rounded = int(round(v))
        return min(1440, rounded) if rounded >= 1 else None
    if isinstance(v, str) and (stripped := v.strip()) and not stripped.startswith("-"):
        hr = re.search(r"(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b", stripped, re.IGNORECASE)
        mn = re.search(r"(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|m)\b", stripped, re.IGNORECASE)
        if hr or mn:
            total = (float(hr.group(1)) * 60.0 if hr else 0.0) + (float(mn.group(1)) if mn else 0.0)
            rounded = int(round(total))
            return min(1440, rounded) if rounded >= 1 else None
        if m := re.search(r"\d+", stripped):
            parsed = int(m.group(0))
            return min(1440, parsed) if parsed >= 1 else None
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
        return re.sub(r"\s+", " ", _scalar_str(v))[:60].strip()

    @field_validator("bowl_color", mode="before")
    @classmethod
    def _coerce_bowl_color(cls, v: Any) -> PrepBowlColor:
        return _BOWL_COLOR_ALIASES.get(_scalar_str(v).lower(), "")

    @field_validator("estimated_minutes", mode="before")
    @classmethod
    def _coerce_est(cls, v: Any) -> int | None:
        return _coerce_estimated_minutes(v)

    @field_validator("jit_placement", mode="before")
    @classmethod
    def _coerce_jit(cls, v: Any) -> PrepJitPlacement:
        return _JIT_PLACEMENT_ALIASES.get(re.sub(r"[\s-]+", "_", _scalar_str(v).lower()), "")

    @field_validator("jit_step_id", mode="before")
    @classmethod
    def _clean_jit_step_id(cls, v: Any) -> str:
        return _scalar_str(v)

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
    timer_minutes: OptInt = Field(default=None, ge=0)


class RecipeData(BaseModel):
    title: TrimmedStr = Field(..., min_length=1)
    description: TrimmedStr = ""
    servings: TrimmedStr = ""
    prep_time_minutes: OptInt = Field(default=None, ge=0)
    cook_time_minutes: OptInt = Field(default=None, ge=0)
    tags: list[str] = Field(default_factory=list)
    ingredients: Annotated[list[IngredientItem], BeforeValidator(_coerce_list)] = Field(default_factory=list)
    prep_tasks: Annotated[list[PrepTaskItem], BeforeValidator(_coerce_list)] = Field(default_factory=list)
    steps: Annotated[list[StepItem], BeforeValidator(_coerce_list)] = Field(default_factory=list)
    cookbook_steps: Annotated[list[StepItem], BeforeValidator(_coerce_list)] = Field(default_factory=list)
    mode_sync_stale: ModeSyncStale = ""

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


def ensure_item_ids(data: RecipeData) -> RecipeData:
    """Ensure every ingredient, prep task, and step has a unique stable ID and clean references."""
    cloned = data.model_copy(deep=True)

    used_ing: set[str] = set()
    ing_by_num: dict[int, str] = {}
    for idx0, ing in enumerate(cloned.ingredients):
        ing_by_num[idx0 + 1] = _assign_unique_id(ing, used_ing, "ing")

    used_step: set[str] = set()
    step_by_id: dict[str, StepItem] = {}
    step_by_num: dict[int, StepItem] = {}
    step_idx_by_id: dict[str, int] = {}
    first_step_idx_by_letter: dict[str, int] = {}
    for idx0, step in enumerate(cloned.steps):
        _assign_unique_id(step, used_step, "step")
        step_by_id[step.id], step_by_num[idx0 + 1], step_idx_by_id[step.id] = step, step, idx0
        for m in _STEP_BOWL_REF_RE.finditer(step.text):
            first_step_idx_by_letter.setdefault(m.group(1).upper(), idx0)

    bowl_letters = get_bowl_letter_map(cloned.prep_tasks)
    upfront_bowls = {
        p.bowl.lower() for p in cloned.prep_tasks if p.bowl and _MUST_BE_UPFRONT_RE.search(f"{p.bowl} {p.text}")
    }

    used_prep: set[str] = set()
    bowl_colors: dict[str, PrepBowlColor] = {}
    used_minutes_by_step: dict[str, int] = {}
    for prep in cloned.prep_tasks:
        _assign_unique_id(prep, used_prep, "prep")
        resolved_ing_ids: list[str] = []
        for raw_ref in prep.ingredient_ids:
            ref = raw_ref.strip()
            if ref in used_ing:
                resolved_ing_ids.append(ref)
            elif (m := _ING_NUM_REF_RE.fullmatch(ref)) and (mapped := ing_by_num.get(int(m.group(1)))):
                resolved_ing_ids.append(mapped)
        prep.ingredient_ids = list(dict.fromkeys(resolved_ing_ids))
        if not prep.bowl:
            prep.bowl_color = ""
        elif prep.bowl_color:
            bowl_colors.setdefault(prep.bowl.lower(), prep.bowl_color)

        if prep.jit_placement == "during_step":
            bowl_key = prep.bowl.lower() if prep.bowl else ""
            must_be_upfront = bool(
                (bowl_key and bowl_key in upfront_bowls) or _MUST_BE_UPFRONT_RE.search(f"{prep.bowl} {prep.text}")
            )
            target_step = None if must_be_upfront else step_by_id.get(prep.jit_step_id)
            if not must_be_upfront and target_step is None and (m := _STEP_NUM_REF_RE.fullmatch(prep.jit_step_id)):
                target_step = step_by_num.get(int(m.group(1)))

            if target_step is not None:
                target_idx = step_idx_by_id[target_step.id]
                first_used_idx = first_step_idx_by_letter.get(bowl_letters.get(bowl_key, "")) if bowl_key else None
                order_ok = (target_idx < first_used_idx) if first_used_idx is not None else (target_idx < len(cloned.steps) - 1)
                budget = safe_during_step_budget_minutes(target_step.timer_minutes)
                task_mins = prep.estimated_minutes if prep.estimated_minutes is not None else DEFAULT_PREP_TASK_MINUTES
                used_mins = used_minutes_by_step.get(target_step.id, 0)
                if order_ok and budget > 0 and used_mins + task_mins <= budget:
                    prep.jit_step_id = target_step.id
                    used_minutes_by_step[target_step.id] = used_mins + task_mins
                else:
                    prep.jit_placement, prep.jit_step_id = "upfront", ""
            else:
                prep.jit_placement, prep.jit_step_id = "upfront", ""
        else:
            prep.jit_step_id = ""

    for prep in cloned.prep_tasks:
        if prep.bowl and (canonical := bowl_colors.get(prep.bowl.lower())):
            prep.bowl_color = canonical

    for cstep in cloned.cookbook_steps:
        _assign_unique_id(cstep, used_step, "cstep")
        if cleaned_text := sanitize_step_bowl_refs(cstep.text, set()):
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


_ItemT = TypeVar("_ItemT")
_ModT = TypeVar("_ModT")


class ListDiff(BaseModel, Generic[_ItemT, _ModT]):
    added: list[_ItemT] = Field(default_factory=list)
    removed: list[_ItemT] = Field(default_factory=list)
    modified: list[_ModT] = Field(default_factory=list)
    reordered: bool = False


class IngredientModification(BaseModel):
    id: str
    before: IngredientItem
    after: IngredientItem
    changes: dict[str, dict[str, str]]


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


class StepModification(BaseModel):
    id: str
    before_index: int
    after_index: int
    before: StepItem
    after: StepItem
    tokens: list[TextDiffToken] = Field(default_factory=list)
    timer_changed: dict[str, int | None] | None = None


class IngredientDiff(ListDiff[IngredientItem, IngredientModification]):
    pass


class PrepTaskDiff(ListDiff[PrepTaskItem, PrepTaskModification]):
    pass


class StepDiff(ListDiff[StepItem, StepModification]):
    pass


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
    content: StrippedText = Field(..., min_length=1, max_length=10000)
    rating: int | None = Field(default=None, ge=1, le=5)
    cooked_at: OptTrimmedStr = Field(default=None, max_length=32)
    target_type: Literal["recipe", "ingredient", "step"] = "recipe"
    target_id: OptTrimmedStr = None

    @model_validator(mode="after")
    def _validate_target(self) -> NoteCreate:
        if self.target_type == "recipe" and self.target_id is not None:
            raise ValueError("target_id must be omitted when target_type is 'recipe'.")
        if self.target_type != "recipe" and self.target_id is None:
            raise ValueError("target_id is required when target_type is 'ingredient' or 'step'.")
        return self


class NoteUpdate(BaseModel):
    content: OptStrippedText = Field(default=None, min_length=1, max_length=10000)
    rating: int | None = Field(default=None, ge=1, le=5)
    cooked_at: OptTrimmedStr = Field(default=None, max_length=32)


class _VersionBase(BaseModel):
    id: str
    recipe_id: str
    version_number: int
    label: str
    parent_version_id: str | None
    change_summary: str
    created_at: datetime


class VersionSummaryOut(_VersionBase):
    diff_stats: dict[str, int] = Field(default_factory=dict)
    notes_count: int = 0


class VersionDetailOut(_VersionBase):
    data: RecipeData
    diff_from_parent: RecipeDiff | None = None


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
    source_url: OptHttpUrl = None
    source_type: Literal["paste", "url", "manual"] = "paste"
    source_raw: str = Field(default="", max_length=100000)
    image_filename: OptTrimmedStr = None
    label: str = ""
    data: RecipeData


class ThumbnailFetchRequest(BaseModel):
    source_url: OptHttpUrl = None


class ImageUploadOut(BaseModel):
    image_filename: str
    image_url: str


class RecipeUpdate(BaseModel):
    title: OptStrippedText = Field(default=None, min_length=1, max_length=255)
    description: str | None = None
    source_url: OptHttpUrl = None


class _RecipeBase(BaseModel):
    id: str
    title: str
    description: str
    source_type: str
    image_url: str | None = None
    current_version_id: str | None
    created_at: datetime
    updated_at: datetime


class RecipeListItemOut(_RecipeBase):
    current_version_number: int
    versions_count: int
    notes_count: int
    latest_rating: int | None
    tags: list[str]
    prep_time_minutes: int | None
    cook_time_minutes: int | None


class RecipeDetailOut(_RecipeBase):
    source_url: str | None
    source_raw: str
    active_version: VersionDetailOut
    versions: list[VersionSummaryOut]
    notes: list[NoteOut]


class CompareVersionsOut(BaseModel):
    from_version: VersionSummaryOut
    to_version: VersionSummaryOut
    diff: RecipeDiff
    summary_text: str


class IngestParseRequest(BaseModel):
    text: str = Field(default="", max_length=50000)
    url: Annotated[str, BeforeValidator(_validate_http_url_or_empty)] = Field(default="", max_length=2048)
    transcribe_mode: Literal["auto", "always", "never"] = "auto"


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
    content: StrippedText = Field(..., min_length=1, max_length=8000)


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
    message: StrippedText = Field(..., min_length=1, max_length=8000)
    version_id: str | None = None
    draft_data: RecipeData | None = None


class UpdateChatRequest(ChatRequest):
    history: list[ChatTurn] = Field(default_factory=list, max_length=40)


LLMProviderLiteral = Literal["ollama", "gemini", "openai_compatible", "anthropic"]


class SettingsOut(BaseModel):
    llm_provider: LLMProviderLiteral = "ollama"
    ollama_base_url: str
    ollama_model: str
    gemini_model: str = "gemini-2.5-flash"
    gemini_api_key_set: bool = False
    openai_base_url: str = "https://api.openai.com/v1"
    openai_model: str = "gpt-4o-mini"
    openai_api_key_set: bool = False
    anthropic_model: str = "claude-sonnet-4-5"
    anthropic_api_key_set: bool = False
    whisper_base_url: str = ""
    whisper_model: str = ""
    cookies_file_present: bool = False
    ytdlp_cookies_path: str = ""
    database_path: str
    env_defaults: dict[str, str]


class SettingsUpdate(BaseModel):
    llm_provider: LLMProviderLiteral | None = None
    ollama_base_url: OptHttpUrl = None
    ollama_model: str | None = None
    gemini_api_key: str | None = None
    gemini_model: str | None = None
    openai_base_url: OptHttpUrl = None
    openai_api_key: str | None = None
    openai_model: str | None = None
    anthropic_api_key: str | None = None
    anthropic_model: str | None = None
    whisper_base_url: str | None = None
    whisper_model: str | None = None

    @field_validator("whisper_base_url", mode="before")
    @classmethod
    def _check_whisper_url(cls, v: Any) -> str | None:
        if v is None:
            return None
        return _validate_http_url(cleaned) if (cleaned := str(v).strip()) else ""


class GeminiTestRequest(BaseModel):
    api_key: str | None = None


class OpenAITestRequest(BaseModel):
    base_url: str | None = None
    api_key: str | None = None


class AnthropicTestRequest(BaseModel):
    api_key: str | None = None
