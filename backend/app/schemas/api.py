from __future__ import annotations

import math
from datetime import datetime
from typing import Annotated, Any, Generic, Literal, TypeVar

from pydantic import BaseModel, BeforeValidator, Field, field_validator, model_validator

from app.config import LLMProvider

from .common import (
    OptHttpUrl,
    OptStrippedText,
    OptTrimmedStr,
    StrippedText,
    validate_http_url_or_empty,
)
from .diff import RecipeDiff
from .recipe import PrepTaskItem, RecipeData, StepItem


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
    target_id: OptTrimmedStr = Field(default=None, max_length=64)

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
    label: str = Field(default="", max_length=120)
    change_summary: str = Field(default="", max_length=2000)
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
    label: str = Field(default="", max_length=120)
    data: RecipeData


class ThumbnailFetchRequest(BaseModel):
    source_url: OptHttpUrl = None


class ImageUploadOut(BaseModel):
    image_filename: str
    image_url: str


class RecipeUpdate(BaseModel):
    title: OptStrippedText = Field(default=None, min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=4000)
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
    url: Annotated[str, BeforeValidator(validate_http_url_or_empty)] = Field(default="", max_length=2048)
    transcribe_mode: Literal["auto", "always", "never"] = "auto"


class IngestParseResponse(BaseModel):
    source_type: Literal["paste", "url"]
    source_url: str | None = None
    source_raw: str
    extraction_method: str
    image_filename: str | None = None
    image_url: str | None = None
    data: RecipeData
    parity_verified: bool = True
    parity_notes: list[str] = Field(default_factory=list)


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
    parity_verified: bool = True
    parity_notes: list[str] = Field(default_factory=list)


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


def _clamp_timer_int(v: Any, lo: int, hi: int) -> Any:
    if isinstance(v, bool):
        raise ValueError("Timer seconds must be a number, not a boolean.")
    if isinstance(v, int):
        return max(lo, min(hi, v))
    if isinstance(v, float) and math.isfinite(v):
        return max(lo, min(hi, int(v)))
    return v


class ActiveTimerContext(BaseModel):
    label: StrippedText = Field(..., min_length=1, max_length=120)
    remaining_seconds: int = Field(..., ge=0, le=86400)
    total_seconds: int = Field(..., ge=1, le=86400)
    status: Literal["running", "paused", "finished", "ringing"]

    @field_validator("remaining_seconds", mode="before")
    @classmethod
    def _clamp_remaining(cls, v: Any) -> Any:
        return _clamp_timer_int(v, 0, 86400)

    @field_validator("total_seconds", mode="before")
    @classmethod
    def _clamp_total(cls, v: Any) -> Any:
        return _clamp_timer_int(v, 1, 86400)


class CookModeContext(BaseModel):
    stage: Literal["prep", "cook"]
    mode: Literal["prepare_first", "prep_as_you_go", "cookbook_prose"]
    done_prep_count: int = Field(default=0, ge=0, le=500)
    total_prep_count: int = Field(default=0, ge=0, le=500)
    done_steps_count: int = Field(default=0, ge=0, le=200)
    total_steps_count: int = Field(default=0, ge=0, le=200)
    current_step_number: int | None = Field(default=None, ge=1, le=200)
    current_step_text: OptTrimmedStr = Field(default=None, max_length=500)
    active_timers: list[ActiveTimerContext] = Field(default_factory=list, max_length=20)

    @field_validator("current_step_text", mode="before")
    @classmethod
    def _truncate_step_text(cls, v: Any) -> Any:
        if isinstance(v, str):
            trimmed = v.strip()
            return f"{trimmed[:499].rstrip()}…" if len(trimmed) > 500 else trimmed
        return v


class ChatRequest(BaseModel):
    message: StrippedText = Field(..., min_length=1, max_length=8000)
    version_id: str | None = None
    draft_data: RecipeData | None = None
    cook_context: CookModeContext | None = None
    scale_factor: float | None = Field(default=None, ge=0.1, le=20.0)

    @field_validator("scale_factor", mode="before")
    @classmethod
    def _reject_bool_scale(cls, v: Any) -> Any:
        if isinstance(v, bool):
            raise ValueError("scale_factor must be a number, not a boolean.")
        return v


class UpdateChatRequest(ChatRequest):
    history: list[ChatTurn] = Field(default_factory=list, max_length=40)


class LivenessOut(BaseModel):
    status: str = "ok"


class LLMHealthInfo(BaseModel):
    provider: LLMProvider
    target: str
    model: str
    reachable: bool
    models_count: int
    model_available: bool
    error: str | None = None


class HealthOut(BaseModel):
    status: str = "ok"
    llm: LLMHealthInfo


_ModelT = TypeVar("_ModelT")


class OllamaModelInfo(BaseModel):
    name: str
    size: int | None = None
    modified_at: str | None = None
    parameter_size: str | None = None
    quantization_level: str | None = None


class GeminiModelInfo(BaseModel):
    name: str
    display_name: str = ""
    description: str = ""
    input_token_limit: int | None = None
    output_token_limit: int | None = None


class AnthropicModelInfo(BaseModel):
    name: str
    display_name: str = ""


class OpenAIModelInfo(BaseModel):
    name: str
    owned_by: str = ""


class EnvDefaultsOut(BaseModel):
    llm_provider: LLMProvider
    ollama_base_url: str
    ollama_model: str
    gemini_model: str
    openai_base_url: str
    openai_model: str
    anthropic_model: str
    anthropic_thinking_budget: int = 0
    whisper_base_url: str
    whisper_model: str


class OllamaModelsOut(BaseModel):
    base_url: str
    models: list[OllamaModelInfo] = Field(default_factory=list)


class CloudModelsTestOut(BaseModel, Generic[_ModelT]):
    reachable: bool = True
    models: list[_ModelT] = Field(default_factory=list)


class EndpointModelsTestOut(BaseModel):
    base_url: str
    reachable: bool = True
    models: list[OpenAIModelInfo] = Field(default_factory=list)


class WhisperTestOut(BaseModel):
    base_url: str
    reachable: bool = True
    models: list[str] = Field(default_factory=list)


class SettingsOut(BaseModel):
    llm_provider: LLMProvider = "ollama"
    ollama_base_url: str
    ollama_model: str
    gemini_model: str = "gemini-2.5-flash"
    gemini_api_key_set: bool = False
    openai_base_url: str = "https://api.openai.com/v1"
    openai_model: str = "gpt-4o-mini"
    openai_api_key_set: bool = False
    anthropic_model: str = "claude-sonnet-4-5"
    anthropic_api_key_set: bool = False
    anthropic_thinking_budget: int = 0
    whisper_base_url: str = ""
    whisper_model: str = ""
    whisper_api_key_set: bool = False
    cookies_file_present: bool = False
    ytdlp_cookies_path: str = ""
    database_path: str
    env_defaults: EnvDefaultsOut


class SettingsUpdate(BaseModel):
    llm_provider: LLMProvider | None = None
    ollama_base_url: str | None = None
    ollama_model: str | None = None
    gemini_api_key: str | None = None
    gemini_model: str | None = None
    openai_base_url: str | None = None
    openai_api_key: str | None = None
    openai_model: str | None = None
    anthropic_api_key: str | None = None
    anthropic_model: str | None = None
    anthropic_thinking_budget: int | None = None
    whisper_base_url: str | None = None
    whisper_api_key: str | None = None
    whisper_model: str | None = None

    @field_validator("anthropic_thinking_budget", mode="before")
    @classmethod
    def _validate_anthropic_thinking_budget(cls, v: Any) -> Any:
        if v is None:
            return None
        if isinstance(v, bool) or not isinstance(v, int):
            raise ValueError("anthropic_thinking_budget must be an integer (0 to disable, or 1024-32000).")
        if v != 0 and not (1024 <= v <= 32000):
            raise ValueError("anthropic_thinking_budget must be 0 (off) or between 1024 and 32000.")
        return v


class ApiKeyTestRequest(BaseModel):
    api_key: str | None = None


class EndpointTestRequest(BaseModel):
    base_url: str | None = None
    api_key: str | None = None
