from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator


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

    @field_validator("item", "amount", "unit", "notes", "group", mode="before")
    @classmethod
    def _coerce_str(cls, v: Any) -> str:
        if v is None:
            return ""
        return str(v).strip()


class PrepTaskItem(BaseModel):
    id: str = ""
    text: str = Field(..., min_length=1)
    ingredient_ids: list[str] = Field(default_factory=list)

    @field_validator("text", mode="before")
    @classmethod
    def _strip_text(cls, v: Any) -> str:
        return "" if v is None else str(v).strip()


class StepItem(BaseModel):
    id: str = ""
    text: str = Field(..., min_length=1)
    timer_minutes: int | None = Field(default=None, ge=0)

    @field_validator("text", mode="before")
    @classmethod
    def _strip_text(cls, v: Any) -> str:
        return "" if v is None else str(v).strip()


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

    @field_validator("title", "description", "servings", mode="before")
    @classmethod
    def _coerce_str(cls, v: Any) -> str:
        if v is None:
            return ""
        return str(v).strip()

    @field_validator("tags", mode="before")
    @classmethod
    def _normalize_tags(cls, v: Any) -> list[str]:
        if not v:
            return []
        seen: set[str] = set()
        out: list[str] = []
        for raw in v:
            tag = str(raw).strip().lower()
            if tag and tag not in seen:
                seen.add(tag)
                out.append(tag)
        return out


def ensure_item_ids(data: RecipeData) -> RecipeData:
    """Ensure every ingredient, prep task, and step has a unique stable ID."""
    cloned = data.model_copy(deep=True)

    used_ing: set[str] = set()
    for ing in cloned.ingredients:
        if not ing.id or ing.id in used_ing:
            ing.id = f"ing_{uuid.uuid4().hex[:8]}"
        used_ing.add(ing.id)

    used_prep: set[str] = set()
    for prep in cloned.prep_tasks:
        if not prep.id or prep.id in used_prep:
            prep.id = f"prep_{uuid.uuid4().hex[:8]}"
        used_prep.add(prep.id)

    used_step: set[str] = set()
    for step in cloned.steps:
        if not step.id or step.id in used_step:
            step.id = f"step_{uuid.uuid4().hex[:8]}"
        used_step.add(step.id)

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
    content: str = Field(..., min_length=1)
    rating: int | None = Field(default=None, ge=1, le=5)
    cooked_at: str | None = None
    target_type: Literal["recipe", "ingredient", "step"] = "recipe"
    target_id: str | None = None


class NoteUpdate(BaseModel):
    content: str | None = Field(default=None, min_length=1)
    rating: int | None = Field(default=None, ge=1, le=5)
    cooked_at: str | None = None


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


class RecipeCreate(BaseModel):
    source_url: str | None = None
    source_type: Literal["paste", "url", "manual"] = "paste"
    source_raw: str = ""
    label: str = ""
    data: RecipeData


class RecipeUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1)
    description: str | None = None
    source_url: str | None = None


class RecipeListItemOut(BaseModel):
    id: str
    title: str
    description: str
    source_type: str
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
    text: str = ""
    url: str = ""


class IngestParseResponse(BaseModel):
    source_type: Literal["paste", "url"]
    source_url: str | None = None
    source_raw: str
    extraction_method: str
    data: RecipeData


class DraftVersionRequest(BaseModel):
    base_version_id: str | None = None
    instruction: str = ""
    include_notes: bool = True
    include_chat: bool = True


class DraftVersionResponse(BaseModel):
    base_version_id: str
    base_version_number: int
    proposed_data: RecipeData
    change_summary: str
    diff: RecipeDiff


class MiseEnPlaceGenerateRequest(BaseModel):
    version_id: str | None = None


class MiseEnPlaceGenerateResponse(BaseModel):
    prep_tasks: list[PrepTaskItem]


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
    message: str = Field(..., min_length=1)
    version_id: str | None = None


class SettingsOut(BaseModel):
    ollama_base_url: str
    ollama_model: str
    database_path: str
    env_defaults: dict[str, str]


class SettingsUpdate(BaseModel):
    ollama_base_url: str | None = None
    ollama_model: str | None = None
