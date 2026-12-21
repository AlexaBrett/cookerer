from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import ValidationError
from sqlalchemy import func
from sqlalchemy.orm import Session, load_only

import app.db as db_module
from app.config import settings
from app.db import get_db
from app.models import Note, Recipe, RecipeVersion, utcnow
from app.schemas import (
    RecipeCreate,
    RecipeData,
    RecipeDetailOut,
    RecipeListItemOut,
    RecipeUpdate,
    ThumbnailFetchRequest,
    ensure_item_ids,
)
from app.services import image_store
from app.services.diff_engine import compute_recipe_diff
from app.services.recipe_repo import load_recipe_detail

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/recipes", tags=["recipes"])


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


@router.get("", response_model=list[RecipeListItemOut])
def list_recipes(q: str = "", tag: str = "", db: Session = Depends(get_db)):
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
                id=recipe.id, title=recipe.title, description=recipe.description, source_type=recipe.source_type,
                image_url=image_store.image_url_for(recipe.image_path),
                current_version_id=active.id, current_version_number=active.version_number,
                versions_count=ver_counts.get(recipe.id, 1), notes_count=notes_counts.get(recipe.id, 0),
                latest_rating=latest_ratings.get(recipe.id),
                tags=data.tags, prep_time_minutes=data.prep_time_minutes, cook_time_minutes=data.cook_time_minutes,
                created_at=recipe.created_at, updated_at=recipe.updated_at,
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
        title=normalized.title, description=normalized.description, source_url=payload.source_url,
        source_type=payload.source_type, source_raw=payload.source_raw, image_path=stored_image,
    )
    db.add(recipe)
    db.flush()

    v1 = RecipeVersion(
        recipe_id=recipe.id, version_number=1, label=payload.label.strip() or "Original",
        parent_version_id=None, data_json=normalized.model_dump(), diff_from_parent_json=None,
        change_summary="Initial version",
    )
    db.add(v1)
    db.flush()

    recipe.current_version_id, recipe.updated_at = v1.id, utcnow()
    db.commit()
    return load_recipe_detail(db, recipe.id)


@router.get("/{recipe_id}", response_model=RecipeDetailOut)
def get_recipe(recipe_id: str, version_id: str | None = None, db: Session = Depends(get_db)):
    return load_recipe_detail(db, recipe_id, version_id=version_id)


def _sync_active_version_metadata(db: Session, recipe: Recipe, fields: set[str], payload: RecipeUpdate) -> None:
    """Keep active version's title/description and cached parent/child diffs in sync with PATCH edits."""
    if not (("title" in fields or "description" in fields) and recipe.current_version_id):
        return
    active_ver = db.get(RecipeVersion, recipe.current_version_id)
    if not active_ver or active_ver.recipe_id != recipe.id:
        return
    updated_json = dict(active_ver.data_json)
    if "title" in fields and payload.title is not None:
        updated_json["title"] = recipe.title
    if "description" in fields and payload.description is not None:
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


@router.patch("/{recipe_id}", response_model=RecipeDetailOut)
def update_recipe(recipe_id: str, payload: RecipeUpdate, db: Session = Depends(get_db)):
    if not (recipe := db.get(Recipe, recipe_id)):
        raise HTTPException(status_code=404, detail="Recipe not found.")
    fields = payload.model_fields_set
    if "title" in fields and payload.title is not None:
        recipe.title = payload.title.strip()
    if "description" in fields and payload.description is not None:
        recipe.description = payload.description.strip()
    if "source_url" in fields:
        recipe.source_url = payload.source_url
    _sync_active_version_metadata(db, recipe, fields, payload)
    recipe.updated_at = utcnow()
    db.commit()
    return load_recipe_detail(db, recipe.id)


@router.delete("/{recipe_id}", status_code=204)
def delete_recipe(recipe_id: str, db: Session = Depends(get_db)):
    if not (recipe := db.get(Recipe, recipe_id)):
        raise HTTPException(status_code=404, detail="Recipe not found.")
    old_image = recipe.image_path
    db.delete(recipe)
    db.commit()
    _cleanup_unused_image(db, old_image)


def _read_recipe_source_url(recipe_id: str) -> str | None:
    with db_module.db_session() as db:
        if not (recipe := db.get(Recipe, recipe_id)):
            raise HTTPException(status_code=404, detail="Recipe not found.")
        return recipe.source_url


def _save_recipe_thumbnail(recipe_id: str, new_filename: str) -> RecipeDetailOut:
    committed = False
    with db_module.db_session() as db:
        try:
            if not (recipe := db.get(Recipe, recipe_id)):
                image_store.delete_image_file(new_filename)
                raise HTTPException(status_code=404, detail="Recipe not found.")
            old_image = recipe.image_path
            recipe.image_path, recipe.updated_at = new_filename, utcnow()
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


async def _apply_thumbnail(recipe_id: str, acquire: Callable[[], Awaitable[str]]) -> RecipeDetailOut:
    try:
        filename = await acquire()
    except image_store.ImageTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return await asyncio.to_thread(_save_recipe_thumbnail, recipe_id, filename)


@router.post("/{recipe_id}/thumbnail/fetch", response_model=RecipeDetailOut)
async def fetch_recipe_thumbnail(recipe_id: str, payload: ThumbnailFetchRequest):
    existing_url = await asyncio.to_thread(_read_recipe_source_url, recipe_id)
    if not (target_url := (payload.source_url or existing_url or "").strip()):
        raise HTTPException(status_code=400, detail="This recipe has no source URL to fetch a photo from.")
    return await _apply_thumbnail(
        recipe_id, lambda: image_store.fetch_and_store_thumbnail_from_url(target_url, cookies_path=settings.ytdlp_cookies_path)
    )


@router.post("/{recipe_id}/thumbnail/upload", response_model=RecipeDetailOut)
async def upload_recipe_thumbnail(recipe_id: str, request: Request):
    await asyncio.to_thread(_read_recipe_source_url, recipe_id)

    async def _store() -> str:
        return await image_store.store_image_bytes(await image_store.read_limited_upload_bytes(request))

    return await _apply_thumbnail(recipe_id, _store)


@router.delete("/{recipe_id}/thumbnail", response_model=RecipeDetailOut)
def delete_recipe_thumbnail(recipe_id: str, db: Session = Depends(get_db)):
    if not (recipe := db.get(Recipe, recipe_id)):
        raise HTTPException(status_code=404, detail="Recipe not found.")
    old_image = recipe.image_path
    recipe.image_path, recipe.updated_at = None, utcnow()
    db.commit()
    _cleanup_unused_image(db, old_image)
    return load_recipe_detail(db, recipe.id)
