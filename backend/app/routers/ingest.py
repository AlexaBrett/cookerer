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
    PrepTaskItem,
    RecipeData,
    ensure_item_ids,
)
from app.services import gemini_client, llm_client, scraper, social_extractor, whisper_client
from app.services.context_builder import format_recipe_markdown

router = APIRouter(tags=["ingest"])

_PARSE_SYSTEM_PROMPT = """You are a precise culinary recipe extractor.
Convert the user's raw recipe text (which may be a messy Instagram caption, blog post, notes, or scraped webpage) into clean, structured recipe JSON matching the schema.

Rules:
- Split every ingredient cleanly into `amount`, `unit`, `item`, `notes` (prep details like "finely minced", "room temperature"), and optional `group` (like "Sauce", "Marinade", "Base"). Leave `id` empty (the system assigns IDs).
- Extract `prep_tasks` for Mise en Place: list concrete pre-cooking prep tasks the cook should do BEFORE turning on the heat (chopping, mincing, measuring sauces/spices, preheating oven, boiling water, patting meat dry).
- Organize `prep_tasks` into separate logical **Prep Bowls** using `bowl` (short label like "Whole Spices", "Aromatics", "Spice Mix", "Sauce & Liquids", "Finishing & Garnish", "Equipment & Heat") so ingredients that enter the pan at the same cooking stage share a bowl.
- Assign each distinct bowl a consistent `bowl_color` chosen from: `terracotta`, `amber`, `sage`, `sky`, `plum`, `rose` (use different colors across different bowls, and the same `bowl_color` for every task in the same `bowl`). Order tasks grouped by bowl in cooking order.
- Also support Prep-as-You-Go timing on every prep task: set realistic `estimated_minutes` (integer minutes, e.g. 2, 5, 10) and `jit_placement` (`"upfront"` or `"during_step"`). Use `"during_step"` ONLY for prep needed in a LATER step that can comfortably be done during an earlier PASSIVE timed step (simmering, boiling, roasting, baking, resting — NEVER during active searing/stir-frying/stirring) AND only when the combined `estimated_minutes` of tasks assigned to that step safely fits within ~75% of that step's `timer_minutes` (never in a <5 min gap; leave at least 2 min buffer). When `jit_placement` is `"during_step"`, set `jit_step_id` to that earlier passive step's 1-based step number (e.g. `"2"`). Put everything needed right away or too long for available passive gaps as `jit_placement: "upfront"` with `jit_step_id: ""`.
- Keep `steps` clear, concise, and actionable. Set `timer_minutes` (integer minutes) when a step specifies a concrete wait/cook duration.
- Generate 2-5 concise lowercase `tags` (e.g. "pasta", "quick", "weeknight", "vegetarian").
- Do not invent ingredients that aren't implied or stated in the source."""


class _PrepTasksEnvelope(BaseModel):
    prep_tasks: list[PrepTaskItem] = Field(default_factory=list)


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
            except (whisper_client.WhisperError, gemini_client.GeminiError) as exc:
                raise HTTPException(status_code=502, detail=str(exc)) from exc
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
        else:
            try:
                raw_text, jsonld_node = await scraper.fetch_url_content(url)
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
    elif url:
        source_url = url

    provider_tag = llm_cfg.provider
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
        return IngestParseResponse(
            source_type="url" if source_type == "url" else "paste",
            source_url=source_url,
            source_raw=raw_text,
            extraction_method=extraction_method,
            data=ensure_item_ids(parsed),
        )
    except llm_client.LLMError as exc:
        if jsonld_node is not None:
            try:
                fallback = scraper.jsonld_to_recipe_data(jsonld_node)
                return IngestParseResponse(
                    source_type="url",
                    source_url=source_url,
                    source_raw=raw_text,
                    extraction_method="jsonld_fallback",
                    data=fallback,
                )
            except Exception as fb_exc:
                raise HTTPException(
                    status_code=422,
                    detail=f"AI provider unavailable and JSON-LD fallback failed: {fb_exc}",
                ) from fb_exc
        raise HTTPException(status_code=502, detail=str(exc)) from exc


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
        "Generate a practical Mise en Place checklist for this recipe organized into separate Prep Bowls: "
        "every chopping, measuring, mixing, marinating, and preheating task the cook should complete BEFORE "
        "starting active cooking. Group tasks that go into the pan at the same stage into the same `bowl` "
        "(short label like 'Whole Spices', 'Aromatics', 'Spice Mix', 'Sauce Base', 'Finishing & Garnish', "
        "'Equipment & Heat'), and assign each distinct bowl a unique `bowl_color` from: "
        "`terracotta`, `amber`, `sage`, `sky`, `plum`, `rose` (same `bowl_color` for tasks sharing a `bowl`). "
        "Reference the exact ingredient IDs (e.g. ing_xxxx) in `ingredient_ids` whenever a task prepares or "
        "measures those ingredients. Also set Prep-as-You-Go timing on every task: realistic `estimated_minutes` "
        "(integer minutes) and `jit_placement` ('upfront' or 'during_step'). Use 'during_step' ONLY for prep "
        "needed in a LATER step that can comfortably happen during an earlier PASSIVE timed step (simmering, "
        "boiling, roasting, baking, resting — never active searing or constant stirring) and ONLY when the "
        "combined `estimated_minutes` assigned to that step safely fits within ~75% of its timer (at least 2 min "
        "buffer, never in a <5 min gap). When `jit_placement` is 'during_step', set `jit_step_id` to that earlier "
        "passive step's exact `step_xxxx` ID from the recipe. Everything needed immediately or too long for a safe "
        "passive gap must be `jit_placement: 'upfront'` with `jit_step_id: ''`. Keep each task crisp and actionable, "
        "ordered by cooking stage."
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

    normalized = ensure_item_ids(data.model_copy(update={"prep_tasks": envelope.prep_tasks}))
    return MiseEnPlaceGenerateResponse(prep_tasks=normalized.prep_tasks)
