from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.config import get_effective_ollama_config
from app.db import get_db
from app.models import Recipe, RecipeVersion
from app.schemas import (
    IngestParseRequest,
    IngestParseResponse,
    MiseEnPlaceGenerateRequest,
    MiseEnPlaceGenerateResponse,
    PrepTaskItem,
    RecipeData,
    ensure_item_ids,
)
from app.services import ollama_client, scraper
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


@router.post("/ingest/parse", response_model=IngestParseResponse)
async def parse_recipe(payload: IngestParseRequest, db: Session = Depends(get_db)):
    raw_text = payload.text.strip()
    url = payload.url.strip()

    if not raw_text and not url:
        raise HTTPException(status_code=400, detail="Provide either recipe text or a URL to parse.")

    source_type: str = "paste"
    source_url: str | None = None
    jsonld_node: dict | None = None

    if url and not raw_text:
        source_type = "url"
        source_url = url
        try:
            raw_text, jsonld_node = await scraper.fetch_url_content(url)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
    elif url:
        source_url = url

    base_url, model = get_effective_ollama_config(db)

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
        extraction_method = "jsonld+ollama" if jsonld_node else "ollama"
        return IngestParseResponse(
            source_type="url" if source_type == "url" else "paste",
            source_url=source_url,
            source_raw=raw_text,
            extraction_method=extraction_method,
            data=ensure_item_ids(parsed),
        )
    except ollama_client.OllamaError as exc:
        # If we already have Schema.org JSON-LD, degrade gracefully instead of failing!
        if jsonld_node is not None:
            fallback = scraper.jsonld_to_recipe_data(jsonld_node)
            return IngestParseResponse(
                source_type="url",
                source_url=source_url,
                source_raw=raw_text,
                extraction_method="jsonld_fallback",
                data=fallback,
            )
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post(
    "/recipes/{recipe_id}/mise-en-place/generate",
    response_model=MiseEnPlaceGenerateResponse,
)
async def generate_mise_en_place(
    recipe_id: str,
    payload: MiseEnPlaceGenerateRequest,
    db: Session = Depends(get_db),
):
    recipe = db.get(Recipe, recipe_id)
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found.")

    version_id = payload.version_id or recipe.current_version_id
    version = db.get(RecipeVersion, version_id) if version_id else None
    if not version or version.recipe_id != recipe.id:
        raise HTTPException(status_code=404, detail="Recipe version not found.")

    data = RecipeData.model_validate(version.data_json)
    recipe_md = format_recipe_markdown(data, version.version_number, version.label)

    base_url, model = get_effective_ollama_config(db)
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
