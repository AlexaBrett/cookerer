from __future__ import annotations

import asyncio
import logging
import os
import re
import tempfile
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import urlparse

import httpx
from fastapi import Request
from sqlalchemy.exc import SQLAlchemyError

import app.db as db_module
from app.config import settings
from app.services import safe_http, scraper, social_extractor
from app.services.safe_http import detect_image_extension, parse_http_url

logger = logging.getLogger(__name__)
MAX_IMAGE_BYTES = 5 * 1024 * 1024  # 5 MB cap
MAX_IMAGE_REDIRECTS = 5
IMAGE_DOWNLOAD_WALL_TIMEOUT = 20.0
IMAGE_UPLOAD_WALL_TIMEOUT = 30.0
_ALLOWED_IMAGE_PORTS = (80, 443)


class ImageTooLargeError(ValueError):
    """Raised when an uploaded or downloaded image exceeds MAX_IMAGE_BYTES."""


class StorageError(RuntimeError):
    """Raised when writing an image to local server storage fails."""


_SAFE_IMAGE_FILENAME_RE = re.compile(r"^[a-f0-9]{32}\.(jpg|png|webp|gif)$")
_EXT_TO_MEDIA_TYPE = {"jpg": "image/jpeg", "png": "image/png", "webp": "image/webp", "gif": "image/gif"}
_DIRECT_IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".webp", ".gif")
_WEB_OR_IMAGE_CONTENT_TYPES = (
    "text/html",
    "application/xhtml+xml",
    "text/plain",
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif",
    "application/octet-stream",
)
_MEMORY_FALLBACK_DIR: Path | None = None
_LAST_PRUNE_MONOTONIC: float = 0.0
_PRUNE_INTERVAL_SECONDS = 3600.0
_PRUNE_LOCK = threading.Lock()


def get_images_dir(*, create: bool = True) -> Path:
    """Return the persistent directory for cached recipe thumbnails beside the SQLite DB."""
    global _MEMORY_FALLBACK_DIR
    db_file = db_module.engine.url.database or settings.database_path
    if db_file and db_file != ":memory:":
        img_dir = Path(db_file).resolve().parent / "images"
    else:
        if _MEMORY_FALLBACK_DIR is None:
            _MEMORY_FALLBACK_DIR = Path(tempfile.mkdtemp(prefix="cookerer_images_"))
        img_dir = _MEMORY_FALLBACK_DIR
    if create:
        img_dir.mkdir(parents=True, exist_ok=True)
    return img_dir


def is_safe_image_filename(filename: str | None) -> bool:
    return bool(filename and _SAFE_IMAGE_FILENAME_RE.fullmatch(filename))


def media_type_for_filename(filename: str) -> str:
    return _EXT_TO_MEDIA_TYPE.get(filename.rsplit(".", 1)[-1].lower(), "application/octet-stream")


def image_url_for(filename: str | None) -> str | None:
    return f"/api/images/{filename}" if is_safe_image_filename(filename) else None


def resolve_image_file(filename: str | None) -> Path | None:
    if not is_safe_image_filename(filename):
        return None
    img_dir = get_images_dir(create=False).resolve()
    if not img_dir.is_dir():
        return None
    try:
        candidate = (img_dir / filename).resolve()  # type: ignore[operator]
        return candidate if candidate.is_relative_to(img_dir) and candidate.is_file() else None
    except OSError:
        return None


def delete_image_file(filename: str | None) -> None:
    if target := resolve_image_file(filename):
        try:
            target.unlink(missing_ok=True)
        except OSError:
            pass


def prune_orphaned_images(referenced_filenames: set[str], max_age_seconds: int = 3600) -> int:
    """Remove unreferenced image files older than max_age_seconds (e.g., abandoned ingest drafts)."""
    img_dir = get_images_dir(create=False)
    if not img_dir.is_dir():
        return 0
    cutoff, removed = time.time() - max_age_seconds, 0
    try:
        for entry in img_dir.iterdir():
            if not entry.is_file() or not is_safe_image_filename(entry.name) or entry.name in referenced_filenames:
                continue
            try:
                if entry.stat().st_mtime < cutoff:
                    entry.unlink(missing_ok=True)
                    removed += 1
            except OSError:
                continue
    except OSError:
        return removed
    return removed


def _safe_referer_origin(referer_url: str | None, target_url: str) -> str | None:
    """Build credential-free Referer origin, suppressing HTTPS->HTTP downgrades."""
    if not referer_url:
        return None
    try:
        _, ref, port = parse_http_url(referer_url, allow_credentials=True)
        _, target, _ = parse_http_url(target_url, allow_credentials=True)
        if ref.scheme == "https" and target.scheme == "http":
            return None
        ascii_host = (ref.hostname or "").encode("idna").decode("ascii")
    except (ValueError, UnicodeError):
        return None
    host = f"[{ascii_host}]" if ":" in ascii_host else ascii_host
    default_port = 80 if ref.scheme == "http" else 443
    return f"{ref.scheme}://{host}:{port}/" if (port is not None and port != default_port) else f"{ref.scheme}://{host}/"


def _write_image_atomic(raw_bytes: bytes, ext: str) -> str:
    img_dir = get_images_dir(create=True)
    filename = f"{uuid.uuid4().hex}.{ext}"
    tmp_path = img_dir / f".{filename}.tmp"
    try:
        tmp_path.write_bytes(raw_bytes)
        os.replace(tmp_path, img_dir / filename)
    except OSError:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    return filename


async def store_image_bytes(raw_bytes: bytes) -> str:
    """Validate uploaded raw image bytes (size + magic bytes) and write atomically to local storage."""
    if not raw_bytes:
        raise ValueError("Uploaded image file is empty.")
    if len(raw_bytes) > MAX_IMAGE_BYTES:
        raise ImageTooLargeError("Image exceeds the 5 MB limit.")
    if (ext := detect_image_extension(raw_bytes)) is None:
        raise ValueError("Unsupported image format. Please upload a JPEG, PNG, WebP, or GIF photo.")
    try:
        return await asyncio.to_thread(_write_image_atomic, raw_bytes, ext)
    except OSError as exc:
        logger.exception("Failed to write uploaded recipe image")
        raise StorageError("Could not save recipe image.") from exc


async def read_limited_upload_bytes(request: Request) -> bytes:
    """Stream raw upload bytes from a FastAPI Request with a hard 5 MB cap and wall-clock timeout."""
    if (raw_len := request.headers.get("content-length")) is not None:
        try:
            parsed_len: int | None = int(raw_len)
        except ValueError:
            parsed_len = None
        if parsed_len is not None and parsed_len > MAX_IMAGE_BYTES:
            raise ImageTooLargeError("Image exceeds the 5 MB limit.")

    chunks: list[bytes] = []
    total = 0
    try:
        async with asyncio.timeout(IMAGE_UPLOAD_WALL_TIMEOUT):
            async for chunk in request.stream():
                if not chunk:
                    continue
                total += len(chunk)
                if total > MAX_IMAGE_BYTES:
                    raise ImageTooLargeError("Image exceeds the 5 MB limit.")
                chunks.append(chunk)
    except TimeoutError as exc:
        raise TimeoutError("Timed out while uploading photo.") from exc
    return b"".join(chunks)


def maybe_prune_orphaned_images(
    referenced_loader, *, force: bool = False, min_interval_seconds: float = _PRUNE_INTERVAL_SECONDS
) -> int:
    """Prune stale orphaned images at most once per interval (thread-safe; advances timestamp on success)."""
    global _LAST_PRUNE_MONOTONIC
    with _PRUNE_LOCK:
        now = time.monotonic()
        if not force and _LAST_PRUNE_MONOTONIC and (now - _LAST_PRUNE_MONOTONIC) < min_interval_seconds:
            return 0
        try:
            removed = prune_orphaned_images(referenced_loader())
        except (SQLAlchemyError, OSError) as exc:
            logger.warning("Failed to prune orphaned images: %s", exc)
            return 0
        _LAST_PRUNE_MONOTONIC = time.monotonic()
        return removed


def prune_orphaned_images_from_db(*, force: bool = False) -> int:
    """Shared DB-backed throttled orphan image pruner for startup and upload/ingest routes."""
    from app.models import Recipe

    def _load_refs() -> set[str]:
        with db_module.db_session() as db:
            rows = db.query(Recipe.image_path).filter(Recipe.image_path.is_not(None)).all()
            return {row[0] for row in rows if row[0]}

    return maybe_prune_orphaned_images(_load_refs, force=force)


def _looks_like_direct_image_url(url: str) -> bool:
    return (urlparse(url).path or "").lower().endswith(_DIRECT_IMAGE_EXTS)


async def _fetch_thumbnail_from_web_or_image(
    cleaned: str, *, transport: httpx.AsyncBaseTransport | None = None
) -> str:
    """Fetch a URL once: store directly if bytes are a valid raster image, else extract page image URL."""
    headers = {
        "User-Agent": safe_http.BROWSER_USER_AGENT,
        "Accept": "image/webp,image/jpeg,image/png,image/gif,text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
    }
    try:
        raw_bytes, final_url, encoding = await safe_http.fetch_public_bytes(
            cleaned,
            headers=headers,
            max_bytes=MAX_IMAGE_BYTES,
            max_redirects=MAX_IMAGE_REDIRECTS,
            timeout_seconds=12.0,
            wall_timeout_seconds=IMAGE_DOWNLOAD_WALL_TIMEOUT,
            allowed_ports=_ALLOWED_IMAGE_PORTS,
            allowed_content_types=_WEB_OR_IMAGE_CONTENT_TYPES,
            expected_label="an image or recipe webpage",
            oversize_exc_factory=lambda: ImageTooLargeError("Recipe image exceeds the 5 MB limit."),
            transport=transport,
        )
    except safe_http.UnsupportedContentTypeError as exc:
        if exc.content_type.startswith("image/svg"):
            raise ValueError("URL did not return a supported image format (JPEG, PNG, WebP, or GIF).") from exc
        raise
    except TimeoutError as exc:
        raise TimeoutError("Timed out while downloading recipe image.") from exc
    except (httpx.HTTPError, OSError) as exc:
        raise ValueError(f"Could not download recipe image ({type(exc).__name__}).") from exc

    if detect_image_extension(raw_bytes) is not None:
        return await store_image_bytes(raw_bytes)
    if len(raw_bytes) > scraper.MAX_RESPONSE_BYTES:
        raise ValueError("Page is too large to scrape (>3 MB).")
    html_doc = scraper.decode_html_bytes(raw_bytes, encoding)
    _, _, download_target = await asyncio.to_thread(
        scraper._parse_html_content_with_image, html_doc, final_url, require_text=False
    )
    if not download_target:
        if _looks_like_direct_image_url(cleaned) or not html_doc.lstrip().startswith("<"):
            raise ValueError("URL did not return a supported image format (JPEG, PNG, WebP, or GIF).")
        raise ValueError("No recipe image was found on that page.")
    return await download_and_store_image(download_target, referer=final_url, transport=transport)


async def fetch_and_store_thumbnail_from_url(
    target_url: str,
    *,
    cookies_path: str | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> str:
    """Extract and store a thumbnail from a social video URL, recipe webpage, or direct image URL."""
    if not (cleaned := (target_url or "").strip()):
        raise ValueError("Provide a valid http:// or https:// URL.")

    if social_extractor.is_social_video_url(cleaned):
        download_target = await social_extractor.extract_social_thumbnail_url(cleaned, cookies_path=cookies_path)
        if not download_target:
            raise ValueError("No thumbnail image was found for that video link.")
        return await download_and_store_image(download_target, referer=cleaned, transport=transport)

    return await _fetch_thumbnail_from_web_or_image(cleaned, transport=transport)


async def download_and_store_image(
    image_url: str,
    *,
    referer: str | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> str:
    """Download a public image URL safely (IP-pinned, wall-timed, size-capped, magic-byte checked)."""
    if not (current_url := (image_url or "").strip()):
        raise ValueError("No image URL found on this page.")

    headers = {
        "User-Agent": safe_http.BROWSER_USER_AGENT,
        "Accept": "image/webp,image/jpeg,image/png,image/gif,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
    }
    try:
        raw_bytes, _, _ = await safe_http.fetch_public_bytes(
            current_url,
            headers=headers,
            max_bytes=MAX_IMAGE_BYTES,
            max_redirects=MAX_IMAGE_REDIRECTS,
            timeout_seconds=12.0,
            wall_timeout_seconds=IMAGE_DOWNLOAD_WALL_TIMEOUT,
            allowed_ports=_ALLOWED_IMAGE_PORTS,
            oversize_exc_factory=lambda: ImageTooLargeError("Recipe image exceeds the 5 MB limit."),
            referer_fn=(lambda target: _safe_referer_origin(referer, target)) if referer else None,
            transport=transport,
        )
    except TimeoutError as exc:
        raise TimeoutError("Timed out while downloading recipe image.") from exc
    except (httpx.HTTPError, OSError) as exc:
        raise ValueError(f"Could not download recipe image ({type(exc).__name__}).") from exc

    if not raw_bytes:
        raise ValueError("Downloaded image was empty.")
    if (ext := detect_image_extension(raw_bytes)) is None:
        raise ValueError("URL did not return a supported image format (JPEG, PNG, WebP, or GIF).")
    try:
        return await asyncio.to_thread(_write_image_atomic, raw_bytes, ext)
    except OSError as exc:
        logger.exception("Failed to write downloaded recipe image")
        raise StorageError("Could not save recipe image.") from exc
