from __future__ import annotations

import asyncio
import json
import logging
import math
import os
import re
import shutil
import signal
import sys
import tempfile
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Literal
from urllib.parse import urlparse

import httpx

from app.services import gemini_client, whisper_client

logger = logging.getLogger(__name__)


class DependencyUnavailableError(RuntimeError):
    """Raised when a required server dependency (e.g. yt-dlp) is missing."""


class CookiesReadError(RuntimeError):
    """Raised when a mounted cookies.txt file cannot be read on the server."""

MAX_VIDEO_DURATION_SECONDS = 600  # 10 minutes max for recipe reels/shorts
MAX_AUDIO_BYTES = 25 * 1024 * 1024  # 25 MB cap
MAX_CAPTION_CHARS = 8_000
MAX_SOCIAL_TEXT_CHARS = 16_000
YTDLP_METADATA_TIMEOUT = 35.0
YTDLP_DOWNLOAD_TIMEOUT = 90.0

CommandRunner = Callable[[list[str], float], Awaitable[tuple[int, str, str]]]

_INSTAGRAM_HOSTS = frozenset({"instagram.com", "www.instagram.com", "m.instagram.com"})
_TIKTOK_HOSTS = frozenset(
    {"tiktok.com", "www.tiktok.com", "m.tiktok.com", "vm.tiktok.com", "vt.tiktok.com"}
)
_YOUTUBE_HOSTS = frozenset({"youtube.com", "www.youtube.com", "m.youtube.com"})
_IG_CREATOR_PATH_RE = re.compile(r"^/[a-z0-9._]{1,64}/(?:reel|reels|p|tv)/", flags=re.IGNORECASE)
_MEASUREMENT_RE = re.compile(
    r"(?:\b\d+(?:[./]\d+)?|[¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])\s*"
    r"(?:g|kg|ml|l|oz|lb|lbs|cup|cups|tbsp|tsp|tablespoons?|teaspoons?|cloves?|pinch|slices?|cans?|sticks?|bunch(?:es)?)\b"
    r"|\b\d{3}\s*°?\s*[fc]\b",
    flags=re.IGNORECASE,
)
_CULINARY_CUE_RE = re.compile(
    r"\b(?:ingredients|directions|instructions|method|preheat|simmer|saut[eé]|whisk|bake|roast|marinate|boil|chop|mince)\b",
    flags=re.IGNORECASE,
)


@dataclass
class SocialExtractionResult:
    text: str
    extraction_method: str
    caption: str
    transcript: str
    title: str
    uploader: str
    used_whisper: bool
    thumbnail_url: str | None = None


def _finite_float(val: object) -> float | None:
    if isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val):
        return float(val)
    return None


def _valid_http_url(raw: object) -> str | None:
    if not isinstance(raw, str):
        return None
    cleaned = raw.strip()
    try:
        parsed = urlparse(cleaned)
    except ValueError:
        return None
    return cleaned if parsed.scheme in ("http", "https") and parsed.hostname else None


def _pick_thumbnail_url(info: dict) -> str | None:
    if direct := _valid_http_url(info.get("thumbnail")):
        return direct
    raw_thumbs = info.get("thumbnails")
    if not isinstance(raw_thumbs, list):
        return None
    candidates: list[tuple[int, str]] = []
    for entry in raw_thumbs:
        if isinstance(entry, dict) and (url := _valid_http_url(entry.get("url"))):
            w = _finite_float(entry.get("width"))
            candidates.append((int(w) if w is not None else 0, url))
    if not candidates:
        return None
    best_w, best_url = max(candidates, key=lambda pair: pair[0])
    return best_url if best_w > 0 else candidates[-1][1]


def _copy_cookies_if_present(cookies_path: str, dest: Path) -> bool:
    if not Path(cookies_path).is_file():
        return False
    shutil.copyfile(cookies_path, dest)
    return True


async def _build_common_ytdlp_args(
    tmpdir: Path, cookies_path: str | None, *, strict_cookies: bool
) -> list[str]:
    args = ["--ignore-config", "--no-playlist", "--no-warnings", "--socket-timeout", "15"]
    if cookies_path:
        temp_cookies = tmpdir / "cookies.txt"
        try:
            if await asyncio.to_thread(_copy_cookies_if_present, cookies_path, temp_cookies):
                args.extend(["--cookies", str(temp_cookies)])
        except OSError as exc:
            if strict_cookies:
                logger.exception("Failed to read cookies file")
                raise CookiesReadError(
                    "Could not read cookies file. Check file permissions on the mounted cookies.txt."
                ) from exc
            logger.warning("Could not read cookies file: %s", type(exc).__name__)
    return args


async def _fetch_ytdlp_metadata(
    cleaned_url: str,
    tmpdir: Path,
    cookies_path: str | None,
    runner: CommandRunner,
    *,
    strict: bool,
) -> tuple[dict | None, list[str]]:
    common_args = await _build_common_ytdlp_args(tmpdir, cookies_path, strict_cookies=strict)
    rc, stdout, stderr = await runner(
        [*common_args, "--dump-single-json", "--skip-download", "--", cleaned_url],
        YTDLP_METADATA_TIMEOUT,
    )
    if rc != 0 or not stdout.strip():
        if "no module named yt_dlp" in f"{stdout}\n{stderr}".lower():
            raise DependencyUnavailableError("yt-dlp is not installed in the backend environment.")
        if strict:
            raise ValueError(_friendly_ytdlp_error(stderr, stdout, cookies_path=cookies_path))
        return None, common_args
    try:
        info = json.loads(stdout)
    except json.JSONDecodeError as exc:
        if strict:
            raise ValueError("yt-dlp returned malformed metadata JSON for this link.") from exc
        return None, common_args
    if not isinstance(info, dict):
        if strict:
            raise ValueError("yt-dlp returned unexpected metadata format.")
        return None, common_args
    return info, common_args


@asynccontextmanager
async def _async_tempdir(prefix: str) -> AsyncIterator[Path]:
    tmp_str = await asyncio.to_thread(tempfile.mkdtemp, prefix=prefix)
    try:
        yield Path(tmp_str)
    finally:
        await asyncio.to_thread(shutil.rmtree, tmp_str, ignore_errors=True)


async def extract_social_thumbnail_url(
    url: str,
    *,
    cookies_path: str | None = None,
    run_cmd: CommandRunner | None = None,
) -> str | None:
    """Fetch only the thumbnail URL for a social video link using yt-dlp metadata."""
    cleaned_url = (url or "").strip()
    if not is_social_video_url(cleaned_url):
        return None
    async with _async_tempdir("cookerer_thumb_") as tmpdir:
        info, _ = await _fetch_ytdlp_metadata(
            cleaned_url, tmpdir, (cookies_path or "").strip() or None, run_cmd or _default_run_ytdlp, strict=False
        )
        return _pick_thumbnail_url(info) if info else None


def _has_unsafe_url_chars(cleaned: str) -> bool:
    return any(ch in cleaned for ch in ("\\", ";")) or any(ch.isspace() or ord(ch) < 32 for ch in cleaned)


def _matches_social_host_path(host: str, path: str) -> bool:
    if host in _INSTAGRAM_HOSTS:
        return path.startswith(("/reel/", "/reels/", "/p/", "/tv/", "/share/")) or bool(_IG_CREATOR_PATH_RE.match(path))
    return host in _TIKTOK_HOSTS or (host in _YOUTUBE_HOSTS and path.startswith("/shorts/"))


def is_social_video_url(raw_url: str) -> bool:
    """Return True for allowlisted short-form social video URLs (Instagram Reels/Posts, TikTok, YT Shorts)."""
    cleaned = (raw_url or "").strip()
    if not cleaned or _has_unsafe_url_chars(cleaned):
        return False
    try:
        parsed = urlparse(cleaned)
        port = parsed.port
    except ValueError:
        return False
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return False
    if "@" in parsed.netloc or parsed.username is not None or parsed.password is not None:
        return False
    if port not in (None, 80, 443):
        return False
    return _matches_social_host_path(parsed.hostname.lower().rstrip("."), (parsed.path or "").lower())


def caption_looks_like_recipe(caption: str) -> bool:
    """Heuristic check: True when non-hashtag caption text likely contains real recipe measurements."""
    stripped = re.sub(r"\s+", " ", re.sub(r"#\S+", " ", caption or "")).strip()
    if len(stripped) < 180:
        return False
    measurements = _MEASUREMENT_RE.findall(stripped)
    return len(measurements) >= 3 or (len(measurements) >= 2 and bool(_CULINARY_CUE_RE.search(stripped)))


def _build_ytdlp_command(extra_args: list[str]) -> list[str]:
    binary = shutil.which("yt-dlp")
    return [binary, *extra_args] if binary else [sys.executable, "-m", "yt_dlp", *extra_args]


async def _kill_process_group(proc: asyncio.subprocess.Process) -> None:
    if proc.returncode is not None:
        return
    try:
        if os.name == "posix" and proc.pid:
            os.killpg(proc.pid, signal.SIGKILL)
        else:
            proc.kill()
    except ProcessLookupError:
        pass
    try:
        await asyncio.wait_for(proc.wait(), timeout=5.0)
    except asyncio.TimeoutError:
        pass


async def _default_run_ytdlp(args: list[str], timeout: float) -> tuple[int, str, str]:
    try:
        proc = await asyncio.create_subprocess_exec(
            *_build_ytdlp_command(args),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=(os.name == "posix"),
        )
    except FileNotFoundError as exc:
        raise DependencyUnavailableError(
            "yt-dlp is not installed on the server. Rebuild the container or install yt-dlp."
        ) from exc

    try:
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError as exc:
        await _kill_process_group(proc)
        raise ValueError("Timed out while fetching social video metadata/audio.") from exc
    except BaseException:
        await _kill_process_group(proc)
        raise

    rc = proc.returncode if proc.returncode is not None else 1
    stdout_s = stdout_b.decode("utf-8", errors="replace")
    stderr_s = stderr_b.decode("utf-8", errors="replace")
    if rc != 0 and "no module named yt_dlp" in f"{stdout_s}\n{stderr_s}".lower():
        raise DependencyUnavailableError("yt-dlp is not installed in the backend environment.")
    return rc, stdout_s, stderr_s


def _friendly_ytdlp_error(stderr: str, stdout: str = "", cookies_path: str | None = None) -> str:
    lower = f"{stdout or ''}\n{stderr or ''}".lower()
    if "max-filesize" in lower:
        return "Video audio exceeds the 25 MB transcription limit. Paste the recipe text instead."
    if any(tok in lower for tok in ("login required", "rate-limit", "cookies")):
        target = cookies_path or "/data/cookies.txt"
        return (
            "Instagram/TikTok requested authentication or rate-limited this request. "
            f"Mount a cookies.txt file at {target} (see Settings) or paste the caption directly."
        )
    if "no module named yt_dlp" in lower:
        return "yt-dlp is not installed in the backend environment."
    lines = [ln.strip() for ln in (stderr or stdout or "").splitlines() if ln.strip()]
    snippet = lines[-1] if lines else "unknown error"
    return f"Could not extract social video ({snippet[:200]}). Paste the caption into the Paste Text tab instead."


@dataclass(frozen=True)
class _TranscriptionConfig:
    backend: str
    cookies_path: str | None = None
    whisper_base_url: str = ""
    whisper_model: str = "Systran/faster-whisper-small"
    whisper_api_key: str = ""
    gemini_api_key: str = ""
    gemini_model: str = "gemini-2.5-flash"
    whisper_transport: httpx.AsyncBaseTransport | None = None
    gemini_transport: httpx.AsyncBaseTransport | None = None


def _pick_downloaded_audio_with_size(tmpdir: Path) -> tuple[Path, int] | None:
    files = sorted(
        (
            (p, p.stat().st_size) for p in tmpdir.iterdir()
            if p.is_file() and p.name.startswith("audio.") and not p.name.endswith((".part", ".ytdl", ".temp"))
        ),
        key=lambda item: item[1],
        reverse=True,
    )
    return files[0] if files else None


async def _download_and_transcribe(
    cleaned_url: str,
    tmpdir: Path,
    common_args: list[str],
    runner: CommandRunner,
    duration: float | None,
    cfg: _TranscriptionConfig,
) -> str:
    if duration is not None and duration > MAX_VIDEO_DURATION_SECONDS:
        raise ValueError(
            f"Video is too long to transcribe ({int(duration)}s; max {MAX_VIDEO_DURATION_SECONDS}s)."
        )
    format_args = (
        ["-f", "bestaudio/best[filesize<=?26214400]/best[filesize_approx<=?26214400]/worst", "-x", "--audio-format", "mp3", "--audio-quality", "5"]
        if shutil.which("ffmpeg")
        else ["-f", "bestaudio[ext=m4a]/bestaudio/worst"]
    )
    dl_args = [*common_args, *format_args, "--max-filesize", str(MAX_AUDIO_BYTES), "-o", str(tmpdir / "audio.%(ext)s"), "--", cleaned_url]
    dl_rc, dl_stdout, dl_stderr = await runner(dl_args, YTDLP_DOWNLOAD_TIMEOUT)
    picked = await asyncio.to_thread(_pick_downloaded_audio_with_size, tmpdir) if dl_rc == 0 else None
    if picked is None:
        raise ValueError(_friendly_ytdlp_error(dl_stderr, dl_stdout, cookies_path=cfg.cookies_path))

    audio_file, size = picked
    if size > MAX_AUDIO_BYTES:
        raise ValueError("Downloaded audio exceeds the 25 MB limit.")
    if cfg.backend == "gemini" and size > gemini_client.MAX_INLINE_AUDIO_BYTES:
        raise ValueError(
            "Downloaded audio exceeds Gemini's 14 MB inline transcription limit. "
            "Paste the recipe text instead or configure Whisper."
        )
    if cfg.backend == "whisper":
        return await whisper_client.transcribe_audio(
            base_url=cfg.whisper_base_url,
            model=cfg.whisper_model,
            audio_path=audio_file,
            api_key=cfg.whisper_api_key,
            transport=cfg.whisper_transport,
        )
    return await gemini_client.transcribe_audio(
        api_key=cfg.gemini_api_key, model=cfg.gemini_model, audio_path=audio_file, transport=cfg.gemini_transport
    )


def _resolve_audio_backend(whisper_base_url: str, gemini_api_key: str, transcribe_mode: str) -> str:
    audio_backend = (
        "whisper" if (whisper_base_url or "").strip()
        else ("gemini" if (gemini_api_key or "").strip() else "")
    )
    if transcribe_mode == "always" and not audio_backend:
        raise ValueError(
            "Audio transcription was requested, but no transcription backend is configured. "
            "Configure Audio Transcription (local Whisper, Groq, or OpenAI) or switch to Gemini / OpenAI / Groq in Settings, "
            "or set Audio Transcription to Auto/Off."
        )
    return audio_backend


def _build_social_extraction_result(
    *,
    title: str,
    uploader: str,
    caption: str,
    transcript: str,
    audio_backend: str,
    thumbnail_url: str | None,
) -> SocialExtractionResult:
    stripped_caption = re.sub(r"\s+", " ", re.sub(r"#\S+", " ", caption)).strip()
    if len(stripped_caption) < 40 and not transcript:
        if not audio_backend:
            raise ValueError(
                "This Reel's caption doesn't contain enough recipe text. "
                "Configure Audio Transcription (local Whisper, Groq, or OpenAI) or switch to Gemini / OpenAI / Groq in Settings to transcribe spoken audio automatically, "
                "or paste the recipe text manually."
            )
        raise ValueError("Could not extract enough recipe text from this Reel. Try pasting the recipe text manually.")

    parts = [
        *([] if not title else [f"Title: {title}"]),
        *([] if not uploader else [f"Creator: {uploader}"]),
        *([] if not caption else [f"\nCaption:\n{caption[:MAX_CAPTION_CHARS]}"]),
        *([] if not transcript else [f"\nSpoken Audio Transcript:\n{transcript}"]),
    ]
    audio_tag = "whisper" if audio_backend == "whisper" else "gemini_audio"
    method = f"social_caption+{audio_tag}" if (caption and transcript) else (f"social_{audio_tag}" if transcript else "social_caption")

    return SocialExtractionResult(
        text="\n".join(parts).strip()[:MAX_SOCIAL_TEXT_CHARS],
        extraction_method=method,
        caption=caption,
        transcript=transcript,
        title=title,
        uploader=uploader,
        used_whisper=(audio_backend == "whisper" and bool(transcript)),
        thumbnail_url=thumbnail_url,
    )


def _should_transcribe_social(transcribe_mode: str, audio_backend: str, caption: str) -> bool:
    return transcribe_mode == "always" or (
        transcribe_mode == "auto" and bool(audio_backend) and not caption_looks_like_recipe(caption)
    )


async def extract_social_recipe_text(
    url: str,
    *,
    whisper_base_url: str = "",
    whisper_model: str = "Systran/faster-whisper-small",
    whisper_api_key: str = "",
    gemini_api_key: str = "",
    gemini_model: str = "gemini-2.5-flash",
    transcribe_mode: Literal["auto", "always", "never"] = "auto",
    cookies_path: str | None = None,
    run_cmd: CommandRunner | None = None,
    whisper_transport: httpx.AsyncBaseTransport | None = None,
    gemini_transport: httpx.AsyncBaseTransport | None = None,
) -> SocialExtractionResult:
    """Extract caption and (when needed) spoken audio transcript from a social recipe video."""
    cleaned_url = (url or "").strip()
    if not is_social_video_url(cleaned_url):
        raise ValueError("URL is not a supported Instagram Reel, TikTok, or YouTube Shorts link.")

    audio_backend = _resolve_audio_backend(whisper_base_url, gemini_api_key, transcribe_mode)
    runner = run_cmd or _default_run_ytdlp
    cleaned_cookies = (cookies_path or "").strip() or None

    async with _async_tempdir("cookerer_reel_") as tmpdir:
        info, common_args = await _fetch_ytdlp_metadata(cleaned_url, tmpdir, cleaned_cookies, runner, strict=True)
        if info is None:
            raise ValueError("yt-dlp returned unexpected metadata format.")

        title = str(info.get("title") or "").strip()
        uploader = str(info.get("uploader") or info.get("channel") or "").strip()
        caption = str(info.get("description") or "").strip()
        thumbnail_url = _pick_thumbnail_url(info)
        transcript = ""
        if _should_transcribe_social(transcribe_mode, audio_backend, caption):
            transcript = await _download_and_transcribe(
                cleaned_url,
                tmpdir,
                common_args,
                runner,
                _finite_float(info.get("duration")),
                _TranscriptionConfig(
                    backend=audio_backend,
                    cookies_path=cleaned_cookies,
                    whisper_base_url=whisper_base_url,
                    whisper_model=whisper_model,
                    whisper_api_key=whisper_api_key,
                    gemini_api_key=gemini_api_key,
                    gemini_model=gemini_model,
                    whisper_transport=whisper_transport,
                    gemini_transport=gemini_transport,
                ),
            )

    return _build_social_extraction_result(
        title=title,
        uploader=uploader,
        caption=caption,
        transcript=transcript,
        audio_backend=audio_backend,
        thumbnail_url=thumbnail_url,
    )
