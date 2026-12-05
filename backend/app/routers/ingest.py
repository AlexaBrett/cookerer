from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import selectinload

import app.db as db_module
from app.config import get_effective_ollama_config, get_effective_whisper_config, settings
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
from app.services import ollama_client, scraper, social_extractor, whisper_client
from app.services.context_builder import format_recipe_markdown

router = APIRouter(tags=["ingest"])

_PARSE_SYSTEM_PROMPT = """You are a precise culinary recipe extractor.
Convert the user's raw recipe text (which may be a messy Instagram caption, blog post, notes, or scraped webpage) into clean, structured recipe JSON matching the schema.

Rules:
- Split every ingredient cleanly into `amount`, `unit`, `item`, `notes` (prep details like "finely minced", "room temperature"), and optional `group` (like "Sauce", "Marinade", "Base"). Leave `id` empty (the system assigns IDs).
- Extract `prep_tasks` for Mise en Place: list concrete pre-cooking prep tasks the cook should do BEFORE turning on the heat (chopping, mincing, measuring sauces/spices, preheating oven, boiling water, patting meat dry). Order them logically.
- Keep `steps` clear, concise, and actionable. Set `timer_minutes` (integer minutes) when a step specifies a concrete wait/cook duration.
- Generate 2-5 concise lowercase `tags` (e.g. "pasta", "quick", "weeknight", "vegetarian").
- Do not invent ingredients that aren't implied or stated in the source."""


class _PrepTasksEnvelope(BaseModel):
    prep_tasks: list[PrepTaskItem] = Field(default_factory=list)


def _read_ingest_configs() -> tuple[str, str, str, str]:
    db = db_module.SessionLocal()
    try:
        ollama_url, ollama_model = get_effective_ollama_config(db)
        whisper_url, whisper_model = get_effective_whisper_config(db)
        return ollama_url, ollama_model, whisper_url, whisper_model
    finally:
        db.close()


def _load_recipe_for_prep(recipe_id: str, version_id: str | None) -> tuple[RecipeData, str, str, str]:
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
        base_url, model = get_effective_ollama_config(db)
        return data, recipe_md, base_url, model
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

    base_url, model, whisper_base_url, whisper_model = await asyncio.to_thread(_read_ingest_configs)

    if url and not raw_text:
        source_type = "url"
        source_url = url
        if social_extractor.is_social_video_url(url):
            try:
                social_res = await social_extractor.extract_social_recipe_text(
                    url,
                    whisper_base_url=whisper_base_url,
                    whisper_model=whisper_model,
                    transcribe_mode=payload.transcribe_mode,
                    cookies_path=settings.ytdlp_cookies_path,
                )
                raw_text = social_res.text
                social_method = social_res.extraction_method
            except whisper_client.WhisperError as exc:
                raise HTTPException(status_code=502, detail=str(exc)) from exc
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
        else:
            try:
                raw_text, jsonld_node = await scraper.fetch_url_content(url)
            except whisper_client.WhisperError as exc:
                raise HTTPException(status_code=502, detail=str(exc)) from exc
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
    elif url:
        source_url = url

    try:
        parsed = await ollama_client.chat_structured(
            base_url=base_url,
            model=model,
            messages=[
                {"role": "system", "content": _PARSE_SYSTEM_PROMPT},
                {"role": "user", "content": raw_text},
            ],
            response_model=RecipeData,
            temperature=0.1,
        )
        if social_method:
            extraction_method = f"{social_method}+ollama"
        elif jsonld_node:
            extraction_method = "jsonld+ollama"
        else:
            extraction_method = "ollama"
        return IngestParseResponse(
            source_type="url" if source_type == "url" else "paste",
            source_url=source_url,
            source_raw=raw_text,
            extraction_method=extraction_method,
            data=ensure_item_ids(parsed),
        )
    except ollama_client.OllamaError as exc:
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
                    detail=f"Ollama unavailable and JSON-LD fallback failed: {fb_exc}",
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
    data, recipe_md, base_url, model = await asyncio.to_thread(
        _load_recipe_for_prep, recipe_id, payload.version_id
    )

    prompt = (
        "Generate a practical Mise en Place checklist for this recipe: every chopping, measuring, "
        "mixing, marinating, and preheating task the cook should complete BEFORE starting active cooking. "
        "Reference the exact ingredient IDs (e.g. ing_xxxx) in `ingredient_ids` when applicable. "
        "Keep each task crisp and actionable."
    )

    try:
        envelope = await ollama_client.chat_structured(
            base_url=base_url,
            model=model,
            messages=[
                {"role": "system", "content": prompt},
                {"role": "user", "content": recipe_md},
            ],
            response_model=_PrepTasksEnvelope,
            temperature=0.2,
        )
    except ollama_client.OllamaError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    normalized = ensure_item_ids(data.model_copy(update={"prep_tasks": envelope.prep_tasks}))
    return MiseEnPlaceGenerateResponse(prep_tasks=normalized.prep_tasks)
