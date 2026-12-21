"""AI version drafting orchestration and descriptive version-label normalization."""

from __future__ import annotations

import asyncio
import re

from fastapi import HTTPException
from pydantic import BaseModel, Field, field_validator

import app.db as db_module
from app.config import get_effective_llm_config
from app.models import ChatMessage
from app.schemas import (
    DraftVersionRequest,
    DraftVersionResponse,
    RecipeData,
    RecipeDiff,
    StrippedText,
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
from app.services.recipe_repo import load_recipe_and_version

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


def normalize_draft_label(raw_label: str, diff: RecipeDiff) -> str:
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


async def draft_version(recipe_id: str, payload: DraftVersionRequest) -> DraftVersionResponse:
    """Ask the active LLM to propose v(N+1) from cook notes, chat, working draft, and instructions."""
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
        base_version_id=base_ver_id,
        base_version_number=base_ver_num,
        proposed_data=proposed,
        suggested_label=normalize_draft_label(envelope.version_label, diff),
        change_summary=envelope.change_summary.strip(),
        diff=diff,
        incremental_diff=compute_recipe_diff(clean_draft, proposed) if clean_draft is not None else None,
    )
