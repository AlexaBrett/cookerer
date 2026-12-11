from __future__ import annotations

import asyncio
import os
import re
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse

from fastapi import Request
from starlette.requests import ClientDisconnect
import httpx

import app.db as db_module
from app.config import settings
from app.services import scraper, social_extractor

MAX_IMAGE_BYTES = 5 * 1024 * 1024  # 5 MB cap
MAX_IMAGE_REDIRECTS = 5
IMAGE_DOWNLOAD_WALL_TIMEOUT = 20.0
IMAGE_UPLOAD_WALL_TIMEOUT = 30.0
_ALLOWED_IMAGE_PORTS = (80, 443)


class ImageTooLargeError(ValueError):
    """Raised when an uploaded or downloaded image exceeds MAX_IMAGE_BYTES."""

_SAFE_IMAGE_FILENAME_RE = re.compile(r"^[a-f0-9]{32}\.(jpg|png|webp|gif)$")

_EXT_TO_MEDIA_TYPE: dict[str, str] = {
    "jpg": "image/jpeg",
    "png": "image/png",
    "webp": "image/webp",
    "gif": "image/gif",
}

_MEMORY_FALLBACK_DIR: Path | None = None


def get_images_dir(*, create: bool = True) -> Path:
    """Return the persistent directory for cached recipe thumbnails beside the SQLite DB."""
    global _MEMORY_FALLBACK_DIR
    db_file = db_module.engine.url.database or settings.database_path
    if db_file and db_file != ":memory:":
        img_dir = Path(db_file).resolve().parent / "images"
        if create:
            img_dir.mkdir(parents=True, exist_ok=True)
        return img_dir
    if _MEMORY_FALLBACK_DIR is None:
        _MEMORY_FALLBACK_DIR = Path(tempfile.mkdtemp(prefix="cookerer_images_"))
    if create:
        _MEMORY_FALLBACK_DIR.mkdir(parents=True, exist_ok=True)
    return _MEMORY_FALLBACK_DIR


def is_safe_image_filename(filename: str | None) -> bool:
    return bool(filename and _SAFE_IMAGE_FILENAME_RE.fullmatch(filename))


def media_type_for_filename(filename: str) -> str:
    ext = filename.rsplit(".", 1)[-1].lower()
    return _EXT_TO_MEDIA_TYPE.get(ext, "application/octet-stream")


def image_url_for(filename: str | None) -> str | None:
    if not is_safe_image_filename(filename):
        return None
    return f"/api/images/{filename}"


def resolve_image_file(filename: str | None) -> Path | None:
    if not is_safe_image_filename(filename):
        return None
    img_dir = get_images_dir(create=False).resolve()
    if not img_dir.is_dir():
        return None
    try:
        candidate = (img_dir / filename).resolve()  # type: ignore[operator]
        if candidate.is_relative_to(img_dir) and candidate.is_file():
            return candidate
    except (ValueError, OSError):
        return None
    return None


def delete_image_file(filename: str | None) -> None:
    target = resolve_image_file(filename)
    if target is None:
        return
    try:
        target.unlink(missing_ok=True)
    except OSError:
        pass


def prune_orphaned_images(referenced_filenames: set[str], max_age_seconds: int = 3600) -> int:
    """Remove unreferenced image files older than max_age_seconds (e.g., abandoned ingest drafts)."""
    img_dir = get_images_dir(create=False)
    if not img_dir.is_dir():
        return 0
    cutoff = time.time() - max_age_seconds
    removed = 0
    try:
        for entry in img_dir.iterdir():
            if not entry.is_file():
                continue
            name = entry.name
            if not is_safe_image_filename(name) or name in referenced_filenames:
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
    ref_parsed = urlparse(referer_url.strip())
    if ref_parsed.scheme not in ("http", "https") or not ref_parsed.hostname:
        return None
    target_parsed = urlparse(target_url.strip())
    if ref_parsed.scheme == "https" and target_parsed.scheme == "http":
        return None
    try:
        ascii_host = ref_parsed.hostname.encode("idna").decode("ascii")
        port = ref_parsed.port
    except (UnicodeError, ValueError):
        return None
    host_part = f"[{ascii_host}]" if ":" in ascii_host else ascii_host
    if port is not None and not (
        (ref_parsed.scheme == "http" and port == 80)
        or (ref_parsed.scheme == "https" and port == 443)
    ):
        return f"{ref_parsed.scheme}://{host_part}:{port}/"
    return f"{ref_parsed.scheme}://{host_part}/"


def _write_image_atomic(raw_bytes: bytes, ext: str) -> str:
    img_dir = get_images_dir(create=True)
    filename = f"{uuid.uuid4().hex}.{ext}"
    tmp_path = img_dir / f".{filename}.tmp"
    final_path = img_dir / filename
    try:
        tmp_path.write_bytes(raw_bytes)
        os.replace(tmp_path, final_path)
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
    ext = detect_image_extension(raw_bytes)
    if ext is None:
        raise ValueError("Unsupported image format. Please upload a JPEG, PNG, WebP, or GIF photo.")
    try:
        return await asyncio.to_thread(_write_image_atomic, raw_bytes, ext)
    except OSError as exc:
        raise ValueError(f"Could not save recipe image ({type(exc).__name__}).") from exc


async def read_limited_upload_bytes(request: Request) -> bytes:
    """Stream raw upload bytes from a FastAPI Request with a hard 5 MB cap and wall-clock timeout."""
    raw_len = request.headers.get("content-length")
    if raw_len is not None:
        parsed_len: int | None = None
        try:
            parsed_len = int(raw_len)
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


async def fetch_and_store_thumbnail_from_url(
    target_url: str,
    *,
    cookies_path: str | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> str:
    """Extract and store a thumbnail from a social video URL, recipe webpage, or direct image URL."""
    cleaned = (target_url or "").strip()
    if not cleaned:
        raise ValueError("Provide a valid http:// or https:// URL.")

    if social_extractor.is_social_video_url(cleaned):
        candidate_url = await social_extractor.extract_social_thumbnail_url(
            cleaned, cookies_path=cookies_path
        )
        if not candidate_url:
            raise ValueError("No thumbnail image was found for that video link.")
        filename = await download_and_store_image(
            candidate_url, referer=cleaned, transport=transport, raise_on_error=True
        )
        if not filename:
            raise ValueError("Could not save recipe image.")
        return filename

    direct_image = False
    candidate_url: str | None = None
    try:
        candidate_url = await scraper.fetch_image_url_from_page(cleaned, transport=transport)
    except ValueError as exc:
        lower_err = str(exc).lower()
        path_lower = (urlparse(cleaned).path or "").lower()
        if "unsupported content type 'image/svg" in lower_err:
            raise ValueError(
                "URL did not return a supported image format (JPEG, PNG, WebP, or GIF)."
            ) from exc
        if "unsupported content type 'image/" in lower_err or (
            "unsupported content type 'application/octet-stream'" in lower_err
            and path_lower.endswith((".jpg", ".jpeg", ".png", ".webp", ".gif"))
        ):
            direct_image = True
        else:
            raise

    download_target = cleaned if direct_image else candidate_url
    if not download_target:
        raise ValueError("No recipe image was found on that page.")

    filename = await download_and_store_image(
        download_target, referer=cleaned, transport=transport, raise_on_error=True
    )
    if not filename:
        raise ValueError("Could not save recipe image.")
    return filename


async def download_and_store_image(
    image_url: str,
    *,
    referer: str | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    raise_on_error: bool = False,
) -> str | None:
    """Download a public image URL safely (IP-pinned, wall-timed, size-capped, magic-byte checked)."""
    current_url = (image_url or "").strip()
    if not current_url:
        if raise_on_error:
            raise ValueError("No image URL found on this page.")
        return None

    # Never advertise image/avif or image/* so CDNs serve supported JPEG/PNG/WebP/GIF formats
    base_headers: dict[str, str] = {
        "User-Agent": (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
        ),
        "Accept": "image/webp,image/jpeg,image/png,image/gif,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
    }

    client_kwargs: dict[str, Any] = {
        "follow_redirects": False,
        "trust_env": False,
        "timeout": httpx.Timeout(12.0),
    }
    if transport is not None:
        client_kwargs["transport"] = transport
    else:
        client_kwargs["limits"] = httpx.Limits(max_keepalive_connections=0)

    raw_bytes: bytes | None = None
    active_referer: str | None = referer

    try:
        async with asyncio.timeout(IMAGE_DOWNLOAD_WALL_TIMEOUT):
            async with httpx.AsyncClient(**client_kwargs) as client:
                for _ in range(MAX_IMAGE_REDIRECTS + 1):
                    parsed_hop = urlparse(current_url)
                    try:
                        hop_port = parsed_hop.port
                    except ValueError as exc:
                        raise ValueError("Invalid port in image URL.") from exc
                    if hop_port is not None and hop_port not in _ALLOWED_IMAGE_PORTS:
                        raise ValueError("Image URLs must use standard HTTP/HTTPS ports (80 or 443).")

                    orig_url, pinned_urls, host_header, ascii_sni = (
                        await scraper._resolve_and_pin_public_url(current_url)
                    )
                    req_headers = {**base_headers, "Host": host_header}
                    safe_ref = _safe_referer_origin(active_referer, orig_url)
                    if safe_ref:
                        req_headers["Referer"] = safe_ref
                    extensions = {"sni_hostname": ascii_sni}

                    last_connect_err: Exception | None = None
                    redirect_target: str | None = None
                    fetched: bytes | None = None

                    for pinned_url in pinned_urls:
                        try:
                            async with client.stream(
                                "GET", pinned_url, headers=req_headers, extensions=extensions
                            ) as resp:
                                if resp.status_code in (301, 302, 303, 307, 308):
                                    location = resp.headers.get("location")
                                    if not location:
                                        raise ValueError("Image redirect missing Location header.")
                                    redirect_target = urljoin(orig_url, location)
                                    break

                                resp.raise_for_status()
                                chunks: list[bytes] = []
                                total_bytes = 0
                                async for chunk in resp.aiter_bytes(chunk_size=65536):
                                    total_bytes += len(chunk)
                                    if total_bytes > MAX_IMAGE_BYTES:
                                        raise ValueError("Recipe image exceeds the 5 MB limit.")
                                    chunks.append(chunk)
                                fetched = b"".join(chunks)
                                break
                        except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
                            last_connect_err = exc
                            continue

                    if redirect_target is not None:
                        client.cookies.clear()
                        active_referer = None
                        current_url = redirect_target
                        continue
                    if fetched is not None:
                        raw_bytes = fetched
                        break
                    if last_connect_err is not None:
                        raise last_connect_err
                else:
                    raise ValueError("Too many redirects while downloading image.")
    except TimeoutError as exc:
        if raise_on_error:
            raise ValueError("Timed out while downloading recipe image.") from exc
        return None
    except ValueError:
        if raise_on_error:
            raise
        return None
    except Exception as exc:
        if raise_on_error:
            raise ValueError(f"Could not download recipe image ({type(exc).__name__}).") from exc
        return None

    if not raw_bytes:
        if raise_on_error:
            raise ValueError("Downloaded image was empty.")
        return None

    ext = detect_image_extension(raw_bytes)
    if ext is None:
        if raise_on_error:
            raise ValueError("URL did not return a supported image format (JPEG, PNG, WebP, or GIF).")
        return None

    try:
        return await asyncio.to_thread(_write_image_atomic, raw_bytes, ext)
    except OSError as exc:
        if raise_on_error:
            raise ValueError(f"Could not save recipe image ({type(exc).__name__}).") from exc
        return None
