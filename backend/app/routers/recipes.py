from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.orm import Session, selectinload

import app.db as db_module
from app.config import settings
from app.db import get_db
from app.models import Note, Recipe, RecipeVersion, utcnow
from app.schemas import (
    NoteOut,
    RecipeCreate,
    RecipeData,
    RecipeDetailOut,
    RecipeDiff,
    RecipeListItemOut,
    RecipeUpdate,
    ThumbnailFetchRequest,
    VersionDetailOut,
    VersionSummaryOut,
    ensure_item_ids,
)
from app.services import image_store
from app.services.diff_engine import compute_recipe_diff

router = APIRouter(prefix="/recipes", tags=["recipes"])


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
    opts = [selectinload(Recipe.versions)]
    if include_notes:
        opts.append(selectinload(Recipe.notes))
    recipe = db.query(Recipe).options(*opts).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found.")
    versions = sorted(recipe.versions, key=lambda v: v.version_number)
    if not versions:
        raise HTTPException(status_code=empty_status, detail="Recipe has no versions.")

    by_id = {v.id: v for v in versions}
    if version_id is not None:
        selected = by_id.get(version_id)
        if not selected:
            raise HTTPException(status_code=404, detail=missing_version_detail)
    else:
        selected = by_id.get(recipe.current_version_id or "") or versions[-1]
    return recipe, versions, selected


def build_version_summary(ver: RecipeVersion, notes_count: int = 0) -> VersionSummaryOut:
    diff_stats = (ver.diff_from_parent_json or {}).get("stats") or {}
    return VersionSummaryOut(
        id=ver.id,
        recipe_id=ver.recipe_id,
        version_number=ver.version_number,
        label=ver.label,
        parent_version_id=ver.parent_version_id,
        change_summary=ver.change_summary,
        diff_stats=diff_stats,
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


def build_note_out(note: Note, version_number_map: dict[str, int]) -> NoteOut:
    return NoteOut(
        id=note.id,
        recipe_id=note.recipe_id,
        version_id=note.version_id,
        version_number=version_number_map.get(note.version_id),
        content=note.content,
        rating=note.rating,
        cooked_at=note.cooked_at,
        target_type=note.target_type,
        target_id=note.target_id,
        created_at=note.created_at,
    )


def load_recipe_detail(db: Session, recipe_id: str, version_id: str | None = None) -> RecipeDetailOut:
    recipe, versions, active_ver = load_recipe_and_version(
        db, recipe_id, version_id, include_notes=True, empty_status=500
    )
    version_by_id = {v.id: v for v in versions}
    version_num_map = {v.id: v.version_number for v in versions}
    notes_count_by_ver: dict[str, int] = {}
    for n in recipe.notes:
        notes_count_by_ver[n.version_id] = notes_count_by_ver.get(n.version_id, 0) + 1

    return RecipeDetailOut(
        id=recipe.id,
        title=recipe.title,
        description=recipe.description,
        source_url=recipe.source_url,
        source_type=recipe.source_type,
        source_raw=recipe.source_raw,
        image_url=image_store.image_url_for(recipe.image_path),
        current_version_id=recipe.current_version_id if recipe.current_version_id in version_by_id else versions[-1].id,
        active_version=build_version_detail(active_ver),
        versions=[build_version_summary(v, notes_count_by_ver.get(v.id, 0)) for v in versions],
        notes=[build_note_out(n, version_num_map) for n in recipe.notes],
        created_at=recipe.created_at,
        updated_at=recipe.updated_at,
    )


@router.get("", response_model=list[RecipeListItemOut])
def list_recipes(q: str = "", tag: str = "", db: Session = Depends(get_db)):
    recipes = (
        db.query(Recipe)
        .options(selectinload(Recipe.versions), selectinload(Recipe.notes))
        .order_by(Recipe.updated_at.desc())
        .all()
    )
    q_norm, tag_norm = q.strip().lower(), tag.strip().lower()
    results: list[RecipeListItemOut] = []

    for recipe in recipes:
        versions = sorted(recipe.versions, key=lambda v: v.version_number)
        if not versions:
            continue
        active = next((v for v in versions if v.id == recipe.current_version_id), versions[-1])
        data = RecipeData.model_validate(active.data_json)
        if tag_norm and tag_norm not in data.tags:
            continue
        if q_norm:
            haystack = " ".join(
                [recipe.title, recipe.description, " ".join(data.tags), " ".join(i.item for i in data.ingredients)]
            ).lower()
            if q_norm not in haystack:
                continue

        latest_rating = next((n.rating for n in recipe.notes if n.rating is not None), None)
        results.append(
            RecipeListItemOut(
                id=recipe.id,
                title=recipe.title,
                description=recipe.description,
                source_type=recipe.source_type,
                image_url=image_store.image_url_for(recipe.image_path),
                current_version_id=active.id,
                current_version_number=active.version_number,
                versions_count=len(versions),
                notes_count=len(recipe.notes),
                latest_rating=latest_rating,
                tags=data.tags,
                prep_time_minutes=data.prep_time_minutes,
                cook_time_minutes=data.cook_time_minutes,
                created_at=recipe.created_at,
                updated_at=recipe.updated_at,
            )
        )
    return results


def _cleanup_unused_image(db: Session, filename: str | None) -> None:
    if filename and image_store.is_safe_image_filename(filename):
        if db.query(Recipe.id).filter(Recipe.image_path == filename).first() is None:
            image_store.delete_image_file(filename)


@router.post("", response_model=RecipeDetailOut, status_code=201)
def create_recipe(payload: RecipeCreate, db: Session = Depends(get_db)):
    normalized = ensure_item_ids(payload.data)
    stored_image = (
        payload.image_filename
        if payload.image_filename and image_store.resolve_image_file(payload.image_filename) is not None
        else None
    )
    recipe = Recipe(
        title=normalized.title,
        description=normalized.description,
        source_url=payload.source_url,
        source_type=payload.source_type,
        source_raw=payload.source_raw,
        image_path=stored_image,
    )
    db.add(recipe)
    db.flush()

    v1 = RecipeVersion(
        recipe_id=recipe.id,
        version_number=1,
        label=payload.label.strip() or "Original",
        parent_version_id=None,
        data_json=normalized.model_dump(),
        diff_from_parent_json=None,
        change_summary="Initial version",
    )
    db.add(v1)
    db.flush()

    recipe.current_version_id = v1.id
    recipe.updated_at = utcnow()
    db.commit()
    return load_recipe_detail(db, recipe.id)


@router.get("/{recipe_id}", response_model=RecipeDetailOut)
def get_recipe(recipe_id: str, version_id: str | None = None, db: Session = Depends(get_db)):
    return load_recipe_detail(db, recipe_id, version_id=version_id)


@router.patch("/{recipe_id}", response_model=RecipeDetailOut)
def update_recipe(recipe_id: str, payload: RecipeUpdate, db: Session = Depends(get_db)):
    recipe = db.get(Recipe, recipe_id)
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found.")
    fields = payload.model_fields_set
    if "title" in fields and payload.title is not None:
        recipe.title = payload.title.strip()
    if "description" in fields and payload.description is not None:
        recipe.description = payload.description.strip()
    if "source_url" in fields:
        recipe.source_url = payload.source_url

    # Keep active version's title/description and cached diffs in sync with PATCH edits
    if ("title" in fields or "description" in fields) and recipe.current_version_id:
        active_ver = db.get(RecipeVersion, recipe.current_version_id)
        if active_ver and active_ver.recipe_id == recipe.id:
            updated_json = dict(active_ver.data_json)
            if "title" in fields and payload.title is not None:
                updated_json["title"] = recipe.title
            if "description" in fields and payload.description is not None:
                updated_json["description"] = recipe.description
            active_ver.data_json = updated_json
            updated_data = RecipeData.model_validate(updated_json)

            if active_ver.parent_version_id:
                parent_ver = db.get(RecipeVersion, active_ver.parent_version_id)
                if parent_ver and parent_ver.recipe_id == recipe.id:
                    active_ver.diff_from_parent_json = compute_recipe_diff(
                        RecipeData.model_validate(parent_ver.data_json), updated_data
                    ).model_dump()

            children = (
                db.query(RecipeVersion)
                .filter(RecipeVersion.recipe_id == recipe.id, RecipeVersion.parent_version_id == active_ver.id)
                .all()
            )
            for child in children:
                child.diff_from_parent_json = compute_recipe_diff(
                    updated_data, RecipeData.model_validate(child.data_json)
                ).model_dump()

    recipe.updated_at = utcnow()
    db.commit()
    return load_recipe_detail(db, recipe.id)


@router.delete("/{recipe_id}", status_code=204)
def delete_recipe(recipe_id: str, db: Session = Depends(get_db)):
    recipe = db.get(Recipe, recipe_id)
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found.")
    old_image = recipe.image_path
    db.delete(recipe)
    db.commit()
    _cleanup_unused_image(db, old_image)


def _read_recipe_source_url(recipe_id: str) -> str | None:
    with db_module.db_session() as db:
        recipe = db.get(Recipe, recipe_id)
        if not recipe:
            raise HTTPException(status_code=404, detail="Recipe not found.")
        return recipe.source_url


def _save_recipe_thumbnail(recipe_id: str, new_filename: str) -> RecipeDetailOut:
    committed = False
    with db_module.db_session() as db:
        try:
            recipe = db.get(Recipe, recipe_id)
            if not recipe:
                image_store.delete_image_file(new_filename)
                raise HTTPException(status_code=404, detail="Recipe not found.")
            old_image = recipe.image_path
            recipe.image_path = new_filename
            recipe.updated_at = utcnow()
            db.commit()
            committed = True
            if old_image and old_image != new_filename:
                _cleanup_unused_image(db, old_image)
            return load_recipe_detail(db, recipe.id)
        except BaseException:
            if not committed:
                db.rollback()
                image_store.delete_image_file(new_filename)
            raise


@router.post("/{recipe_id}/thumbnail/fetch", response_model=RecipeDetailOut)
async def fetch_recipe_thumbnail(recipe_id: str, payload: ThumbnailFetchRequest):
    existing_source_url = await asyncio.to_thread(_read_recipe_source_url, recipe_id)
    target_url = (payload.source_url or existing_source_url or "").strip()
    if not target_url:
        raise HTTPException(status_code=400, detail="This recipe has no source URL to fetch a photo from.")
    try:
        filename = await image_store.fetch_and_store_thumbnail_from_url(
            target_url, cookies_path=settings.ytdlp_cookies_path
        )
    except image_store.ImageTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return await asyncio.to_thread(_save_recipe_thumbnail, recipe_id, filename)


@router.post("/{recipe_id}/thumbnail/upload", response_model=RecipeDetailOut)
async def upload_recipe_thumbnail(recipe_id: str, request: Request):
    await asyncio.to_thread(_read_recipe_source_url, recipe_id)
    try:
        raw_bytes = await image_store.read_limited_upload_bytes(request)
        filename = await image_store.store_image_bytes(raw_bytes)
    except image_store.ImageTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return await asyncio.to_thread(_save_recipe_thumbnail, recipe_id, filename)


@router.delete("/{recipe_id}/thumbnail", response_model=RecipeDetailOut)
def delete_recipe_thumbnail(recipe_id: str, db: Session = Depends(get_db)):
    recipe = db.get(Recipe, recipe_id)
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found.")
    old_image = recipe.image_path
    recipe.image_path = None
    recipe.updated_at = utcnow()
    db.commit()
    _cleanup_unused_image(db, old_image)
    return load_recipe_detail(db, recipe.id)
