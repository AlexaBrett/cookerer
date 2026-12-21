from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.orm import Session

import app.db as db_module
from app.config import settings
from app.db import get_db
from app.models import Recipe, RecipeVersion, utcnow
from app.schemas import (
    RecipeCreate,
    RecipeDetailOut,
    RecipeListItemOut,
    RecipeUpdate,
    ThumbnailFetchRequest,
)
from app.services import image_store
from app.services.prep_planner import ensure_item_ids
from app.services.recipe_repo import (
    list_recipe_summaries,
    load_recipe_detail,
    sync_active_version_metadata,
)

router = APIRouter(prefix="/recipes", tags=["recipes"])


def _cleanup_unused_image(db: Session, filename: str | None) -> None:
    if filename and image_store.is_safe_image_filename(filename):
        if db.query(Recipe.id).filter(Recipe.image_path == filename).first() is None:
            image_store.delete_image_file(filename)


@router.get("", response_model=list[RecipeListItemOut])
def list_recipes(q: str = "", tag: str = "", db: Session = Depends(get_db)):
    return list_recipe_summaries(db, q=q, tag=tag)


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

    recipe.current_version_id, recipe.updated_at = v1.id, utcnow()
    db.commit()
    return load_recipe_detail(db, recipe.id)


@router.get("/{recipe_id}", response_model=RecipeDetailOut)
def get_recipe(recipe_id: str, version_id: str | None = None, db: Session = Depends(get_db)):
    return load_recipe_detail(db, recipe_id, version_id=version_id)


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
    sync_active_version_metadata(db, recipe, fields, payload)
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
