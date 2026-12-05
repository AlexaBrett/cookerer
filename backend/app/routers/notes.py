from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import Note, Recipe, RecipeVersion, utcnow
from app.schemas import NoteCreate, NoteOut, NoteUpdate

router = APIRouter(tags=["notes"])


@router.get("/recipes/{recipe_id}/notes", response_model=list[NoteOut])
def list_notes(recipe_id: str, version_id: str | None = None, db: Session = Depends(get_db)):
    recipe = db.get(Recipe, recipe_id)
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found.")

    versions = db.query(RecipeVersion).filter(RecipeVersion.recipe_id == recipe_id).all()
    ver_num_map = {v.id: v.version_number for v in versions}

    if version_id is not None and version_id not in ver_num_map:
        raise HTTPException(status_code=404, detail="Recipe version not found.")

    query = db.query(Note).filter(Note.recipe_id == recipe_id)
    if version_id:
        query = query.filter(Note.version_id == version_id)
    notes = query.order_by(Note.created_at.desc()).all()

    return [
        NoteOut(
            id=n.id,
            recipe_id=n.recipe_id,
            version_id=n.version_id,
            version_number=ver_num_map.get(n.version_id),
            content=n.content,
            rating=n.rating,
            cooked_at=n.cooked_at,
            target_type=n.target_type,
            target_id=n.target_id,
            created_at=n.created_at,
        )
        for n in notes
    ]


@router.post("/recipes/{recipe_id}/notes", response_model=NoteOut, status_code=201)
def create_note(recipe_id: str, payload: NoteCreate, db: Session = Depends(get_db)):
    recipe = db.get(Recipe, recipe_id)
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found.")
    version = db.get(RecipeVersion, payload.version_id)
    if not version or version.recipe_id != recipe.id:
        raise HTTPException(status_code=404, detail="Target recipe version not found.")

    note = Note(
        recipe_id=recipe.id,
        version_id=version.id,
        content=payload.content.strip(),
        rating=payload.rating,
        cooked_at=payload.cooked_at.strip() if payload.cooked_at else None,
        target_type=payload.target_type,
        target_id=payload.target_id,
    )
    db.add(note)
    recipe.updated_at = utcnow()
    db.commit()
    db.refresh(note)

    return NoteOut(
        id=note.id,
        recipe_id=note.recipe_id,
        version_id=note.version_id,
        version_number=version.version_number,
        content=note.content,
        rating=note.rating,
        cooked_at=note.cooked_at,
        target_type=note.target_type,
        target_id=note.target_id,
        created_at=note.created_at,
    )


@router.patch("/notes/{note_id}", response_model=NoteOut)
def update_note(note_id: str, payload: NoteUpdate, db: Session = Depends(get_db)):
    note = db.get(Note, note_id)
    if not note:
        raise HTTPException(status_code=404, detail="Note not found.")

    fields = payload.model_fields_set
    if "content" in fields and payload.content is not None:
        note.content = payload.content.strip()
    if "rating" in fields:
        note.rating = payload.rating
    if "cooked_at" in fields:
        note.cooked_at = payload.cooked_at.strip() if payload.cooked_at else None

    recipe = db.get(Recipe, note.recipe_id)
    if recipe:
        recipe.updated_at = utcnow()

    db.commit()
    db.refresh(note)
    version = db.get(RecipeVersion, note.version_id)

    return NoteOut(
        id=note.id,
        recipe_id=note.recipe_id,
        version_id=note.version_id,
        version_number=version.version_number if version else None,
        content=note.content,
        rating=note.rating,
        cooked_at=note.cooked_at,
        target_type=note.target_type,
        target_id=note.target_id,
        created_at=note.created_at,
    )


@router.delete("/notes/{note_id}", status_code=204)
def delete_note(note_id: str, db: Session = Depends(get_db)):
    note = db.get(Note, note_id)
    if not note:
        raise HTTPException(status_code=404, detail="Note not found.")
    recipe = db.get(Recipe, note.recipe_id)
    if recipe:
        recipe.updated_at = utcnow()
    db.delete(note)
    db.commit()
