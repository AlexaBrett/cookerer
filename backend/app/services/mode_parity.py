from __future__ import annotations

import logging
from typing import Literal

from pydantic import BaseModel, Field

from app.schemas import (
    PrepTaskItem,
    RecipeData,
    StepItem,
    ensure_item_ids,
    get_bowl_letter_map,
    sanitize_step_bowl_refs,
)
from app.services import llm_client
from app.services.context_builder import format_recipe_markdown

logger = logging.getLogger(__name__)

AuthoritativeMode = Literal["both", "cookbook", "mise_en_place"]


class _ParityAuditEnvelope(BaseModel):
    matches: bool = Field(
        default=True,
        description="True ONLY if View A (Mise en Place) and View B (Cookbook Prose) both faithfully preserve every ingredient, quantity, advance-prep step, temperature, timer, and finishing step.",
    )
    discrepancies: list[str] = Field(
        default_factory=list,
        description="Short concrete list of mismatches found (empty when matches is true).",
    )
    corrected_prep_tasks: list[PrepTaskItem] | None = Field(
        default=None,
        description="Full corrected prep_tasks list when View A needs fixes (omit/null when unchanged or View A is authoritative).",
    )
    corrected_steps: list[StepItem] | None = Field(
        default=None,
        description="Full corrected Mise en Place steps list with (Bowl A) markers when View A needs fixes (omit/null when unchanged or View A is authoritative).",
    )
    corrected_cookbook_steps: list[StepItem] | None = Field(
        default=None,
        description="Full corrected Cookbook Prose steps list (NO bowl letters) when View B needs fixes (omit/null when unchanged or View B is authoritative).",
    )


class _SyncToCookbookEnvelope(BaseModel):
    cookbook_steps: list[StepItem] = Field(default_factory=list)


class _SyncToMiseEnPlaceEnvelope(BaseModel):
    prep_tasks: list[PrepTaskItem] = Field(default_factory=list)
    steps: list[StepItem] = Field(default_factory=list)


_PARITY_AUDIT_SYSTEM_PROMPT = """You are a strict culinary editor auditing two synchronized views of the SAME recipe:
- **View A (Mise en Place):** `prep_tasks` (lettered Prep Bowls A, B, C...) + `steps` (referencing `(Bowl A)`, `(Bowl B)`).
- **View B (Cookbook Prose):** `cookbook_steps` (flowing cookbook-style numbered prose steps with NO bowl letters).

Your job is to verify that View A, View B, and (when provided) the original source contain the EXACT SAME culinary information and nothing is skipped or contradicted.

AUDIT CHECKLIST:
1. **Ingredients & split quantities:** Every ingredient and amount in the ingredient list is actually used in BOTH View A and View B (e.g., if salt or garam masala is split across marinade and finishing, both halves appear in both views).
2. **Mandatory advance prep NEVER skipped:** Every marinating, brining, soaking, chilling/refrigerating, dough proofing, thawing, or oven preheating step present in the source or View A MUST appear in View B as its own clear early step with the exact same durations and temperatures — and vice versa!
3. **Cooking actions, heat levels, timers, and finishing steps:** Every searing/simmering/roasting duration, temperature, resting period, seasoning adjustment, and garnish matches across View A, View B, and the original source.
4. **Cookbook Prose quality & realistic pacing in View B:**
   - View B reads like a well-edited cookbook (natural prose, ZERO `(Bowl A)` or bowl-letter jargon).
   - Active prep is woven in sensibly: long prep (marinating, soaking, heavy chopping before a quick sear) happens BEFORE heating the pan; light prep (mincing garlic, measuring cream, chopping garnish) may be woven into an earlier passive timed step ("While the onions soften for 15 minutes, mince the garlic and grate the ginger"), NEVER cramming heavy prep into a short or actively stirred step.
5. **Preserve existing metadata when returning corrections:**
   - When returning `corrected_prep_tasks`, preserve each kept task's `id`, `ingredient_ids`, `bowl`, `bowl_color`, `estimated_minutes`, `jit_placement`, and `jit_step_id`.
   - When returning `corrected_steps` or `corrected_cookbook_steps`, preserve existing `id` and `timer_minutes` values wherever steps correspond.
6. **Respect the Authoritative Mode instruction:**
   - If `AUTHORITATIVE = both`: fix whichever view(s) have gaps or contradict the original source.
   - If `AUTHORITATIVE = cookbook`: View B (`cookbook_steps`) is the user's edited source of truth; ONLY correct View A (`corrected_prep_tasks` / `corrected_steps`) to match View B, and leave `corrected_cookbook_steps` null.
   - If `AUTHORITATIVE = mise_en_place`: View A (`prep_tasks` + `steps`) is the user's edited source of truth; ONLY correct View B (`corrected_cookbook_steps`) to match View A, and leave `corrected_prep_tasks` / `corrected_steps` null.

If everything already matches cleanly, return `{"matches": true, "discrepancies": []}` with all `corrected_*` fields null.
If ANY discrepancy exists, set `matches: false`, list each discrepancy concisely, and return ONLY the corrected list(s) needed."""


_SYNC_TO_COOKBOOK_PROMPT = """Convert this recipe's Ingredients, Mise en Place prep bowls, and cooking steps into flowing, traditional **cookbook-style numbered prose** (`cookbook_steps`).

RULES:
- Return ONLY `cookbook_steps` (array of `{id, text, timer_minutes}`).
- Preserve 100% of ingredients, split quantities, temperatures, cooking times, resting times, and garnishes.
- NEVER skip mandatory advance prep: marinating, brining, soaking, chilling/refrigerating, proofing, thawing, and preheating MUST appear as clear early numbered step(s) with exact durations and temperatures.
- Weave remaining prep naturally into the chronology like a great cookbook:
  - Heavy prep or prep needed immediately goes in an early step before heating the pan.
  - Light prep for later steps can be woven naturally into an earlier PASSIVE timed step (e.g., "Simmer gently for 15 minutes; meanwhile, measure the cream and chop the fresh coriander.") — NEVER cram 20 minutes of chopping into a 5-minute or actively stirred step.
- Write clean, natural cookbook prose: NEVER include `(Bowl A)`, `(Bowl B)`, or any prep-bowl letters/jargon.
- Set `timer_minutes` (integer) whenever a step has a meaningful timer duration (simmer, roast, bake, rest, steep, boil)."""


_SYNC_TO_MISE_EN_PLACE_PROMPT = """Convert this recipe's Ingredients and Cookbook Method into a complete **Mise en Place** plan: individual physical **Prep Bowls** (`prep_tasks`) plus bowl-annotated cooking **steps** (`steps`).

CRITICAL RULES:
- 1 `bowl` = 1 literal physical bowl, ramekin, jug, or vessel whose contents enter the pan at the EXACT SAME moment. Never lump separate additions into broad buckets.
- Write 1 short, scannable ingredient/action per task inside its bowl (no filler like 'place in a bowl').
- Order bowls strictly in the sequence the cook grabs them during cooking (1st distinct bowl = Bowl A, 2nd = Bowl B, etc.).
- Assign each distinct `bowl` a consistent `bowl_color` from: `terracotta`, `amber`, `sage`, `teal`, `sky`, `indigo`, `plum`, `rose`.
- Reference exact ingredient IDs (`ing_xxxx`) in `ingredient_ids` for each task.
- Set realistic `estimated_minutes` (integer minutes, including marinating/soaking durations) and `jit_placement` (`upfront` or `during_step` with `jit_step_id`). Mandatory ahead-of-time work (marinating, brining, soaking, refrigerating/chilling, proofing, preheating, thawing) MUST be `upfront`.
- Return `steps`: the active cooking steps in chronological order with exact `timer_minutes`, inserting `(Bowl A)`, `(Bowl B)`, etc. in brackets right where each prep bowl's contents are added or used. Preserve 100% of cooking actions, temperatures, timers, resting, and garnishes from the Cookbook Method."""


def _sanitize_mise_steps(steps: list[StepItem], prep_tasks: list[PrepTaskItem]) -> list[StepItem]:
    valid_letters = set(get_bowl_letter_map(prep_tasks).values())
    return [
        s.model_copy(update={"text": sanitize_step_bowl_refs(s.text, valid_letters) or s.text})
        for s in steps
    ]


def _preserve_step_ids(existing: list[StepItem], updated: list[StepItem]) -> list[StepItem]:
    """Preserve existing step IDs when step counts match without introducing duplicates."""
    existing_ids = {s.id for s in existing if s.id}
    used_ids: set[str] = set()
    if len(existing) == len(updated):
        # Reserve explicit valid existing IDs first so positional fallback never duplicates them
        explicit: list[str | None] = []
        for cand in updated:
            cid = cand.id.strip()
            if cid in existing_ids and cid not in used_ids:
                explicit.append(cid)
                used_ids.add(cid)
            else:
                explicit.append(None)
        out: list[StepItem] = []
        for orig, cand, reserved in zip(existing, updated, explicit):
            if reserved is not None:
                keep_id = reserved
            elif orig.id and orig.id not in used_ids:
                keep_id = orig.id
                used_ids.add(keep_id)
            else:
                keep_id = ""
            out.append(cand.model_copy(update={"id": keep_id}))
        return out
    return updated


def _preserve_prep_task_metadata(
    existing: list[PrepTaskItem], updated: list[PrepTaskItem]
) -> list[PrepTaskItem]:
    """Restore stable prep_* IDs and ingredient_ids if an audit rewrite omits them."""
    if not existing:
        return updated
    by_id = {p.id: p for p in existing if p.id}
    by_key: dict[tuple[str, str], PrepTaskItem] = {}
    for p in existing:
        key = (p.text.strip().lower(), p.bowl.strip().lower())
        if key not in by_key:
            by_key[key] = p

    used_ids: set[str] = set()
    out: list[PrepTaskItem] = []
    for cand in updated:
        matched = by_id.get(cand.id.strip()) if cand.id.strip() else None
        if matched is None:
            matched = by_key.get((cand.text.strip().lower(), cand.bowl.strip().lower()))
        if matched is not None:
            patch: dict[str, object] = {}
            if (not cand.id.strip()) and matched.id and matched.id not in used_ids:
                patch["id"] = matched.id
            if not cand.ingredient_ids and matched.ingredient_ids:
                patch["ingredient_ids"] = list(matched.ingredient_ids)
            if not cand.bowl_color and cand.bowl and matched.bowl_color:
                patch["bowl_color"] = matched.bowl_color
            if cand.estimated_minutes is None and matched.estimated_minutes is not None:
                patch["estimated_minutes"] = matched.estimated_minutes
            merged = cand.model_copy(update=patch) if patch else cand
            if merged.id:
                used_ids.add(merged.id)
            out.append(merged)
        else:
            if cand.id:
                used_ids.add(cand.id)
            out.append(cand)
    return out


async def verify_and_reconcile_modes(
    llm_cfg: llm_client.LLMConfig,
    data: RecipeData,
    *,
    original_source: str | None = None,
    authoritative: AuthoritativeMode = "both",
) -> tuple[RecipeData, bool, list[str]]:
    """Run a low-temperature parity audit comparing Mise en Place vs Cookbook Prose (and source).

    Fail-safe: if the audit LLM call errors, returns the already-sanitized input with
    parity_verified=False so ingest/draft/regenerate never fail solely due to the second pass.
    """
    normalized = ensure_item_ids(data)
    if normalized.steps:
        normalized = normalized.model_copy(
            update={"steps": _sanitize_mise_steps(normalized.steps, normalized.prep_tasks)}
        )

    # Skip LLM audit if cookbook_steps wasn't generated at all
    if not normalized.cookbook_steps:
        return normalized, False, []

    recipe_md = format_recipe_markdown(normalized, 1, "Candidate")
    user_parts = [f"AUTHORITATIVE = {authoritative}\n", recipe_md]
    if original_source and original_source.strip():
        snippet = original_source.strip()
        if len(snippet) > 5000:
            snippet = snippet[:5000] + "\n...[truncated]"
        user_parts.append(f"\n## Original Source\n{snippet}")

    try:
        audit = await llm_client.chat_structured(
            config=llm_cfg,
            messages=[
                {"role": "system", "content": _PARITY_AUDIT_SYSTEM_PROMPT},
                {"role": "user", "content": "\n".join(user_parts)},
            ],
            response_model=_ParityAuditEnvelope,
            temperature=0.1,
        )
    except llm_client.LLMError as exc:
        logger.warning("Mode parity audit failed; keeping Pass 1 output: %s", exc)
        return normalized, False, []

    if audit.matches:
        return normalized, True, []

    updates: dict[str, object] = {}
    if authoritative in ("both", "cookbook"):
        if audit.corrected_prep_tasks:
            updates["prep_tasks"] = _preserve_prep_task_metadata(
                normalized.prep_tasks, audit.corrected_prep_tasks
            )
        if audit.corrected_steps:
            updates["steps"] = _preserve_step_ids(normalized.steps, audit.corrected_steps)
    if authoritative in ("both", "mise_en_place"):
        if audit.corrected_cookbook_steps:
            updates["cookbook_steps"] = _preserve_step_ids(
                normalized.cookbook_steps, audit.corrected_cookbook_steps
            )

    if not updates:
        return normalized, False, audit.discrepancies

    merged = normalized.model_copy(update=updates)
    if merged.steps:
        merged = merged.model_copy(
            update={"steps": _sanitize_mise_steps(merged.steps, merged.prep_tasks)}
        )
    reconciled = ensure_item_ids(merged)
    return reconciled, True, audit.discrepancies


async def sync_recipe_modes(
    llm_cfg: llm_client.LLMConfig,
    data: RecipeData,
    source_mode: Literal["cookbook", "mise_en_place"],
) -> tuple[RecipeData, bool, list[str]]:
    """Regenerate the opposite mode from the user-edited authoritative mode and parity-verify."""
    base = ensure_item_ids(data)

    if source_mode == "mise_en_place":
        # Strip any stale cookbook_steps from the prompt input so generation strictly follows Mise en Place
        source_only_md = format_recipe_markdown(
            base.model_copy(update={"cookbook_steps": []}), 1, "Edited"
        )
        env = await llm_client.chat_structured(
            config=llm_cfg,
            messages=[
                {"role": "system", "content": _SYNC_TO_COOKBOOK_PROMPT},
                {"role": "user", "content": source_only_md},
            ],
            response_model=_SyncToCookbookEnvelope,
            temperature=0.2,
        )
        if not env.cookbook_steps:
            raise llm_client.LLMError("AI did not return any Cookbook Prose steps to sync.")
        next_cookbook = _preserve_step_ids(base.cookbook_steps, env.cookbook_steps)
        candidate = base.model_copy(
            update={
                "cookbook_steps": next_cookbook,
                "mode_sync_stale": "",
            }
        )
        reconciled, verified, notes = await verify_and_reconcile_modes(
            llm_cfg,
            candidate,
            authoritative="mise_en_place",
        )
        return reconciled.model_copy(update={"mode_sync_stale": ""}), verified, notes

    # source_mode == "cookbook": strip any stale prep_tasks/steps from prompt input so generation
    # strictly follows the user-edited Cookbook Method + Ingredients.
    source_only_md = format_recipe_markdown(
        base.model_copy(update={"prep_tasks": [], "steps": []}), 1, "Edited"
    )
    env = await llm_client.chat_structured(
        config=llm_cfg,
        messages=[
            {"role": "system", "content": _SYNC_TO_MISE_EN_PLACE_PROMPT},
            {"role": "user", "content": source_only_md},
        ],
        response_model=_SyncToMiseEnPlaceEnvelope,
        temperature=0.2,
    )
    if not env.steps:
        raise llm_client.LLMError("AI did not return any cooking steps to sync.")
    next_prep = env.prep_tasks
    candidate_steps = _sanitize_mise_steps(
        _preserve_step_ids(base.steps, env.steps),
        next_prep,
    )
    candidate = base.model_copy(
        update={
            "prep_tasks": next_prep,
            "steps": candidate_steps,
            "mode_sync_stale": "",
        }
    )
    reconciled, verified, notes = await verify_and_reconcile_modes(
        llm_cfg,
        candidate,
        authoritative="cookbook",
    )
    return reconciled.model_copy(update={"mode_sync_stale": ""}), verified, notes
