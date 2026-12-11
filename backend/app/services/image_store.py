from __future__ import annotations

import os
import re
import tempfile
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx

import app.db as db_module
from app.config import settings
from app.services import scraper

MAX_IMAGE_BYTES = 5 * 1024 * 1024  # 5 MB cap
MAX_IMAGE_REDIRECTS = 5

_SAFE_IMAGE_FILENAME_RE = re.compile(r"^[a-f0-9]{32}\.(jpg|png|webp|gif)$")

_EXT_TO_MEDIA_TYPE: dict[str, str] = {
    "jpg": "image/jpeg",
    "png": "image/png",
    "webp": "image/webp",
    "gif": "image/gif",
}

_MEMORY_FALLBACK_DIR: Path | None = None


def get_images_dir() -> Path:
    """Return the persistent directory for cached recipe thumbnails beside the SQLite DB."""
    global _MEMORY_FALLBACK_DIR
    db_file = db_module.engine.url.database or settings.database_path
    if db_file and db_file != ":memory:":
        img_dir = Path(db_file).resolve().parent / "images"
        img_dir.mkdir(parents=True, exist_ok=True)
        return img_dir
    if _MEMORY_FALLBACK_DIR is None:
        _MEMORY_FALLBACK_DIR = Path(tempfile.mkdtemp(prefix="cookerer_images_"))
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
    img_dir = get_images_dir().resolve()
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


def _referer_origin(referer_url: str | None) -> str | None:
    if not referer_url:
        return None
    parsed = urlparse(referer_url.strip())
    if parsed.scheme in ("http", "https") and parsed.netloc:
        return f"{parsed.scheme}://{parsed.netloc}/"
    return None


async def download_and_store_image(
    image_url: str,
    *,
    referer: str | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    raise_on_error: bool = False,
) -> str | None:
    """Download a public image URL safely (IP-pinned, size-capped, magic-byte checked) into local storage."""
    current_url = (image_url or "").strip()
    if not current_url:
        if raise_on_error:
            raise ValueError("No image URL found on this page.")
        return None

    base_headers: dict[str, str] = {
        "User-Agent": (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
        ),
        "Accept": "image/avif,image/webp,image/apng,image/jpeg,image/png,image/*,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
    }
    ref_origin = _referer_origin(referer)
    if ref_origin:
        base_headers["Referer"] = ref_origin

    client_kwargs: dict[str, Any] = {
        "follow_redirects": False,
        "trust_env": False,
        "timeout": httpx.Timeout(15.0),
    }
    if transport is not None:
        client_kwargs["transport"] = transport
    else:
        client_kwargs["limits"] = httpx.Limits(max_keepalive_connections=0)

    raw_bytes: bytes | None = None
    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            for _ in range(MAX_IMAGE_REDIRECTS + 1):
                orig_url, pinned_urls, host_header, ascii_sni = (
                    await scraper._resolve_and_pin_public_url(current_url)
                )
                req_headers = {**base_headers, "Host": host_header}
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
                    current_url = redirect_target
                    continue
                if fetched is not None:
                    raw_bytes = fetched
                    break
                if last_connect_err is not None:
                    raise last_connect_err
            else:
                raise ValueError("Too many redirects while downloading image.")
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

    img_dir = get_images_dir()
    filename = f"{uuid.uuid4().hex}.{ext}"
    tmp_path = img_dir / f".{filename}.tmp"
    final_path = img_dir / filename
    try:
        tmp_path.write_bytes(raw_bytes)
        os.replace(tmp_path, final_path)
    except OSError as exc:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        if raise_on_error:
            raise ValueError(f"Could not save recipe image ({type(exc).__name__}).") from exc
        return None

    return filename
