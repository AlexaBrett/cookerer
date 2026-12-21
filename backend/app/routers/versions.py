from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.db import get_db
from app.models import Note, Recipe, RecipeVersion, utcnow
from app.schemas import (
    CompareVersionsOut,
    DiffPreviewRequest,
    DiffPreviewResponse,
    DraftVersionRequest,
    DraftVersionResponse,
    RecipeData,
    VersionCreate,
    VersionDeleteOut,
    VersionDetailOut,
    VersionSummaryOut,
    ensure_item_ids,
)
from app.services import version_drafter
from app.services.diff_engine import compute_recipe_diff, format_diff_for_llm
from app.services.recipe_repo import build_version_detail, build_version_summary, load_recipe_and_version

router = APIRouter(prefix="/recipes/{recipe_id}", tags=["versions"])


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


@router.get("/versions", response_model=list[VersionSummaryOut])
def list_versions(recipe_id: str, db: Session = Depends(get_db)):
    recipe = (
        db.query(Recipe)
        .options(selectinload(Recipe.versions), selectinload(Recipe.notes))
        .filter(Recipe.id == recipe_id)
        .first()
    )
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found.")
    notes_count: dict[str, int] = {}
    for n in recipe.notes:
        notes_count[n.version_id] = notes_count.get(n.version_id, 0) + 1
    return [build_version_summary(v, notes_count.get(v.id, 0)) for v in sorted(recipe.versions, key=lambda v: v.version_number)]


@router.post("/versions", response_model=VersionDetailOut, status_code=201)
def create_version(recipe_id: str, payload: VersionCreate, db: Session = Depends(get_db)):
    recipe, versions, parent = load_recipe_and_version(
        db, recipe_id, payload.parent_version_id or None, missing_version_detail="Parent version not found."
    )
    parent_data = RecipeData.model_validate(parent.data_json)
    new_data = ensure_item_ids(payload.data)
    new_version = RecipeVersion(
        recipe_id=recipe.id,
        version_number=versions[-1].version_number + 1,
        label=payload.label.strip(),
        parent_version_id=parent.id,
        data_json=new_data.model_dump(),
        diff_from_parent_json=compute_recipe_diff(parent_data, new_data).model_dump(),
        change_summary=payload.change_summary.strip(),
    )
    db.add(new_version)
    try:
        db.flush()
        if payload.set_as_current:
            recipe.current_version_id, recipe.title, recipe.description = new_version.id, new_data.title, new_data.description
        recipe.updated_at = utcnow()
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="A version was created concurrently. Refresh and try saving again.") from exc
    db.refresh(new_version)
    return build_version_detail(new_version)


@router.get("/versions/{version_id}", response_model=VersionDetailOut)
def get_version(recipe_id: str, version_id: str, db: Session = Depends(get_db)):
    version = db.get(RecipeVersion, version_id)
    if not version or version.recipe_id != recipe_id:
        raise HTTPException(status_code=404, detail="Recipe version not found.")
    return build_version_detail(version)


@router.post("/versions/{version_id}/activate", response_model=VersionDetailOut)
def activate_version(recipe_id: str, version_id: str, db: Session = Depends(get_db)):
    if not version_id.strip():
        raise HTTPException(status_code=404, detail="Recipe version not found.")
    recipe, _, version = load_recipe_and_version(db, recipe_id, version_id)
    data = RecipeData.model_validate(version.data_json)
    recipe.current_version_id, recipe.title, recipe.description, recipe.updated_at = (
        version.id, data.title, data.description, utcnow()
    )
    db.commit()
    return build_version_detail(version)


@router.delete("/versions/{version_id}", response_model=VersionDeleteOut)
def delete_version(recipe_id: str, version_id: str, db: Session = Depends(get_db)):
    if not version_id.strip():
        raise HTTPException(status_code=404, detail="Recipe version not found.")
    locked = db.query(Recipe).filter(Recipe.id == recipe_id).update({Recipe.updated_at: utcnow()}, synchronize_session=False)
    if not locked:
        raise HTTPException(status_code=404, detail="Recipe not found.")
    recipe, versions, target = load_recipe_and_version(db, recipe_id, version_id)
    if len(versions) <= 1:
        db.rollback()
        raise HTTPException(status_code=400, detail="Cannot delete the only version of a recipe. Delete the recipe instead.")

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
    return VersionDeleteOut(deleted_version_id=version_id, current_version_id=recipe.current_version_id)


@router.get("/compare", response_model=CompareVersionsOut)
def compare_versions(
    recipe_id: str,
    from_version_id: str = Query(..., alias="from"),
    to_version_id: str = Query(..., alias="to"),
    db: Session = Depends(get_db),
):
    from_ver, to_ver = db.get(RecipeVersion, from_version_id), db.get(RecipeVersion, to_version_id)
    if not from_ver or from_ver.recipe_id != recipe_id:
        raise HTTPException(status_code=404, detail="Source version not found.")
    if not to_ver or to_ver.recipe_id != recipe_id:
        raise HTTPException(status_code=404, detail="Target version not found.")

    notes_counts = dict(
        db.query(Note.version_id, func.count(Note.id))
        .filter(Note.version_id.in_([from_ver.id, to_ver.id]))
        .group_by(Note.version_id)
        .all()
    )
    diff = compute_recipe_diff(RecipeData.model_validate(from_ver.data_json), RecipeData.model_validate(to_ver.data_json))
    return CompareVersionsOut(
        from_version=build_version_summary(from_ver, notes_counts.get(from_ver.id, 0)),
        to_version=build_version_summary(to_ver, notes_counts.get(to_ver.id, 0)),
        diff=diff,
        summary_text=format_diff_for_llm(
            diff,
            from_label=f"v{from_ver.version_number}",
            to_label=f"v{to_ver.version_number}",
            change_summary=to_ver.change_summary if to_ver.parent_version_id == from_ver.id else "",
        ),
    )


@router.post("/versions/diff-preview", response_model=DiffPreviewResponse)
def preview_version_diff(recipe_id: str, payload: DiffPreviewRequest, db: Session = Depends(get_db)):
    """Compute a stateless structured diff between a saved base version and an unsaved draft."""
    _, _, base_ver = load_recipe_and_version(
        db, recipe_id, payload.base_version_id or None, missing_version_detail="Base version not found."
    )
    diff = compute_recipe_diff(RecipeData.model_validate(base_ver.data_json), ensure_item_ids(payload.proposed_data))
    return DiffPreviewResponse(base_version_id=base_ver.id, base_version_number=base_ver.version_number, diff=diff)


@router.post("/versions/draft", response_model=DraftVersionResponse)
async def draft_next_version(recipe_id: str, payload: DraftVersionRequest):
    """Ask the active LLM to propose v(N+1) from cook notes/chat/instructions."""
    return await version_drafter.draft_version(recipe_id, payload)
