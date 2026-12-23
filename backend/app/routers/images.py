from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse

from app.config import settings
from app.schemas import ImageUploadOut, ThumbnailFetchRequest
from app.services import image_store

router = APIRouter(prefix="/images", tags=["images"])


async def _maybe_prune_orphans() -> None:
    await asyncio.to_thread(image_store.prune_orphaned_images_from_db)


@router.post("/upload", response_model=ImageUploadOut, status_code=201)
async def upload_standalone_image(request: Request):
    """Upload a raw image file for preview/attachment before saving a new recipe."""
    await _maybe_prune_orphans()
    try:
        raw_bytes = await image_store.read_limited_upload_bytes(request)
        filename = await image_store.store_image_bytes(raw_bytes)
    except image_store.ImageTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    url = image_store.image_url_for(filename)
    if not url:
        raise HTTPException(status_code=500, detail="Could not generate image URL.")
    return ImageUploadOut(image_filename=filename, image_url=url)


@router.post("/fetch", response_model=ImageUploadOut, status_code=201)
async def fetch_standalone_image(payload: ThumbnailFetchRequest):
    """Fetch a thumbnail from a webpage, Reel, or direct image URL before saving a new recipe."""
    target_url = (payload.source_url or "").strip()
    if not target_url:
        raise HTTPException(status_code=400, detail="Provide a valid http:// or https:// URL.")
    await _maybe_prune_orphans()
    try:
        filename = await image_store.fetch_and_store_thumbnail_from_url(
            target_url, cookies_path=settings.ytdlp_cookies_path
        )
    except image_store.ImageTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    url = image_store.image_url_for(filename)
    if not url:
        raise HTTPException(status_code=500, detail="Could not generate image URL.")
    return ImageUploadOut(image_filename=filename, image_url=url)


@router.get("/{filename}")
def get_recipe_image(filename: str):
    path = image_store.resolve_image_file(filename)
    if path is None:
        raise HTTPException(status_code=404, detail="Image not found.")
    return FileResponse(
        str(path),
        media_type=image_store.media_type_for_filename(filename),
        headers={
            "Cache-Control": "public, max-age=31536000, immutable",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
        },
    )
