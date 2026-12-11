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
from app.routers.recipes import build_version_detail, build_version_summary
from app.schemas import (
    CompareVersionsOut,
    DiffPreviewRequest,
    DiffPreviewResponse,
    DraftVersionRequest,
    DraftVersionResponse,
    RecipeData,
    RecipeDiff,
    VersionCreate,
    VersionDeleteOut,
    VersionDetailOut,
    VersionSummaryOut,
    ensure_item_ids,
    get_bowl_letter_map,
    sanitize_step_bowl_refs,
)
from app.services import llm_client, mode_parity
from app.services.context_builder import (
    build_recipe_system_prompt,
    format_recipe_markdown,
    strip_chat_action_tags,
)
from app.services.diff_engine import compute_recipe_diff, format_diff_for_llm

router = APIRouter(prefix="/recipes/{recipe_id}", tags=["versions"])


_MAX_DRAFT_LABEL_LEN = 60
_GENERIC_DRAFT_LABELS = {
    "ai-refined",
    "ai refined",
    "ai update",
    "ai updated",
    "updated",
    "update",
    "recipe update",
    "updated recipe",
    "new version",
    "next version",
    "revised",
    "improved",
}
_LEADING_VERSION_PREFIX_RE = re.compile(r"^v\d+\s*[-—–:]\s*", re.IGNORECASE)


def _clamp_label(text: str, max_len: int = _MAX_DRAFT_LABEL_LEN) -> str:
    cleaned = re.sub(r"\s+", " ", text).strip()
    if len(cleaned) <= max_len:
        return cleaned
    if cleaned[max_len] == " ":
        cut = cleaned[:max_len].rstrip(" ,;:-—–&(")
        return cut or cleaned[:max_len]
    cut = cleaned[:max_len].rstrip()
    if " " in cut:
        cut = cut.rsplit(" ", 1)[0].rstrip(" ,;:-—–&(")
    return cut or cleaned[:max_len]


def _dedupe_names(items: list[str], limit: int = 2) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for raw in items:
        item = raw.strip()
        key = item.lower()
        if not item or key in seen:
            continue
        seen.add(key)
        out.append(item)
        if len(out) == limit:
            break
    return out


def _derive_fallback_label(diff: RecipeDiff) -> str:
    if not diff.has_changes:
        return ""

    # Check servings scale-up/down first (scaling modifies both servings and ingredient amounts)
    meta_by_field = {m.field: m for m in diff.metadata}
    if "servings" in meta_by_field and meta_by_field["servings"].after:
        after_s = str(meta_by_field["servings"].after).strip()
        if after_s:
            if re.search(r"serv|portion|yield", after_s, re.IGNORECASE):
                inner = _clamp_label(after_s, _MAX_DRAFT_LABEL_LEN - len("Scaled ()"))
                return f"Scaled ({inner})" if inner else "Scaled Recipe"
            return _clamp_label(f"Scaled to {after_s} Servings")

    # Next prioritize ingredient changes (usually the clearest culinary signal)
    mod_items = _dedupe_names([m.after.item for m in diff.ingredients.modified])
    add_items = _dedupe_names([i.item for i in diff.ingredients.added])
    rem_items = _dedupe_names([i.item for i in diff.ingredients.removed])

    if mod_items or add_items or rem_items:
        if add_items and not mod_items and not rem_items:
            names = " & ".join(add_items)
            return _clamp_label(f"Added {names.title()}")
        if rem_items and not mod_items and not add_items:
            names = " & ".join(rem_items)
            return _clamp_label(f"Without {names.title()}")
        combined = _dedupe_names(mod_items + add_items + rem_items)
        if combined:
            names = " & ".join(combined)
            return _clamp_label(f"Tweaked {names.title()}")

    # Remaining metadata (timings, title)
    if "cook_time_minutes" in meta_by_field or "prep_time_minutes" in meta_by_field:
        return "Adjusted Timings"
    if "title" in meta_by_field:
        return "Renamed Recipe"

    # Method / prep / tags fallback
    steps_changed = bool(
        diff.steps.added or diff.steps.removed or diff.steps.modified or diff.steps.reordered
    )
    cookbook_changed = bool(
        diff.cookbook_steps.added
        or diff.cookbook_steps.removed
        or diff.cookbook_steps.modified
        or diff.cookbook_steps.reordered
    )
    prep_changed = bool(
        diff.prep_tasks.added
        or diff.prep_tasks.removed
        or diff.prep_tasks.modified
        or diff.prep_tasks.reordered
    )
    if steps_changed or cookbook_changed:
        return "Refined Method"
    if prep_changed:
        return "Updated Prep Bowls"
    if diff.tags.added or diff.tags.removed:
        return "Updated Tags"
    return "Recipe Adjustments"


def _normalize_draft_label(raw_label: str, diff: RecipeDiff) -> str:
    if not diff.has_changes:
        return ""
    cleaned = re.sub(r"\s+", " ", (raw_label or "")).strip()
    while True:
        prev = cleaned
        cleaned = cleaned.strip("\"'`“”‘’").strip()
        cleaned = _LEADING_VERSION_PREFIX_RE.sub("", cleaned).strip()
        cleaned = cleaned.rstrip(".!;:,")
        if cleaned == prev:
            break
    cleaned = _clamp_label(cleaned)
    if cleaned and cleaned.lower() not in _GENERIC_DRAFT_LABELS and not re.fullmatch(
        r"v\d+", cleaned, re.IGNORECASE
    ):
        return cleaned
    return _derive_fallback_label(diff)


class _DraftVersionEnvelope(BaseModel):
    version_label: str = Field(default="")
    change_summary: str = Field(..., min_length=1)
    proposed_data: RecipeData

    @field_validator("version_label", mode="before")
    @classmethod
    def _coerce_label(cls, v):
        if v is None or isinstance(v, (bool, list, dict)):
            return ""
        return v.strip() if isinstance(v, str) else str(v).strip()

    @field_validator("change_summary", mode="before")
    @classmethod
    def _strip_summary(cls, v):
        return v.strip() if isinstance(v, str) else v


def _load_draft_context(recipe_id: str, payload: DraftVersionRequest):
    db = db_module.SessionLocal()
    try:
        recipe = (
            db.query(Recipe)
            .options(selectinload(Recipe.versions), selectinload(Recipe.notes))
            .filter(Recipe.id == recipe_id)
            .first()
        )
        if not recipe:
            raise HTTPException(status_code=404, detail="Recipe not found.")

        versions = sorted(recipe.versions, key=lambda v: v.version_number)
        if not versions:
            raise HTTPException(status_code=400, detail="Recipe has no versions.")

        version_by_id = {v.id: v for v in versions}
        base_ver = (
            version_by_id.get(payload.base_version_id)
            if payload.base_version_id
            else version_by_id.get(recipe.current_version_id or "") or versions[-1]
        )
        if not base_ver:
            raise HTTPException(status_code=404, detail="Base version not found.")

        notes_for_context = recipe.notes if payload.include_notes else []
        system_prompt, _ = build_recipe_system_prompt(recipe, versions, notes_for_context, base_ver)

        chat_snippet = ""
        if payload.chat_history is not None:
            lines = []
            for turn in payload.chat_history[-10:]:
                cleaned = strip_chat_action_tags(turn.content)
                if cleaned:
                    lines.append(f"{turn.role.upper()}: {cleaned}")
            if lines:
                chat_snippet = "\n\nRecent update chat discussion:\n" + "\n".join(lines)
        elif payload.include_chat:
            recent_chat = (
                db.query(ChatMessage)
                .filter(ChatMessage.recipe_id == recipe.id)
                .order_by(ChatMessage.created_at.desc(), ChatMessage.id.desc())
                .limit(10)
                .all()
            )
            if recent_chat:
                recent_chat.reverse()
                lines = []
                for m in recent_chat:
                    cleaned = strip_chat_action_tags(m.content)
                    if cleaned:
                        lines.append(f"{m.role.upper()}: {cleaned}")
                if lines:
                    chat_snippet = "\n\nRecent chat discussion:\n" + "\n".join(lines)

        base_data = RecipeData.model_validate(base_ver.data_json)
        llm_cfg = get_effective_llm_config(db)
        return base_ver.id, base_ver.version_number, base_data, system_prompt, chat_snippet, llm_cfg
    finally:
        db.close()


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

    versions = sorted(recipe.versions, key=lambda v: v.version_number)
    return [build_version_summary(v, notes_count.get(v.id, 0)) for v in versions]


@router.post("/versions", response_model=VersionDetailOut, status_code=201)
def create_version(recipe_id: str, payload: VersionCreate, db: Session = Depends(get_db)):
    recipe = (
        db.query(Recipe)
        .options(selectinload(Recipe.versions))
        .filter(Recipe.id == recipe_id)
        .first()
    )
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found.")
    if not recipe.versions:
        raise HTTPException(status_code=400, detail="Recipe has no base version.")

    versions = sorted(recipe.versions, key=lambda v: v.version_number)
    version_by_id = {v.id: v for v in versions}

    parent = (
        version_by_id.get(payload.parent_version_id)
        if payload.parent_version_id
        else version_by_id.get(recipe.current_version_id or "") or versions[-1]
    )
    if not parent:
        raise HTTPException(status_code=404, detail="Parent version not found.")

    next_number = versions[-1].version_number + 1
    parent_data = RecipeData.model_validate(parent.data_json)
    new_data = ensure_item_ids(payload.data)
    diff = compute_recipe_diff(parent_data, new_data)

    new_version = RecipeVersion(
        recipe_id=recipe.id,
        version_number=next_number,
        label=payload.label.strip(),
        parent_version_id=parent.id,
        data_json=new_data.model_dump(),
        diff_from_parent_json=diff.model_dump(),
        change_summary=payload.change_summary.strip(),
    )
    db.add(new_version)
    try:
        db.flush()
        if payload.set_as_current:
            recipe.current_version_id = new_version.id
            recipe.title = new_data.title
            recipe.description = new_data.description
        recipe.updated_at = utcnow()
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="A version was created concurrently. Refresh and try saving again.",
        ) from exc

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
    recipe = db.get(Recipe, recipe_id)
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found.")
    version = db.get(RecipeVersion, version_id)
    if not version or version.recipe_id != recipe.id:
        raise HTTPException(status_code=404, detail="Recipe version not found.")

    data = RecipeData.model_validate(version.data_json)
    recipe.current_version_id = version.id
    recipe.title = data.title
    recipe.description = data.description
    recipe.updated_at = utcnow()
    db.commit()
    return build_version_detail(version)


@router.delete("/versions/{version_id}", response_model=VersionDeleteOut)
def delete_version(recipe_id: str, version_id: str, db: Session = Depends(get_db)):
    recipe = (
        db.query(Recipe)
        .options(selectinload(Recipe.versions))
        .filter(Recipe.id == recipe_id)
        .first()
    )
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found.")

    versions = sorted(recipe.versions, key=lambda v: v.version_number)
    version_by_id = {v.id: v for v in versions}
    target = version_by_id.get(version_id)
    if not target:
        raise HTTPException(status_code=404, detail="Recipe version not found.")

    if len(versions) <= 1:
        raise HTTPException(
            status_code=400,
            detail="Cannot delete the only version of a recipe. Delete the recipe instead.",
        )

    remaining = [v for v in versions if v.id != target.id]
    grandparent = version_by_id.get(target.parent_version_id) if target.parent_version_id else None
    grandparent_data = RecipeData.model_validate(grandparent.data_json) if grandparent else None

    # Re-parent any child versions and recompute their diffs before deleting target
    # so SQLite's ON DELETE SET NULL cannot clobber the re-parented references.
    for child in remaining:
        if child.parent_version_id == target.id:
            if grandparent is not None and grandparent_data is not None:
                child.parent_version_id = grandparent.id
                child_data = RecipeData.model_validate(child.data_json)
                child.diff_from_parent_json = compute_recipe_diff(
                    grandparent_data, child_data
                ).model_dump()
            else:
                child.parent_version_id = None
                child.diff_from_parent_json = None

    remaining_ids = {v.id for v in remaining}
    if recipe.current_version_id == target.id or recipe.current_version_id not in remaining_ids:
        fallback = grandparent if grandparent is not None else remaining[-1]
        fallback_data = RecipeData.model_validate(fallback.data_json)
        recipe.current_version_id = fallback.id
        recipe.title = fallback_data.title
        recipe.description = fallback_data.description

    recipe.updated_at = utcnow()
    db.flush()
    db.delete(target)
    db.commit()

    return VersionDeleteOut(
        deleted_version_id=version_id,
        current_version_id=recipe.current_version_id,
    )


@router.get("/compare", response_model=CompareVersionsOut)
def compare_versions(
    recipe_id: str,
    from_version_id: str = Query(..., alias="from"),
    to_version_id: str = Query(..., alias="to"),
    db: Session = Depends(get_db),
):
    from_ver = db.get(RecipeVersion, from_version_id)
    to_ver = db.get(RecipeVersion, to_version_id)
    if not from_ver or from_ver.recipe_id != recipe_id:
        raise HTTPException(status_code=404, detail="Source version not found.")
    if not to_ver or to_ver.recipe_id != recipe_id:
        raise HTTPException(status_code=404, detail="Target version not found.")

    counts_rows = (
        db.query(Note.version_id, func.count(Note.id))
        .filter(Note.version_id.in_([from_ver.id, to_ver.id]))
        .group_by(Note.version_id)
        .all()
    )
    notes_counts = {vid: count for vid, count in counts_rows}

    from_data = RecipeData.model_validate(from_ver.data_json)
    to_data = RecipeData.model_validate(to_ver.data_json)
    diff = compute_recipe_diff(from_data, to_data)
    summary_text = format_diff_for_llm(
        diff,
        from_label=f"v{from_ver.version_number}",
        to_label=f"v{to_ver.version_number}",
        change_summary=to_ver.change_summary if to_ver.parent_version_id == from_ver.id else "",
    )

    return CompareVersionsOut(
        from_version=build_version_summary(from_ver, notes_counts.get(from_ver.id, 0)),
        to_version=build_version_summary(to_ver, notes_counts.get(to_ver.id, 0)),
        diff=diff,
        summary_text=summary_text,
    )


@router.post("/versions/diff-preview", response_model=DiffPreviewResponse)
def preview_version_diff(
    recipe_id: str,
    payload: DiffPreviewRequest,
    db: Session = Depends(get_db),
):
    """Compute a stateless structured diff between a saved base version and an unsaved draft."""
    recipe = (
        db.query(Recipe)
        .options(selectinload(Recipe.versions))
        .filter(Recipe.id == recipe_id)
        .first()
    )
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found.")

    versions = sorted(recipe.versions, key=lambda v: v.version_number)
    if not versions:
        raise HTTPException(status_code=400, detail="Recipe has no versions.")

    version_by_id = {v.id: v for v in versions}
    base_ver = (
        version_by_id.get(payload.base_version_id)
        if payload.base_version_id
        else version_by_id.get(recipe.current_version_id or "") or versions[-1]
    )
    if not base_ver:
        raise HTTPException(status_code=404, detail="Base version not found.")

    base_data = RecipeData.model_validate(base_ver.data_json)
    proposed_clean = ensure_item_ids(payload.proposed_data)
    diff = compute_recipe_diff(base_data, proposed_clean)
    return DiffPreviewResponse(
        base_version_id=base_ver.id,
        base_version_number=base_ver.version_number,
        diff=diff,
    )


@router.post("/versions/draft", response_model=DraftVersionResponse)
async def draft_next_version(
    recipe_id: str,
    payload: DraftVersionRequest,
):
    """Ask the active LLM (Ollama or Gemini) to propose v(N+1) from cook notes/chat/instructions."""
    (
        base_ver_id,
        base_ver_num,
        base_data,
        system_prompt,
        chat_snippet,
        llm_cfg,
    ) = await asyncio.to_thread(_load_draft_context, recipe_id, payload)

    user_goal = payload.instruction.strip() or (
        "Incorporate the cook notes and recent chat suggestions into an improved next version of this recipe."
    )

    draft_snippet = ""
    clean_draft: RecipeData | None = None
    if payload.draft_data is not None:
        clean_draft = ensure_item_ids(payload.draft_data)
        working_diff = compute_recipe_diff(base_data, clean_draft)
        if working_diff.has_changes:
            working_diff_txt = format_diff_for_llm(
                working_diff,
                from_label=f"v{base_ver_num}",
                to_label="Working Draft",
            )
            working_md = format_recipe_markdown(
                clean_draft, base_ver_num, "Working Draft"
            )
            draft_snippet = (
                "\n\nCurrent unsaved Working Draft (PRESERVE these user edits unless the instruction asks to change them):\n"
                f"{working_diff_txt}\n\n"
                f"{working_md}"
            )

    draft_prompt = f"""Propose an improved next version of this recipe based on the base version (v{base_ver_num}), any current Working Draft edits, the cook notes, and the instruction below.

IMPORTANT rules for clean diffs:
- Keep the exact existing `id` values (`ing_*`, `prep_*`, `step_*`, `cstep_*`) for every ingredient, prep task, step, and cookbook step you keep or modify!
- Only leave `id` blank for genuinely brand-new items you add.
- Update `prep_tasks` to stay consistent with any ingredient or step changes, keeping 1 literal physical container per `bowl` name (short scannable items, never bundling separate containers into one bowl), consistent `bowl_color` (`terracotta`, `amber`, `sage`, `teal`, `sky`, `indigo`, `plum`, `rose`), realistic `estimated_minutes`, and safe Prep-as-You-Go `jit_placement` (`upfront` for mandatory ahead-of-time work like marinating/soaking/preheating and Step 1 prep; `during_step` ONLY on a strictly earlier passive timed `jit_step_id` whose timer comfortably fits the combined prep minutes). Keep `(Bowl A)`, `(Bowl B)`, etc. references in `steps` aligned with the sequential letter of each distinct `bowl` in `prep_tasks`.
- ALSO keep `cookbook_steps` synchronized as flowing cookbook-style prose (NO `(Bowl A)` markers) containing 100% of the same ingredients, advance prep (marinating/soaking/preheating), timings, and garnishes.
- Provide a short, descriptive 2–5 word `version_label` naming the main change from v{base_ver_num} (e.g. "Sweeter Almond Sauce", "Spicier & Crispy Skin", "6-Serving Scale-Up", "Middle-Shelf Grill"). Never use generic labels like "AI-refined", "Updated", or "v{base_ver_num + 1}".
- Provide a concise 1-sentence `change_summary` describing what changed and why.

Instruction: {user_goal}{draft_snippet}{chat_snippet}
"""

    try:
        envelope = await llm_client.chat_structured(
            config=llm_cfg,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": draft_prompt},
            ],
            response_model=_DraftVersionEnvelope,
            temperature=0.2,
        )
    except llm_client.LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    proposed_data = ensure_item_ids(envelope.proposed_data)
    if proposed_data.steps:
        valid_letters = set(get_bowl_letter_map(proposed_data.prep_tasks).values())
        proposed_data = proposed_data.model_copy(
            update={
                "steps": [
                    s.model_copy(
                        update={"text": sanitize_step_bowl_refs(s.text, valid_letters) or s.text}
                    )
                    for s in proposed_data.steps
                ]
            }
        )
    proposed_data, _, _ = await mode_parity.verify_and_reconcile_modes(
        llm_cfg,
        proposed_data,
        authoritative="both",
    )
    proposed_data = proposed_data.model_copy(update={"mode_sync_stale": ""})
    diff = compute_recipe_diff(base_data, proposed_data)
    incremental_diff = (
        compute_recipe_diff(clean_draft, proposed_data) if clean_draft is not None else None
    )

    suggested_label = _normalize_draft_label(envelope.version_label, diff)

    return DraftVersionResponse(
        base_version_id=base_ver_id,
        base_version_number=base_ver_num,
        proposed_data=proposed_data,
        suggested_label=suggested_label,
        change_summary=envelope.change_summary.strip(),
        diff=diff,
        incremental_diff=incremental_diff,
    )
