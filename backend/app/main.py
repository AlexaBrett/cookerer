from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.config import settings
from app.db import init_db
from app.routers import chat, ingest, notes, recipes, settings as settings_router, versions


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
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
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(settings_router.router, prefix="/api")
    app.include_router(ingest.router, prefix="/api")
    app.include_router(recipes.router, prefix="/api")
    app.include_router(versions.router, prefix="/api")
    app.include_router(notes.router, prefix="/api")
    app.include_router(chat.router, prefix="/api")

    # Serve built Vite React SPA in production single-container mode
    if settings.static_dir:
        static_path = Path(settings.static_dir)
        if static_path.is_dir():
            assets_path = static_path / "assets"
            if assets_path.is_dir():
                app.mount("/assets", StaticFiles(directory=str(assets_path)), name="assets")

            index_file = static_path / "index.html"

            @app.get("/{full_path:path}")
            async def serve_spa(full_path: str):
                candidate = static_path / full_path
                if full_path and candidate.is_file():
                    return FileResponse(str(candidate))
                return FileResponse(str(index_file))

    return app


app = create_app()
