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
from starlette.requests import ClientDisconnect

import app.db as db_module
from app.config import settings
from app.services import safe_http, scraper, social_extractor

logger = logging.getLogger(__name__)
MAX_IMAGE_BYTES = 5 * 1024 * 1024  # 5 MB cap
MAX_IMAGE_REDIRECTS = 5
IMAGE_DOWNLOAD_WALL_TIMEOUT = 20.0
IMAGE_UPLOAD_WALL_TIMEOUT = 30.0
_ALLOWED_IMAGE_PORTS = (80, 443)


class ImageTooLargeError(ValueError):
    """Raised when an uploaded or downloaded image exceeds MAX_IMAGE_BYTES."""


class _UnsupportedImageFormatError(ValueError):
    """Raised when fetched bytes do not match JPEG/PNG/WebP/GIF magic headers."""


_SAFE_IMAGE_FILENAME_RE = re.compile(r"^[a-f0-9]{32}\.(jpg|png|webp|gif)$")
_EXT_TO_MEDIA_TYPE = {"jpg": "image/jpeg", "png": "image/png", "webp": "image/webp", "gif": "image/gif"}
_DIRECT_IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".webp", ".gif")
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
    except (ValueError, OSError):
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


def detect_image_extension(raw_bytes: bytes) -> str | None:
    """Validate image binary format from magic bytes (never trust URL extension or SVG)."""
    if len(raw_bytes) < 12:
        return None
    if raw_bytes.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WEBP":
        return "webp"
    if raw_bytes[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    return None


def _safe_referer_origin(referer_url: str | None, target_url: str) -> str | None:
    """Build credential-free Referer origin, suppressing HTTPS->HTTP downgrades."""
    if not referer_url:
        return None
    ref = urlparse(referer_url.strip())
    if ref.scheme not in ("http", "https") or not ref.hostname:
        return None
    if ref.scheme == "https" and urlparse(target_url.strip()).scheme == "http":
        return None
    try:
        ascii_host, port = ref.hostname.encode("idna").decode("ascii"), ref.port
    except (UnicodeError, ValueError):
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
        raise ValueError(f"Could not save recipe image ({type(exc).__name__}).") from exc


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
        raise ValueError("Timed out while uploading photo.") from exc
    except ClientDisconnect as exc:
        raise ValueError("Photo upload was interrupted before completing.") from exc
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
        except Exception as exc:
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
    if _looks_like_direct_image_url(cleaned):
        try:
            return await download_and_store_image(cleaned, referer=cleaned, transport=transport, raise_on_error=True)  # type: ignore[return-value]
        except _UnsupportedImageFormatError:
            # URLs like Wikimedia Commons File:Pasta.jpg return an HTML page rather than raw bytes
            pass

    try:
        download_target = await scraper.fetch_image_url_from_page(cleaned, transport=transport)
    except ValueError as exc:
        lower_err = str(exc).lower()
        if "unsupported content type 'image/svg" in lower_err:
            raise ValueError("URL did not return a supported image format (JPEG, PNG, WebP, or GIF).") from exc
        if "unsupported content type 'image/" in lower_err or "unsupported content type 'application/octet-stream'" in lower_err:
            download_target = cleaned
        else:
            raise

    if not download_target:
        raise ValueError("No recipe image was found on that page.")
    return await download_and_store_image(download_target, referer=cleaned, transport=transport, raise_on_error=True)  # type: ignore[return-value]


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
        return await download_and_store_image(download_target, referer=cleaned, transport=transport, raise_on_error=True)  # type: ignore[return-value]

    return await _fetch_thumbnail_from_web_or_image(cleaned, transport=transport)


async def download_and_store_image(
    image_url: str,
    *,
    referer: str | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    raise_on_error: bool = False,
) -> str | None:
    """Download a public image URL safely (IP-pinned, wall-timed, size-capped, magic-byte checked)."""
    def _fail(exc: Exception) -> None:
        if raise_on_error:
            raise exc

    if not (current_url := (image_url or "").strip()):
        _fail(ValueError("No image URL found on this page."))
        return None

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
    except TimeoutError:
        _fail(ValueError("Timed out while downloading recipe image."))
        return None
    except ValueError as exc:
        _fail(exc)
        return None
    except (httpx.HTTPError, OSError) as exc:
        _fail(ValueError(f"Could not download recipe image ({type(exc).__name__})."))
        return None

    if not raw_bytes:
        _fail(ValueError("Downloaded image was empty."))
        return None
    if (ext := detect_image_extension(raw_bytes)) is None:
        _fail(_UnsupportedImageFormatError("URL did not return a supported image format (JPEG, PNG, WebP, or GIF)."))
        return None
    try:
        return await asyncio.to_thread(_write_image_atomic, raw_bytes, ext)
    except OSError as exc:
        _fail(ValueError(f"Could not save recipe image ({type(exc).__name__})."))
        return None
