from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

import app.db as db_module
from app.config import LLMConfig, get_effective_llm_config, get_effective_whisper_config, settings
from app.routers.recipes import load_recipe_and_version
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
from app.services.prompts import (
    BOWL_STEP_REF_RULE,
    COOKBOOK_PROSE_RULES,
    JIT_PREP_RULES,
    PREP_BOWL_RULES,
    sanitize_recipe_step_bowls,
)

router = APIRouter(tags=["ingest"])

_PARSE_SYSTEM_PROMPT = (
    "You are a precise culinary recipe extractor.\n"
    "Convert the user's raw recipe text (Instagram caption, blog post, notes, or scraped webpage) into clean, "
    "structured recipe JSON matching the schema.\n\n"
    "Rules:\n"
    "- Split every ingredient cleanly into `amount`, `unit`, `item`, `notes`, and optional `group`. Leave `id` empty.\n"
    "- Extract `prep_tasks` for Mise en Place organized by **individual physical Prep Bowls / containers**:\n"
    f"{PREP_BOWL_RULES}\n"
    "- Also set **Prep-as-You-Go** fields on every prep task (when `jit_placement` is `'during_step'`, set "
    "`jit_step_id` to that earlier passive step's 1-based step number like `'2'`):\n"
    f"{JIT_PREP_RULES}\n"
    f"- Keep `steps` clear, concise, and actionable with `timer_minutes` on timed steps. {BOWL_STEP_REF_RULE}\n"
    "- ALSO generate `cookbook_steps`:\n"
    f"{COOKBOOK_PROSE_RULES}\n"
    "- Generate 2-5 concise lowercase `tags`. Do not invent ingredients absent from the source."
)

_GENERATE_PREP_PROMPT = (
    "Generate a practical Mise en Place checklist organized by **individual physical Prep Bowls / containers** "
    "(chopping, mincing, measuring, marinating, soaking, preheating) to complete BEFORE active cooking.\n"
    "CRITICAL BOWL RULES:\n"
    f"{PREP_BOWL_RULES}\n"
    "- Reference exact ingredient IDs (`ing_xxxx`) in `ingredient_ids` for each task.\n"
    "- ALSO return `steps`: copy EVERY existing step in the exact same order, keeping each step's exact `id` "
    "(`step_xxxx`), `timer_minutes`, and instructions, updating ONLY the `(Bowl A)`, `(Bowl B)` markers. "
    f"{BOWL_STEP_REF_RULE}\n"
    "- Also set **Prep-as-You-Go** timing on every task (when `jit_placement` is `'during_step'`, set `jit_step_id` "
    "to that earlier passive step's exact `step_xxxx` ID):\n"
    f"{JIT_PREP_RULES}\n"
    "- ALSO return `cookbook_steps`:\n"
    f"{COOKBOOK_PROSE_RULES}"
)


class _PrepTasksEnvelope(BaseModel):
    prep_tasks: list[PrepTaskItem] = Field(default_factory=list)
    steps: list[StepItem] = Field(default_factory=list)
    cookbook_steps: list[StepItem] = Field(default_factory=list)


def _merge_bowl_annotated_steps(
    original_steps: list[StepItem], proposed_steps: list[StepItem], valid_letters: set[str]
) -> list[StepItem] | None:
    """Safely merge AI-annotated step texts onto existing steps without losing IDs, timers, or order."""
    if not original_steps or not proposed_steps:
        return None
    proposed_by_id = {s.id.strip(): s for s in proposed_steps if s.id and s.id.strip()}
    if all(orig.id in proposed_by_id for orig in original_steps):
        paired = [(orig, proposed_by_id[orig.id]) for orig in original_steps]
    elif len(proposed_steps) == len(original_steps):
        paired = list(zip(original_steps, proposed_steps, strict=True))
    else:
        return None
    return [
        orig.model_copy(
            update={"text": (sanitize_step_bowl_refs(prop.text, valid_letters) if prop.text.strip() else orig.text) or orig.text}
        )
        for orig, prop in paired
    ]


def _read_ingest_configs() -> tuple[LLMConfig, str, str]:
    with db_module.db_session() as db:
        return get_effective_llm_config(db), *get_effective_whisper_config(db)


def _load_recipe_for_prep(recipe_id: str, version_id: str | None) -> tuple[RecipeData, str, LLMConfig]:
    with db_module.db_session() as db:
        _, _, version = load_recipe_and_version(db, recipe_id, version_id or None)
        data = RecipeData.model_validate(version.data_json)
        return data, format_recipe_markdown(data, version.version_number, version.label), get_effective_llm_config(db)


@router.post("/ingest/parse", response_model=IngestParseResponse)
async def parse_recipe(payload: IngestParseRequest):
    raw_text, url = payload.text.strip(), payload.url.strip()
    if not raw_text and not url:
        raise HTTPException(status_code=400, detail="Provide either recipe text or a URL to parse.")

    source_type, source_url = "paste", (url or None)
    jsonld_node: dict | None = None
    social_method: str | None = None
    candidate_image_url: str | None = None

    llm_cfg, whisper_base_url, whisper_model = await asyncio.to_thread(_read_ingest_configs)

    if url and not raw_text:
        source_type = "url"
        if social_extractor.is_social_video_url(url):
            try:
                social_res = await social_extractor.extract_social_recipe_text(
                    url,
                    whisper_base_url=whisper_base_url,
                    whisper_model=whisper_model,
                    gemini_api_key=llm_cfg.gemini_api_key if llm_cfg.provider == "gemini" else "",
                    gemini_model=llm_cfg.gemini_model,
                    transcribe_mode=payload.transcribe_mode,
                    cookies_path=settings.ytdlp_cookies_path,
                )
                raw_text, social_method, candidate_image_url = (
                    social_res.text,
                    social_res.extraction_method,
                    social_res.thumbnail_url,
                )
            except (whisper_client.WhisperError, gemini_client.GeminiError) as exc:
                raise HTTPException(status_code=502, detail=str(exc)) from exc
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
        else:
            try:
                raw_text, jsonld_node, candidate_image_url = await scraper.fetch_url_with_image(url)
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc

    async def _fetch_thumbnail_best_effort() -> str | None:
        img_url = candidate_image_url
        if not img_url and source_url and source_type == "paste":
            try:
                img_url = (
                    await social_extractor.extract_social_thumbnail_url(
                        source_url, cookies_path=settings.ytdlp_cookies_path
                    )
                    if social_extractor.is_social_video_url(source_url)
                    else await scraper.fetch_image_url_from_page(source_url)
                )
            except Exception:
                img_url = None
        return await image_store.download_and_store_image(img_url, referer=source_url) if img_url else None

    thumb_task = asyncio.create_task(_fetch_thumbnail_best_effort()) if (candidate_image_url or source_url) else None

    async def _resolve_thumbnail() -> tuple[str | None, str | None]:
        if thumb_task is None:
            return None, None
        try:
            fname = await thumb_task
        except Exception:
            fname = None
        return fname, image_store.image_url_for(fname)

    returned_image = False
    try:
        parsed = await llm_client.chat_structured(
            config=llm_cfg,
            messages=[{"role": "system", "content": _PARSE_SYSTEM_PROMPT}, {"role": "user", "content": raw_text}],
            response_model=RecipeData,
            temperature=0.1,
        )
        prefix = social_method or ("jsonld" if jsonld_node else "")
        extraction_method = f"{prefix}+{llm_cfg.provider}" if prefix else llm_cfg.provider
        normalized = sanitize_recipe_step_bowls(ensure_item_ids(parsed))
        reconciled, _, _ = await mode_parity.verify_and_reconcile_modes(
            llm_cfg, normalized, original_source=raw_text, authoritative="both"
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
                    status_code=422, detail=f"AI provider unavailable and JSON-LD fallback failed: {fb_exc}"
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
                    orphan = thumb_task.result()
                except Exception:
                    orphan = None
                if orphan:
                    await asyncio.to_thread(image_store.delete_image_file, orphan)


@router.post("/recipes/{recipe_id}/mise-en-place/generate", response_model=MiseEnPlaceGenerateResponse)
async def generate_mise_en_place(recipe_id: str, payload: MiseEnPlaceGenerateRequest):
    data, recipe_md, llm_cfg = await asyncio.to_thread(_load_recipe_for_prep, recipe_id, payload.version_id)
    try:
        envelope = await llm_client.chat_structured(
            config=llm_cfg,
            messages=[{"role": "system", "content": _GENERATE_PREP_PROMPT}, {"role": "user", "content": recipe_md}],
            response_model=_PrepTasksEnvelope,
            temperature=0.2,
        )
    except llm_client.LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    base = ensure_item_ids(data)
    effective_prep = envelope.prep_tasks or base.prep_tasks
    valid_letters = set(get_bowl_letter_map(effective_prep).values())
    merged_steps = _merge_bowl_annotated_steps(base.steps, envelope.steps, valid_letters)
    candidate = ensure_item_ids(
        base.model_copy(
            update={
                "prep_tasks": effective_prep,
                "steps": merged_steps if merged_steps is not None else base.steps,
                "cookbook_steps": envelope.cookbook_steps or base.cookbook_steps,
                "mode_sync_stale": "",
            }
        )
    )
    reconciled, parity_verified, parity_notes = await mode_parity.verify_and_reconcile_modes(
        llm_cfg, candidate, original_source=recipe_md, authoritative="both"
    )
    return MiseEnPlaceGenerateResponse(
        prep_tasks=reconciled.prep_tasks,
        steps=reconciled.steps if (merged_steps is not None or reconciled.steps != base.steps) else None,
        cookbook_steps=reconciled.cookbook_steps if (envelope.cookbook_steps or reconciled.cookbook_steps) else None,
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
    return ModeSyncResponse(data=synced, parity_verified=parity_verified, parity_notes=parity_notes)
