"""Shared recipe/version/note DB loaders, list aggregation, metadata sync, and serializers."""

from __future__ import annotations

import logging
from collections import Counter

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import func
from sqlalchemy.orm import Session, load_only, selectinload

from app.models import Note, Recipe, RecipeVersion, utcnow
from app.schemas import (
    NoteOut,
    RecipeData,
    RecipeDetailOut,
    RecipeDiff,
    RecipeListItemOut,
    RecipeUpdate,
    VersionDeleteOut,
    VersionDetailOut,
    VersionSummaryOut,
)
from app.services import image_store
from app.services.diff_engine import compute_recipe_diff

logger = logging.getLogger(__name__)


def count_notes_by_version(notes: list[Note]) -> dict[str, int]:
    return dict(Counter(n.version_id for n in notes))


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
    diff_obj: RecipeDiff | None = None
    if ver.diff_from_parent_json:
        try:
            diff_obj = RecipeDiff.model_validate(ver.diff_from_parent_json)
        except ValidationError:
            logger.warning("Ignoring invalid stored diff_from_parent_json on version %s", ver.id)
    return VersionDetailOut(
        id=ver.id,
        recipe_id=ver.recipe_id,
        version_number=ver.version_number,
        label=ver.label,
        parent_version_id=ver.parent_version_id,
        data=RecipeData.model_validate(ver.data_json),
        diff_from_parent=diff_obj,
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
    notes_count = count_notes_by_version(recipe.notes)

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


def _load_recipe_list_meta(db: Session, recipes: list[Recipe]):
    """Load only counts, latest ratings, and active version payloads (never historical blobs or diffs)."""
    ver_meta = (
        db.query(RecipeVersion.recipe_id, RecipeVersion.id, RecipeVersion.version_number)
        .order_by(RecipeVersion.version_number.asc())
        .all()
    )
    ver_counts: dict[str, int] = {}
    ver_ids_by_recipe: dict[str, set[str]] = {}
    latest_ver_id: dict[str, str] = {}
    for rid, vid, _vnum in ver_meta:
        ver_counts[rid] = ver_counts.get(rid, 0) + 1
        ver_ids_by_recipe.setdefault(rid, set()).add(vid)
        latest_ver_id[rid] = vid

    active_id_by_recipe = {
        r.id: (
            r.current_version_id
            if (r.current_version_id and r.current_version_id in ver_ids_by_recipe.get(r.id, set()))
            else latest_ver_id[r.id]
        )
        for r in recipes
        if r.id in latest_ver_id
    }
    active_by_id = (
        {
            v.id: v
            for v in db.query(RecipeVersion)
            .options(load_only(RecipeVersion.id, RecipeVersion.version_number, RecipeVersion.data_json))
            .filter(RecipeVersion.id.in_(list(active_id_by_recipe.values())))
            .all()
        }
        if active_id_by_recipe
        else {}
    )
    active_by_recipe = {rid: active_by_id[vid] for rid, vid in active_id_by_recipe.items() if vid in active_by_id}
    notes_counts = dict(db.query(Note.recipe_id, func.count(Note.id)).group_by(Note.recipe_id).all())
    latest_ratings: dict[str, int] = {}
    for rid, rating in (
        db.query(Note.recipe_id, Note.rating)
        .filter(Note.rating.is_not(None))
        .order_by(Note.created_at.desc(), Note.id.desc())
        .all()
    ):
        latest_ratings.setdefault(rid, rating)
    return ver_counts, active_by_recipe, notes_counts, latest_ratings


def _safe_recipe_data(recipe: Recipe, active: RecipeVersion) -> RecipeData:
    try:
        return RecipeData.model_validate(active.data_json)
    except ValidationError:
        logger.warning("Corrupt recipe data_json on recipe %s version %s; falling back to minimal metadata.", recipe.id, active.id)
        return RecipeData(title=(recipe.title or "").strip() or "Untitled Recipe", description=recipe.description or "")


def list_recipe_summaries(db: Session, q: str = "", tag: str = "") -> list[RecipeListItemOut]:
    recipes = db.query(Recipe).order_by(Recipe.updated_at.desc()).all()
    if not recipes:
        return []
    ver_counts, active_by_recipe, notes_counts, latest_ratings = _load_recipe_list_meta(db, recipes)
    q_norm, tag_norm = q.strip().lower(), tag.strip().lower()
    results: list[RecipeListItemOut] = []

    for recipe in recipes:
        if not (active := active_by_recipe.get(recipe.id)):
            continue
        data = _safe_recipe_data(recipe, active)
        if tag_norm and tag_norm not in data.tags:
            continue
        if q_norm:
            haystack = " ".join(
                [recipe.title, recipe.description, " ".join(data.tags), " ".join(i.item for i in data.ingredients)]
            ).lower()
            if q_norm not in haystack:
                continue
        results.append(
            RecipeListItemOut(
                id=recipe.id,
                title=recipe.title,
                description=recipe.description,
                source_type=recipe.source_type,
                image_url=image_store.image_url_for(recipe.image_path),
                current_version_id=active.id,
                current_version_number=active.version_number,
                versions_count=ver_counts.get(recipe.id, 1),
                notes_count=notes_counts.get(recipe.id, 0),
                latest_rating=latest_ratings.get(recipe.id),
                tags=data.tags,
                prep_time_minutes=data.prep_time_minutes,
                cook_time_minutes=data.cook_time_minutes,
                created_at=recipe.created_at,
                updated_at=recipe.updated_at,
            )
        )
    return results


def sync_active_version_metadata(db: Session, recipe: Recipe, fields: set[str], payload: RecipeUpdate) -> None:
    """Keep active version's title/description and cached parent/child diffs in sync with PATCH edits."""
    has_title = "title" in fields and payload.title is not None
    has_desc = "description" in fields and payload.description is not None
    if not ((has_title or has_desc) and recipe.current_version_id):
        return
    active_ver = db.get(RecipeVersion, recipe.current_version_id)
    if not active_ver or active_ver.recipe_id != recipe.id:
        return
    updated_json = dict(active_ver.data_json)
    if has_title:
        updated_json["title"] = recipe.title
    if has_desc:
        updated_json["description"] = recipe.description
    active_ver.data_json = updated_json
    updated_data = RecipeData.model_validate(updated_json)

    if active_ver.parent_version_id and (parent := db.get(RecipeVersion, active_ver.parent_version_id)):
        if parent.recipe_id == recipe.id:
            active_ver.diff_from_parent_json = compute_recipe_diff(
                RecipeData.model_validate(parent.data_json), updated_data
            ).model_dump()

    for child in db.query(RecipeVersion).filter(
        RecipeVersion.recipe_id == recipe.id, RecipeVersion.parent_version_id == active_ver.id
    ).all():
        child.diff_from_parent_json = compute_recipe_diff(
            updated_data, RecipeData.model_validate(child.data_json)
        ).model_dump()


def _relink_children_after_delete(
    remaining: list[RecipeVersion], target_id: str, grandparent: RecipeVersion | None
) -> None:
    grandparent_data = RecipeData.model_validate(grandparent.data_json) if grandparent else None
    for child in remaining:
        if child.parent_version_id != target_id:
            continue
        child.parent_version_id = grandparent.id if grandparent else None
        child.diff_from_parent_json = (
            compute_recipe_diff(grandparent_data, RecipeData.model_validate(child.data_json)).model_dump()
            if grandparent_data is not None
            else None
        )


def delete_version_and_relink(db: Session, recipe_id: str, version_id: str) -> VersionDeleteOut:
    """Atomically lock the recipe, delete a non-final version, and relink child diffs."""
    if not version_id.strip():
        raise HTTPException(status_code=404, detail="Recipe version not found.")
    locked = db.query(Recipe).filter(Recipe.id == recipe_id).update({Recipe.updated_at: utcnow()}, synchronize_session=False)
    if not locked:
        raise HTTPException(status_code=404, detail="Recipe not found.")
    try:
        recipe, versions, target = load_recipe_and_version(db, recipe_id, version_id)
        if len(versions) <= 1:
            raise HTTPException(status_code=400, detail="Cannot delete the only version of a recipe. Delete the recipe instead.")
    except HTTPException:
        db.rollback()
        raise

    by_id = {v.id: v for v in versions}
    remaining = [v for v in versions if v.id != target.id]
    grandparent = by_id.get(target.parent_version_id) if target.parent_version_id else None
    _relink_children_after_delete(remaining, target.id, grandparent)

    if recipe.current_version_id == target.id or recipe.current_version_id not in {v.id for v in remaining}:
        fallback = grandparent if grandparent is not None else remaining[-1]
        fb_data = RecipeData.model_validate(fallback.data_json)
        recipe.current_version_id, recipe.title, recipe.description = fallback.id, fb_data.title, fb_data.description

    recipe.updated_at = utcnow()
    db.flush()
    db.delete(target)
    db.commit()
    return VersionDeleteOut(deleted_version_id=target.id, current_version_id=recipe.current_version_id)
