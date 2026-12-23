"""Shared FastAPI image upload/fetch error mapping and streaming upload helper."""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from fastapi import HTTPException, Request
from starlette.requests import ClientDisconnect

from app.services import image_store, social_extractor


async def read_upload_bytes(request: Request) -> bytes:
    """Stream raw image upload bytes from a FastAPI Request with size and wall-clock caps."""
    return await image_store.read_limited_upload_bytes(
        request.stream(), request.headers.get("content-length")
    )


async def run_image_acquire(acquire: Callable[[], Awaitable[str]]) -> str:
    """Execute an image upload/fetch callable and map domain vs infrastructure errors cleanly."""
    try:
        return await acquire()
    except image_store.ImageTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except (image_store.ImageDownloadTimeoutError, social_extractor.SocialTimeoutError) as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    except TimeoutError as exc:
        raise HTTPException(status_code=408, detail=str(exc) or "Timed out while uploading photo.") from exc
    except ClientDisconnect as exc:
        raise HTTPException(status_code=499, detail="Photo upload was interrupted before completing.") from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except social_extractor.DependencyUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except (social_extractor.CookiesReadError, image_store.StorageError) as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
