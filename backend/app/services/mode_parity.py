from __future__ import annotations

import logging
from typing import Literal

from pydantic import BaseModel, Field

from app.schemas import PrepTaskItem, RecipeData, StepItem
from app.services import llm_client
from app.services.prep_planner import ensure_item_ids, sanitize_recipe_step_bowls, sanitize_step_bowl_refs
from app.services.context_builder import format_recipe_markdown
from app.services.prompts import (
    BOWL_STEP_REF_RULE,
    COOKBOOK_PROSE_RULES,
    JIT_PREP_RULES,
    PREP_BOWL_RULES,
)

logger = logging.getLogger(__name__)
AuthoritativeMode = Literal["both", "cookbook", "mise_en_place"]


class _ParityAuditEnvelope(BaseModel):
    matches: bool = Field(default=True, description="True ONLY if View A (Mise en Place) and View B (Cookbook Prose) faithfully match.")
    discrepancies: list[str] = Field(default_factory=list)
    corrected_prep_tasks: list[PrepTaskItem] | None = None
    corrected_steps: list[StepItem] | None = None
    corrected_cookbook_steps: list[StepItem] | None = None


class _SyncToCookbookEnvelope(BaseModel):
    cookbook_steps: list[StepItem] = Field(default_factory=list)


class _SyncToMiseEnPlaceEnvelope(BaseModel):
    prep_tasks: list[PrepTaskItem] = Field(default_factory=list)
    steps: list[StepItem] = Field(default_factory=list)


_PARITY_AUDIT_SYSTEM_PROMPT = """You are a strict culinary editor auditing two synchronized views of the SAME recipe:
- **View A (Mise en Place):** `prep_tasks` (lettered Prep Bowls A, B, C...) + `steps` (referencing `(Bowl A)`, `(Bowl B)`).
- **View B (Cookbook Prose):** `cookbook_steps` (flowing cookbook-style numbered prose steps with NO bowl letters).

Verify that View A, View B, and (when provided) the original source contain the EXACT SAME culinary information:
1. Every ingredient and split quantity in the ingredient list is used in BOTH View A and View B.
2. Mandatory advance prep (marinating, brining, soaking, chilling/refrigerating, dough proofing, thawing, preheating) MUST appear in both View A and View B with exact durations and temperatures — never skipped!
3. Cooking actions, heat levels, timers, resting, seasoning, and garnishes match across View A, View B, and the source.
4. View B reads like a natural cookbook (ZERO `(Bowl A)` markers; heavy prep before heating; light prep woven only into earlier passive timed steps).
5. Preserve existing `id`, `ingredient_ids`, `bowl`, `bowl_color`, `estimated_minutes`, `jit_placement`, `jit_step_id`, and `timer_minutes` wherever items correspond.
6. Respect `AUTHORITATIVE`:
   - `both`: fix whichever view(s) have gaps or contradict the source.
   - `cookbook`: View B is truth; ONLY return `corrected_prep_tasks`/`corrected_steps`, leave `corrected_cookbook_steps` null.
   - `mise_en_place`: View A is truth; ONLY return `corrected_cookbook_steps`, leave `corrected_prep_tasks`/`corrected_steps` null.

If everything matches cleanly, return `{"matches": true, "discrepancies": []}` with all `corrected_*` fields null."""

_SYNC_TO_COOKBOOK_PROMPT = (
    "Convert this recipe's Ingredients, Mise en Place prep bowls, and cooking steps into `cookbook_steps` "
    f"(array of `{{id, text, timer_minutes}}`):\n{COOKBOOK_PROSE_RULES}"
)

_SYNC_TO_MISE_EN_PLACE_PROMPT = (
    "Convert this recipe's Ingredients and Cookbook Method into a complete **Mise en Place** plan: `prep_tasks` plus bowl-annotated `steps`:\n"
    f"{PREP_BOWL_RULES}\n"
    "- Reference exact ingredient IDs (`ing_xxxx`) in `ingredient_ids` for each task.\n"
    f"{JIT_PREP_RULES}\n"
    f"- Return `steps` in chronological order with exact `timer_minutes` preserving 100% of cooking actions, temperatures, timers, resting, and garnishes. {BOWL_STEP_REF_RULE}"
)


def _step_match_key(text: str) -> str:
    return " ".join(sanitize_step_bowl_refs(text, set()).lower().split())


def _assign_text_matched_ids(
    updated: list[StepItem],
    assigned: list[str | None],
    by_text: dict[str, list[str]],
    used_ids: set[str],
) -> None:
    for idx, cand in enumerate(updated):
        if assigned[idx] is not None:
            continue
        candidates = by_text.get(_step_match_key(cand.text), [])
        if matched := next((c for c in candidates if c not in used_ids), ""):
            assigned[idx] = matched
            used_ids.add(matched)


def preserve_step_ids(existing: list[StepItem], updated: list[StepItem]) -> list[StepItem]:
    """Preserve existing step IDs in 3 passes: explicit IDs, text matches, then same-length positional fallback."""
    if not existing:
        return updated
    existing_ids = {s.id for s in existing if s.id}
    by_text: dict[str, list[str]] = {}
    for s in existing:
        if s.id:
            by_text.setdefault(_step_match_key(s.text), []).append(s.id)

    used_ids: set[str] = set()
    assigned: list[str | None] = []
    for cand in updated:
        cid = cand.id.strip()
        if cid in existing_ids and cid not in used_ids:
            used_ids.add(cid)
            assigned.append(cid)
        else:
            assigned.append(None)

    _assign_text_matched_ids(updated, assigned, by_text, used_ids)

    same_len = len(existing) == len(updated)
    out: list[StepItem] = []
    for idx, (cand, reserved) in enumerate(zip(updated, assigned)):
        keep_id = reserved or ""
        if not keep_id and same_len and existing[idx].id and existing[idx].id not in used_ids:
            keep_id = existing[idx].id
            used_ids.add(keep_id)
        out.append(cand.model_copy(update={"id": keep_id}))
    return out


def _merge_prep_metadata(cand: PrepTaskItem, matched: PrepTaskItem, used_ids: set[str]) -> PrepTaskItem:
    patch: dict[str, object] = {}
    if matched.id and matched.id not in used_ids and cand.id.strip() != matched.id:
        patch["id"] = matched.id
    if not cand.ingredient_ids and matched.ingredient_ids:
        patch["ingredient_ids"] = list(matched.ingredient_ids)
    if not cand.bowl_color and cand.bowl and matched.bowl_color:
        patch["bowl_color"] = matched.bowl_color
    if cand.estimated_minutes is None and matched.estimated_minutes is not None:
        patch["estimated_minutes"] = matched.estimated_minutes
    return cand.model_copy(update=patch) if patch else cand


def _prep_match_key(item: PrepTaskItem) -> tuple[str, str]:
    return (item.text.strip().lower(), item.bowl.strip().lower())


def _first_unused_prep(
    by_key: dict[tuple[str, str], list[PrepTaskItem]], cand: PrepTaskItem, used_ids: set[str]
) -> PrepTaskItem | None:
    for item in by_key.get(_prep_match_key(cand), ()):
        if not item.id or item.id not in used_ids:
            return item
    return None


def preserve_prep_task_metadata(existing: list[PrepTaskItem], updated: list[PrepTaskItem]) -> list[PrepTaskItem]:
    """Restore stable prep_* IDs and metadata in two passes so ID-less items cannot steal explicit IDs."""
    if not existing:
        return updated
    by_id = {p.id: p for p in existing if p.id}
    by_key: dict[tuple[str, str], list[PrepTaskItem]] = {}
    for p in existing:
        by_key.setdefault(_prep_match_key(p), []).append(p)

    # Pass 1: reserve explicit IDs present in existing before text/bowl fallback matching
    explicit_matches: dict[int, PrepTaskItem] = {}
    used_ids: set[str] = set()
    for idx, cand in enumerate(updated):
        cid = cand.id.strip()
        if cid in by_id and cid not in used_ids:
            explicit_matches[idx] = by_id[cid]
            used_ids.add(cid)

    out: list[PrepTaskItem] = []
    for idx, cand in enumerate(updated):
        matched = explicit_matches.get(idx)
        if matched is None:
            if cand.id.strip() in used_ids:
                cand = cand.model_copy(update={"id": ""})
            matched = _first_unused_prep(by_key, cand, used_ids)
        if matched is not None:
            cand = _merge_prep_metadata(cand, matched, used_ids)
        if cand.id:
            used_ids.add(cand.id)
        out.append(cand)
    return out


def _apply_non_empty_steps(
    existing: list[StepItem], corrected: list[StepItem] | None
) -> tuple[list[StepItem] | None, bool]:
    if corrected is None:
        return None, False
    if corrected:
        return preserve_step_ids(existing, corrected), False
    return None, bool(existing)


def _collect_audit_updates(
    normalized: RecipeData, audit: _ParityAuditEnvelope, authoritative: AuthoritativeMode
) -> tuple[dict[str, object], bool]:
    updates: dict[str, object] = {}
    rejected_correction = False
    if authoritative in ("both", "cookbook"):
        if audit.corrected_prep_tasks is not None:
            if audit.corrected_prep_tasks:
                updates["prep_tasks"] = preserve_prep_task_metadata(normalized.prep_tasks, audit.corrected_prep_tasks)
            elif normalized.prep_tasks:
                rejected_correction = True
        steps, step_rejected = _apply_non_empty_steps(normalized.steps, audit.corrected_steps)
        if steps is not None:
            updates["steps"] = steps
        rejected_correction = rejected_correction or step_rejected
    elif audit.corrected_prep_tasks or audit.corrected_steps:
        rejected_correction = True

    if authoritative in ("both", "mise_en_place"):
        cookbook_steps, cb_rejected = _apply_non_empty_steps(normalized.cookbook_steps, audit.corrected_cookbook_steps)
        if cookbook_steps is not None:
            updates["cookbook_steps"] = cookbook_steps
        rejected_correction = rejected_correction or cb_rejected
    elif audit.corrected_cookbook_steps:
        rejected_correction = True
    return updates, rejected_correction


async def verify_and_reconcile_modes(
    llm_cfg: llm_client.LLMConfig,
    data: RecipeData,
    *,
    original_source: str | None = None,
    authoritative: AuthoritativeMode = "both",
    on_thought: llm_client.ThoughtCallback | None = None,
) -> tuple[RecipeData, bool, list[str]]:
    """Run a fail-safe low-temperature parity audit comparing Mise en Place vs Cookbook Prose."""
    normalized = sanitize_recipe_step_bowls(ensure_item_ids(data))
    if not normalized.cookbook_steps:
        return normalized, False, []

    user_parts = [f"AUTHORITATIVE = {authoritative}\n", format_recipe_markdown(normalized, 1, "Candidate")]
    if original_source and (snippet := original_source.strip()):
        if len(snippet) > 5000:
            snippet = snippet[:5000] + "\n...[truncated]"
        user_parts.append(f"\n## Original Source\n{snippet}")

    try:
        extra = {"on_thought": on_thought} if on_thought is not None else {}
        audit = await llm_client.chat_structured(
            config=llm_cfg,
            messages=[{"role": "system", "content": _PARITY_AUDIT_SYSTEM_PROMPT}, {"role": "user", "content": "\n".join(user_parts)}],
            response_model=_ParityAuditEnvelope,
            temperature=0.1,
            **extra,
        )
    except llm_client.LLMError as exc:
        logger.warning("Mode parity audit failed; keeping Pass 1 output: %s", exc)
        return normalized, False, []

    if audit.matches:
        return normalized, True, []

    updates, rejected_correction = _collect_audit_updates(normalized, audit, authoritative)
    if not updates:
        return normalized, False, audit.discrepancies
    reconciled = ensure_item_ids(sanitize_recipe_step_bowls(normalized.model_copy(update=updates)))
    return reconciled, not rejected_correction, audit.discrepancies


async def sync_recipe_modes(
    llm_cfg: llm_client.LLMConfig,
    data: RecipeData,
    source_mode: Literal["cookbook", "mise_en_place"],
) -> tuple[RecipeData, bool, list[str]]:
    """Regenerate the opposite mode from the user-edited authoritative mode and parity-verify."""
    base = ensure_item_ids(data)
    if source_mode == "mise_en_place":
        source_md = format_recipe_markdown(base.model_copy(update={"cookbook_steps": []}), 1, "Edited")
        env = await llm_client.chat_structured(
            config=llm_cfg,
            messages=[{"role": "system", "content": _SYNC_TO_COOKBOOK_PROMPT}, {"role": "user", "content": source_md}],
            response_model=_SyncToCookbookEnvelope,
            temperature=0.2,
        )
        if not env.cookbook_steps:
            raise llm_client.LLMError("AI did not return any Cookbook Prose steps to sync.")
        candidate = base.model_copy(
            update={"cookbook_steps": preserve_step_ids(base.cookbook_steps, env.cookbook_steps), "mode_sync_stale": ""}
        )
    else:
        source_md = format_recipe_markdown(base.model_copy(update={"prep_tasks": [], "steps": []}), 1, "Edited")
        env = await llm_client.chat_structured(
            config=llm_cfg,
            messages=[{"role": "system", "content": _SYNC_TO_MISE_EN_PLACE_PROMPT}, {"role": "user", "content": source_md}],
            response_model=_SyncToMiseEnPlaceEnvelope,
            temperature=0.2,
        )
        if not env.steps:
            raise llm_client.LLMError("AI did not return any cooking steps to sync.")
        candidate = sanitize_recipe_step_bowls(
            base.model_copy(
                update={
                    "prep_tasks": preserve_prep_task_metadata(base.prep_tasks, env.prep_tasks),
                    "steps": preserve_step_ids(base.steps, env.steps),
                    "mode_sync_stale": "",
                }
            )
        )

    reconciled, verified, notes = await verify_and_reconcile_modes(llm_cfg, candidate, authoritative=source_mode)
    return reconciled.model_copy(update={"mode_sync_stale": ""}), verified, notes
