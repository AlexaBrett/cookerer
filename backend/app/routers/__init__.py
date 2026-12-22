from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable

from fastapi import HTTPException
from starlette.requests import ClientDisconnect

from app.services import image_store, social_extractor

logger = logging.getLogger(__name__)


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
    except social_extractor.DependencyUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except image_store.StorageError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except OSError as exc:
        logger.exception("Image acquisition failed with OSError")
        raise HTTPException(status_code=500, detail="Could not save recipe image.") from exc
