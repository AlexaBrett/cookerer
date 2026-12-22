from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from starlette.requests import ClientDisconnect

from app.config import settings
from app.schemas import ImageUploadOut, ThumbnailFetchRequest
from app.services import image_store

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/images", tags=["images"])


async def run_image_acquire(acquire: Callable[[], Awaitable[str]]) -> str:
    """Execute an image upload/fetch callable and map domain vs infrastructure errors cleanly."""
    try:
        return await acquire()
    except image_store.ImageTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except TimeoutError as exc:
        raise HTTPException(status_code=408, detail=str(exc) or "Timed out while uploading photo.") from exc
    except ClientDisconnect as exc:
        raise HTTPException(status_code=499, detail="Photo upload was interrupted before completing.") from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        if exc.filename is None:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        logger.exception("Image acquisition failed with FileNotFoundError")
        raise HTTPException(status_code=500, detail="Could not save recipe image.") from exc
    except OSError as exc:
        if exc.filename is None:
            raise HTTPException(status_code=500, detail=str(exc)) from exc
        logger.exception("Image acquisition failed with OSError")
        raise HTTPException(status_code=500, detail="Could not save recipe image.") from exc


async def _store_standalone_image(acquire: Callable[[], Awaitable[str]]) -> ImageUploadOut:
    await asyncio.to_thread(image_store.prune_orphaned_images_from_db)
    filename = await run_image_acquire(acquire)
    return ImageUploadOut(image_filename=filename, image_url=image_store.image_url_for(filename) or "")


@router.post("/upload", response_model=ImageUploadOut, status_code=201)
async def upload_standalone_image(request: Request):
    """Upload a raw image file for preview/attachment before saving a new recipe."""
    async def _upload() -> str:
        return await image_store.store_image_bytes(await image_store.read_limited_upload_bytes(request))

    return await _store_standalone_image(_upload)


@router.post("/fetch", response_model=ImageUploadOut, status_code=201)
async def fetch_standalone_image(payload: ThumbnailFetchRequest):
    """Fetch a thumbnail from a webpage, Reel, or direct image URL before saving a new recipe."""
    if not (target_url := (payload.source_url or "").strip()):
        raise HTTPException(status_code=400, detail="Provide a valid http:// or https:// URL.")
    return await _store_standalone_image(
        lambda: image_store.fetch_and_store_thumbnail_from_url(target_url, cookies_path=settings.ytdlp_cookies_path)
    )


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
