from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

import app.db as db_module
from app.config import settings
from app.db import init_db
from app.models import Recipe
from app.routers import chat, images, ingest, notes, recipes, settings as settings_router, versions
from app.services import image_store


def _load_referenced_images() -> set[str]:
    with db_module.db_session() as db:
        rows = db.query(Recipe.image_path).filter(Recipe.image_path.is_not(None)).all()
        return {row[0] for row in rows if row[0]}


def _prune_stale_images(*, force: bool = True) -> None:
    image_store.maybe_prune_orphaned_images(_load_referenced_images, force=force)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    _prune_stale_images()
    yield


def create_app() -> FastAPI:
    app = FastAPI(
        title="Cookerer API",
        version="0.1.0",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(settings_router.router, prefix="/api")
    app.include_router(images.router, prefix="/api")
    app.include_router(ingest.router, prefix="/api")
    app.include_router(recipes.router, prefix="/api")
    app.include_router(versions.router, prefix="/api")
    app.include_router(notes.router, prefix="/api")
    app.include_router(chat.router, prefix="/api")

    # Serve built Vite React SPA in production single-container mode
    if settings.static_dir:
        static_root = Path(settings.static_dir).resolve()
        index_file = static_root / "index.html"
        if static_root.is_dir() and index_file.is_file():
            assets_path = static_root / "assets"
            if assets_path.is_dir():
                app.mount("/assets", StaticFiles(directory=str(assets_path)), name="assets")

            @app.get("/{full_path:path}")
            def serve_spa(full_path: str):
                rel = full_path.lstrip("/")
                # Never mask unmatched /api/* (or //api/*) routes as 200 HTML
                if rel == "api" or rel.startswith("api/"):
                    raise HTTPException(status_code=404, detail="Not found.")

                if rel and "\x00" not in rel:
                    try:
                        candidate = (static_root / rel).resolve()
                        if candidate.is_relative_to(static_root) and candidate.is_file():
                            headers = (
                                {"Cache-Control": "no-cache"} if candidate == index_file else None
                            )
                            return FileResponse(str(candidate), headers=headers)
                    except (ValueError, OSError):
                        pass

                return FileResponse(
                    str(index_file),
                    headers={"Cache-Control": "no-cache"},
                )

    return app


app = create_app()
