"""Shared recipe/version/note DB loaders and response serializers."""

from __future__ import annotations

from fastapi import HTTPException
from sqlalchemy.orm import Session, selectinload

from app.models import Note, Recipe, RecipeVersion
from app.schemas import (
    NoteOut,
    RecipeData,
    RecipeDetailOut,
    RecipeDiff,
    VersionDetailOut,
    VersionSummaryOut,
)
from app.services import image_store


def load_recipe_and_version(
    db: Session,
    recipe_id: str,
    version_id: str | None = None,
    *,
    include_notes: bool = False,
    empty_status: int = 400,
    missing_version_detail: str = "Recipe version not found.",
) -> tuple[Recipe, list[RecipeVersion], RecipeVersion]:
    """Load a recipe, its sorted versions, and the requested (or active/latest) version."""
    opts = [selectinload(Recipe.versions), *([selectinload(Recipe.notes)] if include_notes else [])]
    recipe = db.query(Recipe).options(*opts).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found.")
    versions = sorted(recipe.versions, key=lambda v: v.version_number)
    if not versions:
        raise HTTPException(status_code=empty_status, detail="Recipe has no versions.")

    by_id = {v.id: v for v in versions}
    clean_vid = (version_id or "").strip() or None
    if clean_vid is not None:
        if not (selected := by_id.get(clean_vid)):
            raise HTTPException(status_code=404, detail=missing_version_detail)
    else:
        selected = by_id.get(recipe.current_version_id or "") or versions[-1]
    return recipe, versions, selected


def build_version_summary(ver: RecipeVersion, notes_count: int = 0) -> VersionSummaryOut:
    return VersionSummaryOut(
        id=ver.id,
        recipe_id=ver.recipe_id,
        version_number=ver.version_number,
        label=ver.label,
        parent_version_id=ver.parent_version_id,
        change_summary=ver.change_summary,
        diff_stats=(ver.diff_from_parent_json or {}).get("stats") or {},
        notes_count=notes_count,
        created_at=ver.created_at,
    )


def build_version_detail(ver: RecipeVersion) -> VersionDetailOut:
    return VersionDetailOut(
        id=ver.id,
        recipe_id=ver.recipe_id,
        version_number=ver.version_number,
        label=ver.label,
        parent_version_id=ver.parent_version_id,
        data=RecipeData.model_validate(ver.data_json),
        diff_from_parent=RecipeDiff.model_validate(ver.diff_from_parent_json) if ver.diff_from_parent_json else None,
        change_summary=ver.change_summary,
        created_at=ver.created_at,
    )


def build_note_out(note: Note, version_number: int | None) -> NoteOut:
    return NoteOut(
        id=note.id,
        recipe_id=note.recipe_id,
        version_id=note.version_id,
        version_number=version_number,
        content=note.content,
        rating=note.rating,
        cooked_at=note.cooked_at,
        target_type=note.target_type,
        target_id=note.target_id,
        created_at=note.created_at,
    )


def load_recipe_detail(db: Session, recipe_id: str, version_id: str | None = None) -> RecipeDetailOut:
    recipe, versions, active_ver = load_recipe_and_version(db, recipe_id, version_id, include_notes=True, empty_status=500)
    version_num_map = {v.id: v.version_number for v in versions}
    notes_count: dict[str, int] = {}
    for n in recipe.notes:
        notes_count[n.version_id] = notes_count.get(n.version_id, 0) + 1

    return RecipeDetailOut(
        id=recipe.id,
        title=recipe.title,
        description=recipe.description,
        source_url=recipe.source_url,
        source_type=recipe.source_type,
        source_raw=recipe.source_raw,
        image_url=image_store.image_url_for(recipe.image_path),
        current_version_id=recipe.current_version_id if recipe.current_version_id in version_num_map else versions[-1].id,
        active_version=build_version_detail(active_ver),
        versions=[build_version_summary(v, notes_count.get(v.id, 0)) for v in versions],
        notes=[build_note_out(n, version_num_map.get(n.version_id)) for n in recipe.notes],
        created_at=recipe.created_at,
        updated_at=recipe.updated_at,
    )
