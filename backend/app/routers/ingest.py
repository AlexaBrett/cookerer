from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException

from app.schemas import (
    IngestParseRequest,
    IngestParseResponse,
    MiseEnPlaceGenerateRequest,
    MiseEnPlaceGenerateResponse,
    ModeSyncRequest,
    ModeSyncResponse,
)
from app.services import ingest_service, llm_client, mode_parity

router = APIRouter(tags=["ingest"])


@router.post("/ingest/parse", response_model=IngestParseResponse)
async def parse_recipe(payload: IngestParseRequest):
    return await ingest_service.parse_recipe_source(payload)


@router.post("/recipes/{recipe_id}/mise-en-place/generate", response_model=MiseEnPlaceGenerateResponse)
async def generate_mise_en_place(recipe_id: str, payload: MiseEnPlaceGenerateRequest):
    return await ingest_service.generate_mise_en_place_for_recipe(recipe_id, payload)


@router.post("/recipes/sync-modes", response_model=ModeSyncResponse)
async def sync_recipe_modes(payload: ModeSyncRequest):
    """Regenerate the opposite viewing mode from a user-edited RecipeData and verify parity."""
    llm_cfg, _, _, _ = await asyncio.to_thread(ingest_service.read_ingest_configs)
    try:
        synced, parity_verified, parity_notes = await mode_parity.sync_recipe_modes(
            llm_cfg, payload.data, payload.source_mode
        )
    except llm_client.LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return ModeSyncResponse(data=synced, parity_verified=parity_verified, parity_notes=parity_notes)
