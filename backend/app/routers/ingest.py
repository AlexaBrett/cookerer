from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import selectinload

import app.db as db_module
from app.config import LLMConfig, get_effective_llm_config, get_effective_whisper_config, settings
from app.models import Recipe
from app.schemas import (
    IngestParseRequest,
    IngestParseResponse,
    MiseEnPlaceGenerateRequest,
    MiseEnPlaceGenerateResponse,
    ModeSyncRequest,
    ModeSyncResponse,
    PrepTaskItem,
    RecipeData,
    StepItem,
    ensure_item_ids,
    get_bowl_letter_map,
    sanitize_step_bowl_refs,
)
from app.services import (
    gemini_client,
    image_store,
    llm_client,
    mode_parity,
    scraper,
    social_extractor,
    whisper_client,
)
from app.services.context_builder import format_recipe_markdown

router = APIRouter(tags=["ingest"])

_PARSE_SYSTEM_PROMPT = """You are a precise culinary recipe extractor.
Convert the user's raw recipe text (which may be a messy Instagram caption, blog post, notes, or scraped webpage) into clean, structured recipe JSON matching the schema.

Rules:
- Split every ingredient cleanly into `amount`, `unit`, `item`, `notes` (prep details like "finely minced", "room temperature"), and optional `group` (like "Sauce", "Marinade", "Base"). Leave `id` empty (the system assigns IDs).
- Extract `prep_tasks` for Mise en Place organized by **individual physical Prep Bowls / containers**:
  - **1 `bowl` = 1 literal physical bowl, ramekin, jug, or container** whose contents can sit **together in the exact same vessel** and go into the pan at the **exact same moment**.
  - **NEVER bundle separate containers into one broad category** (do NOT create vague buckets like "Vegetables & Aromatics", "Spice Mix & Sauce Base", or "Creamy Base" with text saying "keep in separate containers"). Split every separate addition into its own concrete bowl (e.g. `"Onion & Carrot"`, `"Garlic & Ginger"`, `"Whole Spices"`, `"Ground Spices"`, `"Yoghurt"`, `"Coconut Cream"`, `"Single Cream & Finishing Spices"`, `"Garnish"`).
  - **Keep each `text` crisp and scannable** — 1 short ingredient/prep bullet per item (e.g. `"Finely dice 2 large onions"` and `"Peel & finely grate 1 small carrot"` as separate short items inside `bowl: "Onion & Carrot"`). Omit redundant phrasing like `"place in a small bowl"` or `"into separate containers"` because the `bowl` card already IS the bowl.
  - Order tasks grouped by `bowl` strictly in the order the cook will grab each bowl during cooking. Bowls are automatically lettered in order of first appearance: first distinct bowl = `Bowl A`, second = `Bowl B`, third = `Bowl C`, etc.
  - Assign each distinct `bowl` a `bowl_color` from: `terracotta`, `amber`, `sage`, `teal`, `sky`, `indigo`, `plum`, `rose` (rotate through unused colors before repeating; every task in the same `bowl` must share the exact same `bowl_color`).
- Also support **Prep-as-You-Go** (when Mise en Place mode is turned OFF) on every prep task:
  - Set realistic `estimated_minutes` (integer minutes, including marinating/soaking durations) and `jit_placement` (`"upfront"` or `"during_step"`).
  - **NON-MISE-EN-PLACE COMPLETENESS CHECK:** When Mise en Place is OFF, the cook follows ONLY `Before You Start` (`upfront`) + `steps` (with inline `during_step` prep). NEVER omit mandatory ahead-of-time processes (marinating, brining, soaking, chilling/proofing dough, preheating oven) — they MUST always be `jit_placement: "upfront"` with realistic `estimated_minutes` (never skipped, never tucked into a mid-cook gap!).
  - Use `"during_step"` ONLY for prep needed in a **STRICTLY LATER** step (`target_step_number < first_step_using_this_prep`) that can comfortably be done during an earlier PASSIVE timed step (simmering, boiling, roasting, baking, resting — NEVER during active searing/stir-frying/stirring, and NEVER during the same step that uses it or any later step) AND only when the combined `estimated_minutes` of tasks assigned to that step safely fits within ~75% of that step's `timer_minutes` (never in a <5 min gap; leave at least 2 min buffer). When `jit_placement` is `"during_step"`, set `jit_step_id` to that earlier passive step's 1-based step number (e.g. `"2"`). Put everything needed right away or too long for available passive gaps as `jit_placement: "upfront"` with `jit_step_id: ""`.
- Keep `steps` clear, concise, and actionable (Mise en Place view). Set `timer_minutes` (integer minutes) when a step specifies a concrete wait/cook duration. Whenever a step instructs adding or using the contents of a prep bowl, include its letter in brackets right after the ingredient(s) — e.g. `"Add the whole spices (Bowl B) and sizzle 30 seconds"`, `"Stir in the onion and carrot (Bowl C)"`. Always use the exact format `(Bowl A)`, `(Bowl B)`, `(Bowl C)` matching the sequential order of distinct bowls in `prep_tasks` (use separate brackets like `(Bowl D)` and `(Bowl E)` if two bowls are added in one step).
- ALSO generate `cookbook_steps` (traditional **cookbook-style prose** used when Mise en Place mode is OFF):
  - Write flowing, natural numbered cookbook steps that preserve 100% of ingredients, split quantities, temperatures, timers, resting times, and garnishes — NEVER omit mandatory advance prep like marinating, brining, soaking, refrigerating/chilling, proofing, thawing, or preheating (give those clear early numbered steps with exact durations!).
  - Weave remaining prep naturally into the chronology (heavy prep before heating the pan; light prep like mincing garlic or chopping garnish woven into earlier passive timed steps, NEVER cramming heavy prep into a short or actively stirred step).
  - NEVER include `(Bowl A)`, `(Bowl B)`, or any prep-bowl letters/jargon inside `cookbook_steps`.
  - Set `timer_minutes` (integer minutes) on timed steps just like `steps`.
- Generate 2-5 concise lowercase `tags` (e.g. "pasta", "quick", "weeknight", "vegetarian").
- Do not invent ingredients that aren't implied or stated in the source."""


class _PrepTasksEnvelope(BaseModel):
    prep_tasks: list[PrepTaskItem] = Field(default_factory=list)
    steps: list[StepItem] = Field(
        default_factory=list,
        description="The recipe's exact steps (preserving each step's id, timer_minutes, and instruction), updated only to include '(Bowl A)', '(Bowl B)', etc. where each bowl's contents are added.",
    )
    cookbook_steps: list[StepItem] = Field(
        default_factory=list,
        description="Flowing traditional cookbook-style numbered prose steps (NO bowl letters) preserving 100% of ingredients, advance prep (marinating/soaking/preheating), timings, and garnishes.",
    )


def _merge_bowl_annotated_steps(
    original_steps: list[StepItem],
    proposed_steps: list[StepItem],
    valid_letters: set[str],
) -> list[StepItem] | None:
    """Safely merge AI-annotated step texts onto existing steps without losing IDs, timers, or order."""
    if not original_steps or not proposed_steps:
        return None

    proposed_by_id = {s.id.strip(): s for s in proposed_steps if s.id and s.id.strip()}
    paired: list[tuple[StepItem, StepItem]] = []
    if all(orig.id in proposed_by_id for orig in original_steps):
        paired = [(orig, proposed_by_id[orig.id]) for orig in original_steps]
    elif len(proposed_steps) == len(original_steps):
        paired = list(zip(original_steps, proposed_steps, strict=True))
    else:
        return None

    merged: list[StepItem] = []
    for orig, prop in paired:
        cleaned = sanitize_step_bowl_refs(prop.text, valid_letters) if prop.text.strip() else orig.text
        merged.append(
            orig.model_copy(update={"text": cleaned or orig.text})
        )
    return merged


def _read_ingest_configs() -> tuple[LLMConfig, str, str]:
    db = db_module.SessionLocal()
    try:
        llm_cfg = get_effective_llm_config(db)
        whisper_url, whisper_model = get_effective_whisper_config(db)
        return llm_cfg, whisper_url, whisper_model
    finally:
        db.close()


def _load_recipe_for_prep(recipe_id: str, version_id: str | None) -> tuple[RecipeData, str, LLMConfig]:
    db = db_module.SessionLocal()
    try:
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

        ver_by_id = {v.id: v for v in versions}
        if version_id:
            version = ver_by_id.get(version_id)
            if not version:
                raise HTTPException(status_code=404, detail="Recipe version not found.")
        else:
            version = ver_by_id.get(recipe.current_version_id or "") or versions[-1]

        data = RecipeData.model_validate(version.data_json)
        recipe_md = format_recipe_markdown(data, version.version_number, version.label)
        llm_cfg = get_effective_llm_config(db)
        return data, recipe_md, llm_cfg
    finally:
        db.close()


@router.post("/ingest/parse", response_model=IngestParseResponse)
async def parse_recipe(payload: IngestParseRequest):
    raw_text = payload.text.strip()
    url = payload.url.strip()

    if not raw_text and not url:
        raise HTTPException(status_code=400, detail="Provide either recipe text or a URL to parse.")

    source_type: str = "paste"
    source_url: str | None = None
    jsonld_node: dict | None = None
    social_method: str | None = None
    candidate_image_url: str | None = None

    llm_cfg, whisper_base_url, whisper_model = await asyncio.to_thread(_read_ingest_configs)

    if url and not raw_text:
        source_type = "url"
        source_url = url
        if social_extractor.is_social_video_url(url):
            # When active provider is Gemini and Whisper isn't configured, let Gemini transcribe Reel audio natively
            gemini_audio_key = llm_cfg.gemini_api_key if llm_cfg.provider == "gemini" else ""
            try:
                social_res = await social_extractor.extract_social_recipe_text(
                    url,
                    whisper_base_url=whisper_base_url,
                    whisper_model=whisper_model,
                    gemini_api_key=gemini_audio_key,
                    gemini_model=llm_cfg.gemini_model,
                    transcribe_mode=payload.transcribe_mode,
                    cookies_path=settings.ytdlp_cookies_path,
                )
                raw_text = social_res.text
                social_method = social_res.extraction_method
                candidate_image_url = social_res.thumbnail_url
            except (whisper_client.WhisperError, gemini_client.GeminiError) as exc:
                raise HTTPException(status_code=502, detail=str(exc)) from exc
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
        else:
            try:
                raw_text, jsonld_node, candidate_image_url = await scraper.fetch_url_with_image(url)
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
    elif url:
        source_url = url

    async def _fetch_thumbnail_best_effort() -> str | None:
        img_url = candidate_image_url
        if not img_url and source_url and source_type == "paste":
            try:
                if social_extractor.is_social_video_url(source_url):
                    img_url = await social_extractor.extract_social_thumbnail_url(
                        source_url, cookies_path=settings.ytdlp_cookies_path
                    )
                else:
                    img_url = await scraper.fetch_image_url_from_page(source_url)
            except Exception:
                img_url = None
        if not img_url:
            return None
        return await image_store.download_and_store_image(img_url, referer=source_url)

    thumb_task: asyncio.Task[str | None] | None = (
        asyncio.create_task(_fetch_thumbnail_best_effort())
        if (candidate_image_url or source_url)
        else None
    )

    async def _resolve_thumbnail() -> tuple[str | None, str | None]:
        if thumb_task is None:
            return None, None
        try:
            fname = await thumb_task
        except Exception:
            fname = None
        return fname, image_store.image_url_for(fname)

    provider_tag = llm_cfg.provider
    returned_image = False
    try:
        parsed = await llm_client.chat_structured(
            config=llm_cfg,
            messages=[
                {"role": "system", "content": _PARSE_SYSTEM_PROMPT},
                {"role": "user", "content": raw_text},
            ],
            response_model=RecipeData,
            temperature=0.1,
        )
        if social_method:
            extraction_method = f"{social_method}+{provider_tag}"
        elif jsonld_node:
            extraction_method = f"jsonld+{provider_tag}"
        else:
            extraction_method = provider_tag
        normalized_parsed = ensure_item_ids(parsed)
        valid_letters = set(get_bowl_letter_map(normalized_parsed.prep_tasks).values())
        if normalized_parsed.steps:
            normalized_parsed = normalized_parsed.model_copy(
                update={
                    "steps": [
                        s.model_copy(
                            update={"text": sanitize_step_bowl_refs(s.text, valid_letters) or s.text}
                        )
                        for s in normalized_parsed.steps
                    ]
                }
            )
        reconciled, _, _ = await mode_parity.verify_and_reconcile_modes(
            llm_cfg,
            normalized_parsed,
            original_source=raw_text,
            authoritative="both",
        )
        image_filename, image_url = await _resolve_thumbnail()
        returned_image = True
        return IngestParseResponse(
            source_type="url" if source_type == "url" else "paste",
            source_url=source_url,
            source_raw=raw_text,
            extraction_method=extraction_method,
            image_filename=image_filename,
            image_url=image_url,
            data=reconciled.model_copy(update={"mode_sync_stale": ""}),
        )
    except llm_client.LLMError as exc:
        if jsonld_node is not None:
            try:
                fallback = scraper.jsonld_to_recipe_data(jsonld_node)
                image_filename, image_url = await _resolve_thumbnail()
                returned_image = True
                return IngestParseResponse(
                    source_type="url",
                    source_url=source_url,
                    source_raw=raw_text,
                    extraction_method="jsonld_fallback",
                    image_filename=image_filename,
                    image_url=image_url,
                    data=fallback,
                )
            except Exception as fb_exc:
                raise HTTPException(
                    status_code=422,
                    detail=f"AI provider unavailable and JSON-LD fallback failed: {fb_exc}",
                ) from fb_exc
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    finally:
        if thumb_task is not None:
            if not thumb_task.done():
                thumb_task.cancel()
                try:
                    await thumb_task
                except (asyncio.CancelledError, Exception):
                    pass
            if not returned_image and thumb_task.done() and not thumb_task.cancelled():
                try:
                    orphan_name = thumb_task.result()
                except Exception:
                    orphan_name = None
                if orphan_name:
                    await asyncio.to_thread(image_store.delete_image_file, orphan_name)


@router.post(
    "/recipes/{recipe_id}/mise-en-place/generate",
    response_model=MiseEnPlaceGenerateResponse,
)
async def generate_mise_en_place(
    recipe_id: str,
    payload: MiseEnPlaceGenerateRequest,
):
    data, recipe_md, llm_cfg = await asyncio.to_thread(
        _load_recipe_for_prep, recipe_id, payload.version_id
    )

    prompt = (
        "Generate a practical Mise en Place checklist organized by **individual physical Prep Bowls / containers** "
        "(chopping, mincing, measuring, marinating, soaking, preheating) to complete BEFORE starting active cooking.\n"
        "CRITICAL BOWL RULES:\n"
        "- 1 `bowl` = 1 literal physical bowl, ramekin, jug, or vessel whose contents sit TOGETHER in the exact same "
        "container and enter the pan at the EXACT SAME moment.\n"
        "- NEVER group items that must stay in separate containers or enter at different steps into a broad category "
        "like 'Vegetables & Aromatics', 'Spice Mix & Sauce Base', or 'Creamy Base'. Split every separate addition "
        "into its own concrete bowl (e.g. 'Chicken Marinade', 'Whole Spices', 'Onion & Carrot', 'Garlic & Ginger', "
        "'Ground Spices', 'Cashew Soak', 'Tomato & Stock', 'Yoghurt', 'Coconut Cream', 'Finishing Cream & Spices', "
        "'Garnish').\n"
        "- Write 1 short, scannable ingredient/action per task item inside its bowl (e.g. 'Finely dice 2 large onions' "
        "and 'Peel & finely grate 1 small carrot' as two short bullets inside 'Onion & Carrot'). NEVER write filler "
        "like 'place together in a small bowl' or 'into separate containers' inside `text` — the bowl card IS the bowl.\n"
        "- Order bowls strictly in the sequence the cook grabs them during cooking. Bowls are automatically lettered "
        "in order of first appearance: 1st distinct bowl = Bowl A, 2nd = Bowl B, 3rd = Bowl C, etc.\n"
        "- Assign each distinct `bowl` a `bowl_color` from: `terracotta`, `amber`, `sage`, `teal`, `sky`, `indigo`, "
        "`plum`, `rose` (rotate through unused colors before repeating; every task in the same `bowl` MUST share the "
        "exact same `bowl_color`).\n"
        "- Reference exact ingredient IDs (e.g. ing_xxxx) in `ingredient_ids` for each task.\n"
        "- ALSO return `steps`: copy EVERY existing step from the recipe in the exact same order, keeping each step's "
        "exact `id` (e.g. step_xxxx), `timer_minutes`, and cooking instructions, and ONLY insert `(Bowl A)`, `(Bowl B)`, "
        "`(Bowl C)` in brackets right where each prep bowl's contents are added or used (replacing any outdated bowl "
        "references). Use separate brackets like `(Bowl D)` and `(Bowl E)` if two bowls are added in the same step.\n"
        "- Also set **Prep-as-You-Go** timing on every task (used when Mise en Place mode is OFF): realistic "
        "`estimated_minutes` (integer minutes, including marinating/soaking durations) and `jit_placement` "
        "('upfront' or 'during_step').\n"
        "- NON-MISE-EN-PLACE COMPLETENESS CHECK: When Mise en Place is OFF, the cook follows ONLY `Before You Start` "
        "(`upfront`) + `steps` (with inline `during_step` prep). NEVER omit mandatory ahead-of-time work (marinating, "
        "brining, soaking, chilling/proofing dough, preheating oven) — those MUST ALWAYS be `jit_placement: 'upfront'` "
        "with `jit_step_id: ''` so they are never skipped. Double-check that every prep action required by any step "
        "is accounted for before that step runs.\n"
        "- STRICT ORDERING & TIME BUDGET: Use 'during_step' ONLY for prep needed in a STRICTLY LATER step (never "
        "the same step that uses it or any later step) that comfortably fits during an earlier PASSIVE timed step "
        "(simmering, boiling, roasting, baking, resting — never active searing or constant stirring) AND only when "
        "the combined `estimated_minutes` assigned to that step safely fits within ~75% of its timer (at least 2 min "
        "buffer, never in a <5 min gap). When `jit_placement` is 'during_step', set `jit_step_id` to that earlier "
        "passive step's exact `step_xxxx` ID. Everything needed immediately or too long for a safe passive gap must "
        "be `jit_placement: 'upfront'` with `jit_step_id: ''`.\n"
        "- ALSO return `cookbook_steps` (flowing traditional cookbook-style numbered prose for when Mise en Place "
        "mode is OFF): preserve 100% of ingredients, split quantities, advance prep (marinating, brining, soaking, "
        "chilling, preheating as clear early steps with exact durations!), cooking temperatures, timers, resting, "
        "and garnishes. Weave light prep into earlier passive timed steps naturally, put heavy prep early, and "
        "NEVER include `(Bowl A)` or bowl-letter jargon in `cookbook_steps`."
    )

    try:
        envelope = await llm_client.chat_structured(
            config=llm_cfg,
            messages=[
                {"role": "system", "content": prompt},
                {"role": "user", "content": recipe_md},
            ],
            response_model=_PrepTasksEnvelope,
            temperature=0.2,
        )
    except llm_client.LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    # Ensure existing steps have IDs, merge annotated step texts first so ensure_item_ids
    # can enforce strict bowl-usage step ordering on the updated (Bowl A) markers.
    base_with_ids = ensure_item_ids(data)
    effective_prep = envelope.prep_tasks if envelope.prep_tasks else base_with_ids.prep_tasks
    valid_letters = set(get_bowl_letter_map(effective_prep).values())
    merged_steps = _merge_bowl_annotated_steps(base_with_ids.steps, envelope.steps, valid_letters)
    has_cookbook_steps = bool(envelope.cookbook_steps)
    candidate = ensure_item_ids(
        base_with_ids.model_copy(
            update={
                "prep_tasks": effective_prep,
                "steps": merged_steps if merged_steps is not None else base_with_ids.steps,
                "cookbook_steps": (
                    envelope.cookbook_steps if has_cookbook_steps else base_with_ids.cookbook_steps
                ),
                "mode_sync_stale": "",
            }
        )
    )
    reconciled, parity_verified, parity_notes = await mode_parity.verify_and_reconcile_modes(
        llm_cfg,
        candidate,
        original_source=recipe_md,
        authoritative="both",
    )
    return MiseEnPlaceGenerateResponse(
        prep_tasks=reconciled.prep_tasks,
        steps=reconciled.steps if (merged_steps is not None or reconciled.steps != base_with_ids.steps) else None,
        cookbook_steps=reconciled.cookbook_steps if (has_cookbook_steps or reconciled.cookbook_steps) else None,
        parity_verified=parity_verified,
        parity_notes=parity_notes,
    )


@router.post("/recipes/sync-modes", response_model=ModeSyncResponse)
async def sync_recipe_modes(payload: ModeSyncRequest):
    """Regenerate the opposite viewing mode from a user-edited RecipeData and verify parity."""
    llm_cfg, _, _ = await asyncio.to_thread(_read_ingest_configs)
    try:
        synced, parity_verified, parity_notes = await mode_parity.sync_recipe_modes(
            llm_cfg, payload.data, payload.source_mode
        )
    except llm_client.LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return ModeSyncResponse(
        data=synced,
        parity_verified=parity_verified,
        parity_notes=parity_notes,
    )
