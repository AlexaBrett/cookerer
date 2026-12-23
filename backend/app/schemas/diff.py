from __future__ import annotations

from typing import Any, Generic, Literal, TypedDict, TypeVar

from pydantic import BaseModel, Field

from .recipe import IngredientItem, PrepTaskItem, StepItem


class FieldChange(BaseModel):
    field: str
    before: Any
    after: Any


class TagDiff(BaseModel):
    added: list[str] = Field(default_factory=list)
    removed: list[str] = Field(default_factory=list)


_T = TypeVar("_T")
_ItemT = TypeVar("_ItemT")
_ModT = TypeVar("_ModT")


class ValueChange(TypedDict, Generic[_T]):
    before: _T
    after: _T


class AddedRemovedDiff(TypedDict):
    added: list[str]
    removed: list[str]


class ListDiff(BaseModel, Generic[_ItemT, _ModT]):
    added: list[_ItemT] = Field(default_factory=list)
    removed: list[_ItemT] = Field(default_factory=list)
    modified: list[_ModT] = Field(default_factory=list)
    reordered: bool = False


class IngredientModification(BaseModel):
    id: str
    before: IngredientItem
    after: IngredientItem
    changes: dict[str, ValueChange[str]]


class TextDiffToken(BaseModel):
    op: Literal["equal", "delete", "insert"]
    text: str


class PrepTaskModification(BaseModel):
    id: str
    before: PrepTaskItem
    after: PrepTaskItem
    tokens: list[TextDiffToken] = Field(default_factory=list)
    ingredient_ids_changed: AddedRemovedDiff | None = None
    bowl_changed: ValueChange[str] | None = None
    bowl_color_changed: ValueChange[str] | None = None
    schedule_changed: ValueChange[str] | None = None


class StepModification(BaseModel):
    id: str
    before_index: int
    after_index: int
    before: StepItem
    after: StepItem
    tokens: list[TextDiffToken] = Field(default_factory=list)
    timer_changed: ValueChange[int | None] | None = None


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
