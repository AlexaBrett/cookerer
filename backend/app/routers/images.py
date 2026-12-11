from __future__ import annotations

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from app.services import image_store

router = APIRouter(prefix="/images", tags=["images"])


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
