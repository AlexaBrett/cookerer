from __future__ import annotations

import asyncio
import json
import math
import os
import re
import shutil
import signal
import sys
import tempfile
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Literal
from urllib.parse import urlparse

import httpx

from app.services import gemini_client, whisper_client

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


def _pick_thumbnail_url(info: dict) -> str | None:
    direct = info.get("thumbnail")
    if isinstance(direct, str):
        cleaned = direct.strip()
        parsed = urlparse(cleaned)
        if parsed.scheme in ("http", "https") and parsed.netloc:
            return cleaned

    raw_thumbs = info.get("thumbnails")
    if isinstance(raw_thumbs, list):
        candidates: list[tuple[int, str]] = []
        for entry in raw_thumbs:
            if not isinstance(entry, dict):
                continue
            url = entry.get("url")
            if not isinstance(url, str):
                continue
            cleaned = url.strip()
            parsed = urlparse(cleaned)
            if parsed.scheme not in ("http", "https") or not parsed.netloc:
                continue
            w = entry.get("width")
            width = (
                int(w)
                if isinstance(w, (int, float)) and not isinstance(w, bool) and math.isfinite(w)
                else 0
            )
            candidates.append((width, cleaned))
        if candidates:
            best_w, best_url = max(candidates, key=lambda pair: pair[0])
            return best_url if best_w > 0 else candidates[-1][1]
    return None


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
    runner = run_cmd or _default_run_ytdlp
    cleaned_cookies_path = (cookies_path or "").strip() or None

    with tempfile.TemporaryDirectory(prefix="cookerer_thumb_") as tmp_str:
        tmpdir = Path(tmp_str)
        common_args = [
            "--ignore-config",
            "--no-playlist",
            "--no-warnings",
            "--socket-timeout",
            "15",
        ]
        if cleaned_cookies_path and Path(cleaned_cookies_path).is_file():
            temp_cookies = tmpdir / "cookies.txt"
            try:
                await asyncio.to_thread(shutil.copyfile, cleaned_cookies_path, temp_cookies)
                common_args.extend(["--cookies", str(temp_cookies)])
            except OSError:
                pass
        meta_args = [*common_args, "--dump-single-json", "--skip-download", "--", cleaned_url]
        rc, stdout, _stderr = await runner(meta_args, YTDLP_METADATA_TIMEOUT)
        if rc != 0 or not stdout.strip():
            return None
        try:
            info = json.loads(stdout)
        except json.JSONDecodeError:
            return None
        return _pick_thumbnail_url(info) if isinstance(info, dict) else None


def is_social_video_url(raw_url: str) -> bool:
    """Return True for allowlisted short-form social video URLs (Instagram Reels/Posts, TikTok, YT Shorts)."""
    cleaned = (raw_url or "").strip()
    if not cleaned:
        return False
    if any(ch in cleaned for ch in ("\\", ";")) or any(
        ch.isspace() or ord(ch) < 32 for ch in cleaned
    ):
        return False

    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return False
    if "@" in parsed.netloc or parsed.username is not None or parsed.password is not None:
        return False

    try:
        port = parsed.port
    except ValueError:
        return False
    if port not in (None, 80, 443):
        return False

    host = parsed.hostname.lower().rstrip(".")
    path = (parsed.path or "").lower()

    if host in _INSTAGRAM_HOSTS:
        if any(path.startswith(prefix) for prefix in ("/reel/", "/reels/", "/p/", "/tv/", "/share/")):
            return True
        return bool(_IG_CREATOR_PATH_RE.match(path))
    if host in _TIKTOK_HOSTS:
        return True
    if host in _YOUTUBE_HOSTS and path.startswith("/shorts/"):
        return True
    return False


def caption_looks_like_recipe(caption: str) -> bool:
    """Heuristic check: True when non-hashtag caption text likely contains real recipe measurements."""
    stripped = re.sub(r"#\S+", " ", caption or "")
    stripped = re.sub(r"\s+", " ", stripped).strip()
    if len(stripped) < 180:
        return False
    measurements = _MEASUREMENT_RE.findall(stripped)
    if len(measurements) >= 3:
        return True
    if len(measurements) >= 2 and _CULINARY_CUE_RE.search(stripped):
        return True
    return False


def _build_ytdlp_command(extra_args: list[str]) -> list[str]:
    binary = shutil.which("yt-dlp")
    if binary:
        return [binary, *extra_args]
    return [sys.executable, "-m", "yt_dlp", *extra_args]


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
    cmd = _build_ytdlp_command(args)
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=(os.name == "posix"),
        )
    except FileNotFoundError as exc:
        raise ValueError(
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

    return (
        proc.returncode if proc.returncode is not None else 1,
        stdout_b.decode("utf-8", errors="replace"),
        stderr_b.decode("utf-8", errors="replace"),
    )


def _friendly_ytdlp_error(stderr: str, stdout: str = "", cookies_path: str | None = None) -> str:
    combined = f"{stdout or ''}\n{stderr or ''}"
    lower = combined.lower()
    if "larger than max-filesize" in lower or "max-filesize" in lower:
        return "Video audio exceeds the 25 MB transcription limit. Paste the recipe text instead."
    if "login required" in lower or "rate-limit" in lower or "cookies" in lower:
        target_cookies = cookies_path or "/data/cookies.txt"
        return (
            "Instagram/TikTok requested authentication or rate-limited this request. "
            f"Mount a cookies.txt file at {target_cookies} (see Settings) or paste the caption directly."
        )
    if "no module named yt_dlp" in lower:
        return "yt-dlp is not installed in the backend environment."
    lines = [ln.strip() for ln in (stderr or stdout or "").splitlines() if ln.strip()]
    snippet = lines[-1] if lines else "unknown error"
    return f"Could not extract social video ({snippet[:200]}). Paste the caption into the Paste Text tab instead."


def _pick_downloaded_audio(tmpdir: Path) -> Path | None:
    files = sorted(
        (
            p
            for p in tmpdir.iterdir()
            if p.is_file()
            and p.name.startswith("audio.")
            and not p.name.endswith((".part", ".ytdl", ".temp"))
        ),
        key=lambda p: p.stat().st_size,
        reverse=True,
    )
    return files[0] if files else None


async def extract_social_recipe_text(
    url: str,
    *,
    whisper_base_url: str = "",
    whisper_model: str = "Systran/faster-whisper-small",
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

    whisper_configured = bool((whisper_base_url or "").strip())
    gemini_audio_configured = bool((gemini_api_key or "").strip())
    audio_backend = (
        "whisper" if whisper_configured else ("gemini" if gemini_audio_configured else "")
    )
    if transcribe_mode == "always" and not audio_backend:
        raise ValueError(
            "Audio transcription was requested, but neither Whisper nor Gemini is configured. "
            "Configure Whisper or switch to Gemini in Settings, or set Audio Transcription to Auto/Off."
        )

    runner = run_cmd or _default_run_ytdlp
    cleaned_cookies_path = (cookies_path or "").strip() or None

    with tempfile.TemporaryDirectory(prefix="cookerer_reel_") as tmp_str:
        tmpdir = Path(tmp_str)
        common_args = [
            "--ignore-config",
            "--no-playlist",
            "--no-warnings",
            "--socket-timeout",
            "15",
        ]

        # Copy cookies.txt into per-request temp dir so yt-dlp never mutates or corrupts /data/cookies.txt
        if cleaned_cookies_path and Path(cleaned_cookies_path).is_file():
            temp_cookies = tmpdir / "cookies.txt"
            try:
                await asyncio.to_thread(shutil.copyfile, cleaned_cookies_path, temp_cookies)
            except OSError as exc:
                raise ValueError(
                    f"Could not read cookies file at {cleaned_cookies_path} ({type(exc).__name__}). "
                    "Check file permissions on the mounted cookies.txt."
                ) from exc
            common_args.extend(["--cookies", str(temp_cookies)])

        # Tier 1: Fetch metadata & caption without downloading media
        meta_args = [*common_args, "--dump-single-json", "--skip-download", "--", cleaned_url]
        rc, stdout, stderr = await runner(meta_args, YTDLP_METADATA_TIMEOUT)
        if rc != 0 or not stdout.strip():
            raise ValueError(_friendly_ytdlp_error(stderr, stdout, cookies_path=cleaned_cookies_path))

        try:
            info = json.loads(stdout)
        except json.JSONDecodeError as exc:
            raise ValueError("yt-dlp returned malformed metadata JSON for this link.") from exc

        if not isinstance(info, dict):
            raise ValueError("yt-dlp returned unexpected metadata format.")

        title = str(info.get("title") or "").strip()
        uploader = str(info.get("uploader") or info.get("channel") or "").strip()
        caption = str(info.get("description") or "").strip()
        thumbnail_url = _pick_thumbnail_url(info)

        duration_raw = info.get("duration")
        duration: float | None = None
        if (
            isinstance(duration_raw, (int, float))
            and not isinstance(duration_raw, bool)
            and math.isfinite(duration_raw)
        ):
            duration = float(duration_raw)

        caption_has_recipe = caption_looks_like_recipe(caption)
        should_transcribe = False
        if transcribe_mode == "always":
            should_transcribe = True
        elif transcribe_mode == "auto" and audio_backend and not caption_has_recipe:
            should_transcribe = True

        transcript = ""
        transcription_error: str | None = None
        upstream_audio_exc: Exception | None = None

        if should_transcribe:
            if duration is not None and duration > MAX_VIDEO_DURATION_SECONDS:
                transcription_error = (
                    f"Video is too long to transcribe ({int(duration)}s; max {MAX_VIDEO_DURATION_SECONDS}s)."
                )
            else:
                out_template = str(tmpdir / "audio.%(ext)s")
                if shutil.which("ffmpeg"):
                    format_args = [
                        "-f",
                        "bestaudio/best[filesize<=?26214400]/best[filesize_approx<=?26214400]/worst",
                        "-x",
                        "--audio-format",
                        "mp3",
                        "--audio-quality",
                        "5",
                    ]
                else:
                    format_args = ["-f", "bestaudio[ext=m4a]/bestaudio/worst"]

                dl_args = [
                    *common_args,
                    *format_args,
                    "--max-filesize",
                    f"{MAX_AUDIO_BYTES}",
                    "-o",
                    out_template,
                    "--",
                    cleaned_url,
                ]
                dl_rc, dl_stdout, dl_stderr = await runner(dl_args, YTDLP_DOWNLOAD_TIMEOUT)
                audio_file = _pick_downloaded_audio(tmpdir) if dl_rc == 0 else None

                if audio_file is None:
                    transcription_error = _friendly_ytdlp_error(
                        dl_stderr, dl_stdout, cookies_path=cleaned_cookies_path
                    )
                elif audio_file.stat().st_size > MAX_AUDIO_BYTES:
                    transcription_error = "Downloaded audio exceeds the 25 MB limit."
                elif (
                    audio_backend == "gemini"
                    and audio_file.stat().st_size > gemini_client.MAX_INLINE_AUDIO_BYTES
                ):
                    transcription_error = (
                        "Downloaded audio exceeds Gemini's 14 MB inline transcription limit. "
                        "Paste the recipe text instead or configure Whisper."
                    )
                elif audio_backend == "whisper":
                    try:
                        transcript = await whisper_client.transcribe_audio(
                            base_url=whisper_base_url,
                            model=whisper_model,
                            audio_path=audio_file,
                            transport=whisper_transport,
                        )
                    except whisper_client.WhisperError as exc:
                        upstream_audio_exc = exc
                        transcription_error = str(exc)
                else:
                    try:
                        transcript = await gemini_client.transcribe_audio(
                            api_key=gemini_api_key,
                            model=gemini_model,
                            audio_path=audio_file,
                            transport=gemini_transport,
                        )
                    except gemini_client.GeminiError as exc:
                        upstream_audio_exc = exc
                        transcription_error = str(exc)

            if transcription_error:
                if upstream_audio_exc is not None:
                    raise upstream_audio_exc
                raise ValueError(transcription_error)

    stripped_caption = re.sub(r"\s+", " ", re.sub(r"#\S+", " ", caption)).strip()
    if len(stripped_caption) < 40 and not transcript:
        if not audio_backend:
            raise ValueError(
                "This Reel's caption doesn't contain enough recipe text. "
                "Configure a Whisper server or switch to Google Gemini in Settings to transcribe spoken audio automatically, "
                "or paste the recipe text manually."
            )
        raise ValueError(
            "Could not extract enough recipe text from this Reel. Try pasting the recipe text manually."
        )

    capped_caption = caption[:MAX_CAPTION_CHARS]
    parts: list[str] = []
    if title:
        parts.append(f"Title: {title}")
    if uploader:
        parts.append(f"Creator: {uploader}")
    if capped_caption:
        parts.append(f"\nCaption:\n{capped_caption}")
    if transcript:
        parts.append(f"\nSpoken Audio Transcript:\n{transcript}")

    combined = "\n".join(parts).strip()

    audio_tag = "whisper" if audio_backend == "whisper" else "gemini_audio"
    if caption and transcript:
        method = f"social_caption+{audio_tag}"
    elif transcript:
        method = f"social_{audio_tag}"
    else:
        method = "social_caption"

    return SocialExtractionResult(
        text=combined[:MAX_SOCIAL_TEXT_CHARS],
        extraction_method=method,
        caption=caption,
        transcript=transcript,
        title=title,
        uploader=uploader,
        used_whisper=(audio_backend == "whisper" and bool(transcript)),
        thumbnail_url=thumbnail_url,
    )
