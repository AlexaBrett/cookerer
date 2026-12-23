from __future__ import annotations

import asyncio
import re

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

import app.db as db_module
from app.config import get_effective_llm_config
from app.db import get_db
from app.models import ChatMessage, Note, Recipe, RecipeVersion, utcnow
from app.routers.recipes import build_version_detail, build_version_summary, load_recipe_and_version
from app.schemas import (
    CompareVersionsOut,
    DiffPreviewRequest,
    DiffPreviewResponse,
    DraftVersionRequest,
    DraftVersionResponse,
    RecipeData,
    RecipeDiff,
    StrippedText,
    VersionCreate,
    VersionDeleteOut,
    VersionDetailOut,
    VersionSummaryOut,
    ensure_item_ids,
)
from app.services import llm_client, mode_parity
from app.services.context_builder import build_recipe_system_prompt, format_recipe_markdown, strip_chat_action_tags
from app.services.diff_engine import compute_recipe_diff, format_diff_for_llm
from app.services.kitchen_math import compute_verified_kitchen_math
from app.services.prompts import (
    BOWL_STEP_REF_RULE,
    COOKBOOK_PROSE_RULES,
    JIT_PREP_RULES,
    PREP_BOWL_RULES,
    sanitize_recipe_step_bowls,
)

router = APIRouter(prefix="/recipes/{recipe_id}", tags=["versions"])

_MAX_DRAFT_LABEL_LEN = 60
_GENERIC_DRAFT_LABELS = {
    "ai-refined", "ai refined", "ai update", "ai updated", "updated", "update",
    "recipe update", "updated recipe", "new version", "next version", "revised", "improved",
}
_LEADING_VERSION_PREFIX_RE = re.compile(r"^v\d+\s*[-—–:]\s*", re.IGNORECASE)


def _clamp_label(text: str, max_len: int = _MAX_DRAFT_LABEL_LEN) -> str:
    cleaned = re.sub(r"\s+", " ", text).strip()
    if len(cleaned) <= max_len:
        return cleaned
    cut = cleaned[:max_len] if cleaned[max_len] == " " else cleaned[:max_len].rstrip().rsplit(" ", 1)[0]
    return cut.rstrip(" ,;:-—–&(") or cleaned[:max_len]


def _dedupe_names(items: list[str], limit: int = 2) -> list[str]:
    out, seen = [], set()
    for raw in items:
        if (item := raw.strip()) and item.lower() not in seen:
            seen.add(item.lower())
            out.append(item)
            if len(out) == limit:
                break
    return out


def _section_changed(section) -> bool:
    return bool(section.added or section.removed or section.modified or section.reordered)


def _derive_servings_label(meta: dict) -> str:
    if "servings" not in meta or not (after_s := str(meta["servings"].after or "").strip()):
        return ""
    if re.search(r"serv|portion|yield", after_s, re.IGNORECASE):
        inner = _clamp_label(after_s, _MAX_DRAFT_LABEL_LEN - len("Scaled ()"))
        return f"Scaled ({inner})" if inner else "Scaled Recipe"
    return _clamp_label(f"Scaled to {after_s} Servings")


def _derive_ingredient_label(ingredients) -> str:
    mod = _dedupe_names([m.after.item for m in ingredients.modified])
    add = _dedupe_names([i.item for i in ingredients.added])
    rem = _dedupe_names([i.item for i in ingredients.removed])
    if not (mod or add or rem):
        return ""
    if add and not mod and not rem:
        return _clamp_label(f"Added {' & '.join(add).title()}")
    if rem and not mod and not add:
        return _clamp_label(f"Without {' & '.join(rem).title()}")
    if combined := _dedupe_names(mod + add + rem):
        return _clamp_label(f"Tweaked {' & '.join(combined).title()}")
    return ""


def _derive_fallback_label(diff: RecipeDiff) -> str:
    if not diff.has_changes:
        return ""
    meta = {m.field: m for m in diff.metadata}
    if label := (_derive_servings_label(meta) or _derive_ingredient_label(diff.ingredients)):
        return label
    if "cook_time_minutes" in meta or "prep_time_minutes" in meta:
        return "Adjusted Timings"
    if "title" in meta:
        return "Renamed Recipe"
    if _section_changed(diff.steps) or _section_changed(diff.cookbook_steps):
        return "Refined Method"
    if _section_changed(diff.prep_tasks):
        return "Updated Prep Bowls"
    return "Updated Tags" if (diff.tags.added or diff.tags.removed) else "Recipe Adjustments"


def _normalize_draft_label(raw_label: str, diff: RecipeDiff) -> str:
    if not diff.has_changes:
        return ""
    cleaned = re.sub(r"\s+", " ", (raw_label or "")).strip()
    while True:
        prev = cleaned
        cleaned = _LEADING_VERSION_PREFIX_RE.sub("", cleaned.strip("\"'`“”‘’").strip()).strip().rstrip(".!;:,")
        if cleaned == prev:
            break
    cleaned = _clamp_label(cleaned)
    if cleaned and cleaned.lower() not in _GENERIC_DRAFT_LABELS and not re.fullmatch(r"v\d+", cleaned, re.IGNORECASE):
        return cleaned
    return _derive_fallback_label(diff)


class _DraftVersionEnvelope(BaseModel):
    version_label: str = Field(default="")
    change_summary: StrippedText = Field(..., min_length=1)
    proposed_data: RecipeData

    @field_validator("version_label", mode="before")
    @classmethod
    def _coerce_label(cls, v):
        return "" if v is None or isinstance(v, (bool, list, dict)) else str(v).strip()


def _load_draft_context(recipe_id: str, payload: DraftVersionRequest):
    with db_module.db_session() as db:
        recipe, versions, base_ver = load_recipe_and_version(
            db, recipe_id, payload.base_version_id or None, include_notes=True, missing_version_detail="Base version not found."
        )
        system_prompt, _ = build_recipe_system_prompt(
            recipe, versions, recipe.notes if payload.include_notes else [], base_ver
        )
        if payload.chat_history is not None:
            turns, heading = payload.chat_history[-10:], "\n\nRecent update chat discussion:\n"
        elif payload.include_chat:
            turns = list(reversed(
                db.query(ChatMessage)
                .filter(ChatMessage.recipe_id == recipe.id)
                .order_by(ChatMessage.created_at.desc(), ChatMessage.id.desc())
                .limit(10)
                .all()
            ))
            heading = "\n\nRecent chat discussion:\n"
        else:
            turns, heading = [], ""

        lines = [f"{t.role.upper()}: {c}" for t in turns if (c := strip_chat_action_tags(t.content))]
        chat_snippet = (heading + "\n".join(lines)) if lines else ""
        return (
            base_ver.id, base_ver.version_number, RecipeData.model_validate(base_ver.data_json),
            system_prompt, chat_snippet, get_effective_llm_config(db),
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
        recipe_id=recipe.id, version_number=versions[-1].version_number + 1, label=payload.label.strip(),
        parent_version_id=parent.id, data_json=new_data.model_dump(),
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


@router.delete("/versions/{version_id}", response_model=VersionDeleteOut)
def delete_version(recipe_id: str, version_id: str, db: Session = Depends(get_db)):
    if not version_id.strip():
        raise HTTPException(status_code=404, detail="Recipe version not found.")
    # Acquire an immediate write lock on the recipe row before counting versions (prevents concurrent last-version deletion)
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
            diff, from_label=f"v{from_ver.version_number}", to_label=f"v{to_ver.version_number}",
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
    """Ask the active LLM (Ollama or Gemini) to propose v(N+1) from cook notes/chat/instructions."""
    base_ver_id, base_ver_num, base_data, system_prompt, chat_snippet, llm_cfg = await asyncio.to_thread(
        _load_draft_context, recipe_id, payload
    )
    user_goal = payload.instruction.strip() or (
        "Incorporate the cook notes and recent chat suggestions into an improved next version of this recipe."
    )
    draft_snippet = ""
    clean_draft = ensure_item_ids(payload.draft_data) if payload.draft_data is not None else None
    if clean_draft is not None and (working_diff := compute_recipe_diff(base_data, clean_draft)).has_changes:
        draft_snippet = (
            "\n\nCurrent unsaved Working Draft (PRESERVE these user edits unless the instruction asks to change them):\n"
            f"{format_diff_for_llm(working_diff, from_label=f'v{base_ver_num}', to_label='Working Draft')}\n\n"
            f"{format_recipe_markdown(clean_draft, base_ver_num, 'Working Draft')}"
        )

    draft_prompt = (
        f"Propose an improved next version of this recipe based on v{base_ver_num}, any current Working Draft edits, "
        "the cook notes, and the instruction below.\n\n"
        "IMPORTANT rules for clean diffs:\n"
        "- Keep the exact existing `id` values (`ing_*`, `prep_*`, `step_*`, `cstep_*`) for every item you keep or modify! "
        "Leave `id` blank only for brand-new items.\n"
        f"- Keep `prep_tasks` and `steps` aligned (reference each task's ingredient `ing_*` IDs or 1-based ingredient numbers in `ingredient_ids`):\n{PREP_BOWL_RULES}\n"
        f"- Preserve safe Prep-as-You-Go scheduling (use existing `step_xxxx` IDs for `jit_step_id`):\n{JIT_PREP_RULES}\n"
        f"- {BOWL_STEP_REF_RULE}\n"
        f"- ALSO keep `cookbook_steps` synchronized:\n{COOKBOOK_PROSE_RULES}\n"
        f'- Provide a short, descriptive 2–5 word `version_label` naming the main change from v{base_ver_num} '
        f'(e.g. "Sweeter Almond Sauce", "6-Serving Scale-Up"). Never use generic labels like "AI-refined", "Updated", or "v{base_ver_num + 1}".\n'
        "- Provide a concise 1-sentence `change_summary` describing what changed and why.\n\n"
        f"Instruction: {user_goal}{draft_snippet}{chat_snippet}\n"
    )
    verified_math = compute_verified_kitchen_math(user_goal, clean_draft or base_data)
    try:
        envelope = await llm_client.chat_structured(
            config=llm_cfg,
            messages=[{"role": "system", "content": system_prompt + verified_math}, {"role": "user", "content": draft_prompt}],
            response_model=_DraftVersionEnvelope,
            temperature=0.2,
        )
    except llm_client.LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    proposed = sanitize_recipe_step_bowls(ensure_item_ids(envelope.proposed_data))
    proposed, _, _ = await mode_parity.verify_and_reconcile_modes(llm_cfg, proposed, authoritative="both")
    proposed = proposed.model_copy(update={"mode_sync_stale": ""})
    diff = compute_recipe_diff(base_data, proposed)

    return DraftVersionResponse(
        base_version_id=base_ver_id, base_version_number=base_ver_num, proposed_data=proposed,
        suggested_label=_normalize_draft_label(envelope.version_label, diff),
        change_summary=envelope.change_summary.strip(), diff=diff,
        incremental_diff=compute_recipe_diff(clean_draft, proposed) if clean_draft is not None else None,
    )
