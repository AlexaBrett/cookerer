from __future__ import annotations

import asyncio
import json
import re
import shutil
import sys
import tempfile
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Literal
from urllib.parse import urlparse

import httpx

from app.services import whisper_client

MAX_VIDEO_DURATION_SECONDS = 600  # 10 minutes max for recipe reels/shorts
MAX_AUDIO_BYTES = 25 * 1024 * 1024  # 25 MB cap
MAX_SOCIAL_TEXT_CHARS = 16_000
YTDLP_METADATA_TIMEOUT = 35.0
YTDLP_DOWNLOAD_TIMEOUT = 90.0

CommandRunner = Callable[[list[str], float], Awaitable[tuple[int, str, str]]]

_RECIPE_MEASUREMENT_RE = re.compile(
    r"(?:\b\d+(?:[./]\d+)?\s*(?:g|kg|ml|l|oz|lb|lbs|cup|cups|tbsp|tsp|tablespoons?|teaspoons?|cloves?|pinch|slices?|cans?)\b"
    r"|\b(?:ingredients|directions|instructions|method|recipe|preheat|simmer|saut[eé]|whisk|bake|roast|marinate)\b"
    r"|\b\d{3}\s*°?\s*[fc]\b)",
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


def _host_matches(hostname: str, domain: str) -> bool:
    host = hostname.lower().rstrip(".")
    return host == domain or host.endswith(f".{domain}")


def is_social_video_url(raw_url: str) -> bool:
    """Return True for supported short-form social video URLs (Instagram Reels/Posts, TikTok, YT Shorts)."""
    cleaned = (raw_url or "").strip()
    if not cleaned or any(ch.isspace() or ord(ch) < 32 for ch in cleaned):
        return False
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return False
    if parsed.username is not None or parsed.password is not None:
        return False

    host = parsed.hostname.lower().rstrip(".")
    path = (parsed.path or "").lower()

    if _host_matches(host, "instagram.com"):
        return any(
            path.startswith(prefix)
            for prefix in ("/reel/", "/reels/", "/p/", "/tv/", "/share/reel/", "/share/p/")
        )
    if _host_matches(host, "tiktok.com"):
        return True
    if _host_matches(host, "youtube.com") and path.startswith("/shorts/"):
        return True
    return False


def caption_looks_like_recipe(caption: str) -> bool:
    """Heuristic check: True when the caption itself likely contains an actual recipe."""
    cleaned = (caption or "").strip()
    if len(cleaned) < 180:
        return False
    matches = _RECIPE_MEASUREMENT_RE.findall(cleaned)
    return len(matches) >= 3


def _build_ytdlp_command(extra_args: list[str]) -> list[str]:
    binary = shutil.which("yt-dlp")
    if binary:
        return [binary, *extra_args]
    return [sys.executable, "-m", "yt_dlp", *extra_args]


async def _default_run_ytdlp(args: list[str], timeout: float) -> tuple[int, str, str]:
    cmd = _build_ytdlp_command(args)
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except FileNotFoundError as exc:
        raise ValueError(
            "yt-dlp is not installed on the server. Rebuild the container or install yt-dlp."
        ) from exc

    try:
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError as exc:
        proc.kill()
        await proc.communicate()
        raise ValueError("Timed out while fetching social video metadata/audio.") from exc

    return (
        proc.returncode if proc.returncode is not None else 1,
        stdout_b.decode("utf-8", errors="replace"),
        stderr_b.decode("utf-8", errors="replace"),
    )


def _friendly_ytdlp_error(stderr: str) -> str:
    lower = (stderr or "").lower()
    if "login required" in lower or "rate-limit" in lower or "cookies" in lower:
        return (
            "Instagram/TikTok requested authentication or rate-limited this request. "
            "Mount a cookies.txt file at /data/cookies.txt (see Settings) or paste the caption directly."
        )
    if "no module named yt_dlp" in lower:
        return "yt-dlp is not installed in the backend environment."
    snippet = (stderr or "").strip().splitlines()[-1] if (stderr or "").strip() else "unknown error"
    return f"Could not extract social video ({snippet[:200]}). Paste the caption into the Paste Text tab instead."


def _pick_downloaded_audio(tmpdir: Path) -> Path | None:
    files = sorted(
        (p for p in tmpdir.iterdir() if p.is_file() and not p.name.endswith(".part")),
        key=lambda p: p.stat().st_size,
        reverse=True,
    )
    return files[0] if files else None


async def extract_social_recipe_text(
    url: str,
    *,
    whisper_base_url: str = "",
    whisper_model: str = "Systran/faster-whisper-small",
    transcribe_mode: Literal["auto", "always", "never"] = "auto",
    cookies_path: str | None = None,
    run_cmd: CommandRunner | None = None,
    whisper_transport: httpx.AsyncBaseTransport | None = None,
) -> SocialExtractionResult:
    """Extract caption and (when needed) spoken audio transcript from a social recipe video."""
    cleaned_url = (url or "").strip()
    if not is_social_video_url(cleaned_url):
        raise ValueError("URL is not a supported Instagram Reel, TikTok, or YouTube Shorts link.")

    runner = run_cmd or _default_run_ytdlp
    common_args = ["--no-playlist", "--no-warnings", "--socket-timeout", "15"]
    if cookies_path and Path(cookies_path).is_file():
        common_args.extend(["--cookies", cookies_path])

    # Tier 1: Fetch metadata & caption without downloading media
    meta_args = [*common_args, "--dump-single-json", "--skip-download", "--", cleaned_url]
    rc, stdout, stderr = await runner(meta_args, YTDLP_METADATA_TIMEOUT)
    if rc != 0 or not stdout.strip():
        raise ValueError(_friendly_ytdlp_error(stderr))

    try:
        info = json.loads(stdout)
    except json.JSONDecodeError as exc:
        raise ValueError("yt-dlp returned malformed metadata JSON for this link.") from exc

    if not isinstance(info, dict):
        raise ValueError("yt-dlp returned unexpected metadata format.")

    title = str(info.get("title") or "").strip()
    uploader = str(info.get("uploader") or info.get("channel") or "").strip()
    caption = str(info.get("description") or "").strip()
    duration_raw = info.get("duration")
    duration = float(duration_raw) if isinstance(duration_raw, (int, float)) else None

    whisper_configured = bool((whisper_base_url or "").strip())
    if transcribe_mode == "always" and not whisper_configured:
        raise ValueError(
            "Audio transcription was requested, but Whisper is not configured. "
            "Add your Whisper server URL in Settings or switch Audio Transcription to Auto/Off."
        )

    should_transcribe = False
    if transcribe_mode == "always":
        should_transcribe = True
    elif transcribe_mode == "auto" and whisper_configured and not caption_looks_like_recipe(caption):
        should_transcribe = True

    transcript = ""
    transcription_error: str | None = None

    if should_transcribe:
        if duration is not None and duration > MAX_VIDEO_DURATION_SECONDS:
            transcription_error = (
                f"Video is too long to transcribe ({int(duration)}s; max {MAX_VIDEO_DURATION_SECONDS}s)."
            )
            if transcribe_mode == "always":
                raise ValueError(transcription_error)
        else:
            with tempfile.TemporaryDirectory(prefix="cookerer_reel_") as tmp_str:
                tmpdir = Path(tmp_str)
                out_template = str(tmpdir / "audio.%(ext)s")
                dl_args = [
                    *common_args,
                    "-f",
                    "bestaudio[ext=m4a]/bestaudio/worst",
                    "--max-filesize",
                    f"{MAX_AUDIO_BYTES}",
                    "-o",
                    out_template,
                    "--",
                    cleaned_url,
                ]
                dl_rc, _, dl_stderr = await runner(dl_args, YTDLP_DOWNLOAD_TIMEOUT)
                audio_file = _pick_downloaded_audio(tmpdir) if dl_rc == 0 else None

                if audio_file is None:
                    transcription_error = _friendly_ytdlp_error(dl_stderr)
                elif audio_file.stat().st_size > MAX_AUDIO_BYTES:
                    transcription_error = "Downloaded audio exceeds the 25 MB limit."
                else:
                    try:
                        transcript = await whisper_client.transcribe_audio(
                            base_url=whisper_base_url,
                            model=whisper_model,
                            audio_path=audio_file,
                            transport=whisper_transport,
                        )
                    except whisper_client.WhisperError as exc:
                        transcription_error = str(exc)

            if transcription_error and transcribe_mode == "always":
                raise ValueError(transcription_error)

    parts: list[str] = []
    if title:
        parts.append(f"Title: {title}")
    if uploader:
        parts.append(f"Creator: {uploader}")
    if caption:
        parts.append(f"\nCaption:\n{caption}")
    if transcript:
        parts.append(f"\nSpoken Audio Transcript:\n{transcript}")

    combined = "\n".join(parts).strip()
    if len(caption) < 40 and not transcript:
        if transcription_error:
            raise ValueError(
                f"Reel caption had little recipe text and audio transcription failed: {transcription_error}"
            )
        if not whisper_configured:
            raise ValueError(
                "This Reel's caption doesn't contain enough recipe text. "
                "Configure a Whisper server in Settings to transcribe spoken audio automatically, "
                "or paste the recipe text manually."
            )
        raise ValueError(
            "Could not extract enough recipe text from this Reel. Try pasting the recipe text manually."
        )

    if caption and transcript:
        method = "social_caption+whisper"
    elif transcript:
        method = "social_whisper"
    else:
        method = "social_caption"

    return SocialExtractionResult(
        text=combined[:MAX_SOCIAL_TEXT_CHARS],
        extraction_method=method,
        caption=caption,
        transcript=transcript,
        title=title,
        uploader=uploader,
        used_whisper=bool(transcript),
    )
