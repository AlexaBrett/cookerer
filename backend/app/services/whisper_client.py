from __future__ import annotations

import asyncio
import json
import mimetypes
from functools import partial
from pathlib import Path

import httpx

from app.services.llm_http import HTTP_IO_ERRORS, extract_api_error_message, validate_printable_api_key
from app.services.safe_http import (
    err_detail,
    make_client_kwargs,
    request_pinned,
    resolve_pinned_endpoint,
    validate_endpoint_base_url,
)

_AUDIO_MODEL_CUES = ("whisper", "transcribe", "voxtral")


class WhisperError(Exception):
    """Raised when the external Whisper transcription server fails or is unreachable."""


validate_api_key_format = partial(validate_printable_api_key, label="API key", allow_empty=True)


def validate_whisper_base_url(raw_url: str) -> str:
    """Validate and canonicalize an OpenAI-compatible Whisper/transcription base URL."""
    return validate_endpoint_base_url(
        raw_url,
        label="Whisper base URL",
        allow_path=True,
        strip_suffixes=("/audio/transcriptions", "/chat/completions", "/models"),
        example="https://api.openai.com/v1",
    )


def _endpoint_path(safe_url: str, suffix: str) -> str:
    return f"/{suffix}" if safe_url.lower().endswith("/v1") else f"/v1/{suffix}"


def _auth_headers(api_key: str) -> dict[str, str]:
    clean_key = validate_api_key_format(api_key)
    return {"Authorization": f"Bearer {clean_key}"} if clean_key else {}


def _extract_models(resp: httpx.Response) -> list[str]:
    try:
        data = resp.json()
    except (json.JSONDecodeError, UnicodeDecodeError):
        return []
    if not isinstance(data, dict) or not isinstance(data.get("data"), list):
        return []
    models = [str(m["id"]) for m in data["data"] if isinstance(m, dict) and m.get("id")]
    if len(models) > 10:
        audio_only = [m for m in models if any(cue in m.lower() for cue in _AUDIO_MODEL_CUES)]
        if audio_only:
            return sorted(dict.fromkeys(audio_only))
    return models


def _health_bases(pinned_bases: list[str]) -> list[str]:
    return [b[:-3].rstrip("/") if b.lower().endswith("/v1") else b for b in pinned_bases]


async def check_connection(
    base_url: str,
    *,
    api_key: str = "",
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[bool, list[str], str | None]:
    """Probe an OpenAI-compatible Whisper/transcription endpoint (local Speaches/Faster-Whisper or cloud Groq/OpenAI)."""
    try:
        safe_url = validate_whisper_base_url(base_url)
        headers = _auth_headers(api_key)
        pinned_bases, host_headers, extensions = await resolve_pinned_endpoint(
            safe_url, service_label="Whisper", transport=transport
        )
    except ValueError as exc:
        return False, [], str(exc)

    req_headers = {**host_headers, **headers}
    try:
        async with httpx.AsyncClient(**make_client_kwargs(httpx.Timeout(8.0), transport)) as client:
            resp = await request_pinned(
                client, "GET", pinned_bases, _endpoint_path(safe_url, "models"), headers=req_headers, extensions=extensions
            )
            if resp.is_success:
                return True, _extract_models(resp), None
            if resp.status_code in (404, 405):
                health_resp = await request_pinned(
                    client, "GET", _health_bases(pinned_bases), "/health", headers=req_headers, extensions=extensions
                )
                if health_resp.is_success:
                    return True, [], None
                return False, [], f"Transcription server returned HTTP {health_resp.status_code}."
            return False, [], f"Transcription server returned HTTP {resp.status_code}."
    except HTTP_IO_ERRORS as exc:
        return False, [], f"Could not reach transcription server at {safe_url} ({err_detail(exc)})."


def _parse_whisper_response(resp: httpx.Response) -> str:
    ctype = (resp.headers.get("content-type") or "").lower().split(";")[0].strip()
    if ctype == "application/json" or ctype.endswith("+json"):
        try:
            payload = resp.json()
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise WhisperError(f"Whisper returned invalid JSON: {exc}") from exc
        if not isinstance(payload, dict):
            raise WhisperError("Whisper returned a non-object JSON payload.")
        transcript = str(payload.get("text") or "").strip()
    elif ctype in ("", "text/plain"):
        transcript = resp.text.strip()
        if not ctype and transcript.lstrip().lower().startswith(("<!doctype", "<html")):
            raise WhisperError("Whisper returned an HTML page instead of a transcript.")
    else:
        raise WhisperError(f"Whisper returned unexpected content type '{ctype}'.")
    if not transcript:
        raise WhisperError("Whisper returned an empty transcript.")
    return transcript


def _read_audio_file(audio_path: Path) -> bytes:
    if not audio_path.is_file():
        raise WhisperError("Audio file for transcription was not found.")
    if not (audio_bytes := audio_path.read_bytes()):
        raise WhisperError("Downloaded audio file was empty.")
    return audio_bytes


async def transcribe_audio(
    base_url: str,
    model: str,
    audio_path: Path,
    *,
    api_key: str = "",
    transport: httpx.AsyncBaseTransport | None = None,
) -> str:
    """Upload a short audio clip to an OpenAI-compatible /audio/transcriptions endpoint."""
    try:
        safe_url = validate_whisper_base_url(base_url)
        headers = _auth_headers(api_key)
        pinned_bases, host_headers, extensions = await resolve_pinned_endpoint(
            safe_url, service_label="Whisper", transport=transport
        )
    except ValueError as exc:
        raise WhisperError(str(exc)) from exc
    audio_bytes = await asyncio.to_thread(_read_audio_file, audio_path)

    mime_type = mimetypes.guess_type(audio_path.name)[0] or "application/octet-stream"
    timeout = httpx.Timeout(connect=10.0, read=180.0, write=60.0, pool=10.0)
    try:
        async with httpx.AsyncClient(**make_client_kwargs(timeout, transport)) as client:
            resp = await request_pinned(
                client,
                "POST",
                pinned_bases,
                _endpoint_path(safe_url, "audio/transcriptions"),
                headers={**host_headers, **headers},
                extensions=extensions,
                data={"model": model or "Systran/faster-whisper-small", "response_format": "json"},
                files={"file": (audio_path.name, audio_bytes, mime_type)},
            )
            if resp.status_code >= 300:
                raise WhisperError(
                    f"Whisper returned HTTP {resp.status_code}: {extract_api_error_message(resp.text)}"
                )
    except HTTP_IO_ERRORS as exc:
        raise WhisperError(f"Failed calling Whisper at {safe_url}: {err_detail(exc)}") from exc

    return _parse_whisper_response(resp)
