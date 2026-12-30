from __future__ import annotations

import asyncio
import json
import logging

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse

from app.config import read_effective_llm_config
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
logger = logging.getLogger(__name__)
_SSE_HEADERS = {"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"}


def _sse(payload: dict) -> str:
    return f"data: {json.dumps(payload)}\n\n"


@router.post("/ingest/parse", response_model=IngestParseResponse)
async def parse_recipe(payload: IngestParseRequest):
    return await ingest_service.parse_recipe_source(payload)


@router.post("/ingest/parse/stream")
async def parse_recipe_stream(payload: IngestParseRequest):
    """Stream live status and AI thinking summaries while extracting a recipe, ending with the parsed result."""
    async def event_stream():
        queue: asyncio.Queue[str | None] = asyncio.Queue()

        async def _on_status(status: str) -> None:
            await queue.put(_sse({"type": "status", "status": status}))

        async def _on_thought(thought: str) -> None:
            if thought:
                await queue.put(_sse({"type": "thought", "thought": thought}))

        async def _runner() -> None:
            try:
                result = await ingest_service.parse_recipe_source(
                    payload, on_status=_on_status, on_thought=_on_thought
                )
                await queue.put(_sse({"type": "result", "result": result.model_dump(mode="json")}))
            except HTTPException as exc:
                detail = exc.detail if isinstance(exc.detail, str) else "Failed to parse recipe."
                await queue.put(_sse({"type": "error", "error": detail}))
            except Exception:
                logger.exception("Unexpected error during streaming recipe parse")
                await queue.put(_sse({"type": "error", "error": "Unexpected error while parsing recipe."}))
            finally:
                await queue.put(None)

        task = asyncio.create_task(_runner())
        try:
            while (frame := await queue.get()) is not None:
                yield frame
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

    return StreamingResponse(event_stream(), media_type="text/event-stream", headers=_SSE_HEADERS)


@router.post("/recipes/{recipe_id}/mise-en-place/generate", response_model=MiseEnPlaceGenerateResponse)
async def generate_mise_en_place(recipe_id: str, payload: MiseEnPlaceGenerateRequest):
    return await ingest_service.generate_mise_en_place_for_recipe(recipe_id, payload)


@router.post("/recipes/sync-modes", response_model=ModeSyncResponse)
async def sync_recipe_modes(payload: ModeSyncRequest):
    """Regenerate the opposite viewing mode from a user-edited RecipeData and verify parity."""
    if payload.source_mode == "cookbook" and not payload.data.cookbook_steps:
        raise HTTPException(status_code=422, detail="Cannot sync from Cookbook mode because there are no cookbook steps.")
    if payload.source_mode == "mise_en_place" and not payload.data.steps:
        raise HTTPException(status_code=422, detail="Cannot sync from Mise en Place mode because there are no steps.")
    llm_cfg = await asyncio.to_thread(read_effective_llm_config)
    try:
        synced, parity_verified, parity_notes = await mode_parity.sync_recipe_modes(
            llm_cfg, payload.data, payload.source_mode
        )
    except llm_client.LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return ModeSyncResponse(data=synced, parity_verified=parity_verified, parity_notes=parity_notes)
