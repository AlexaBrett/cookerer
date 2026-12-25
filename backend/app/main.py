from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from starlette.routing import Match, Route

from app.config import settings
from app.db import init_db
from app.routers import chat, images, ingest, notes, recipes, settings as settings_router, versions
from app.services import image_store


class _CachedStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope):
        resp = await super().get_response(path, scope)
        if resp.status_code == 200:
            resp.headers.setdefault("Cache-Control", "public, max-age=31536000, immutable")
        return resp


class _SpaFallbackRoute(Route):
    def matches(self, scope):
        if scope["type"] == "http":
            rel = scope["path"].lstrip("/")
            if rel == "api" or rel.startswith("api/"):
                return Match.NONE, {}
        return super().matches(scope)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    image_store.prune_orphaned_images_from_db(force=True)
    yield


def _mount_spa_routes(app: FastAPI, static_root: Path, index_file: Path) -> None:
    assets_path = static_root / "assets"
    if assets_path.is_dir():
        app.mount("/assets", _CachedStaticFiles(directory=str(assets_path)), name="assets")

    def serve_spa(request: Request):
        rel = str(request.path_params.get("full_path", "")).lstrip("/")
        if rel and "\x00" not in rel:
            try:
                candidate = (static_root / rel).resolve()
                if candidate.is_relative_to(static_root) and candidate.is_file():
                    headers = {"Cache-Control": "no-cache"} if candidate == index_file else None
                    return FileResponse(str(candidate), headers=headers)
            except OSError:
                pass
        return FileResponse(str(index_file), headers={"Cache-Control": "no-cache"})

    app.router.routes.append(_SpaFallbackRoute("/{full_path:path}", endpoint=serve_spa, methods=["GET", "HEAD"]))


def create_app() -> FastAPI:
    app = FastAPI(
        title="Cookerer API",
        version="0.2.1",
        lifespan=lifespan,
    )

    # GZip runs inside CORSMiddleware so CORS stays outermost (Starlette excludes text/event-stream & images)
    app.add_middleware(GZipMiddleware, minimum_size=500)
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
            _mount_spa_routes(app, static_root, index_file)

    return app


app = create_app()
