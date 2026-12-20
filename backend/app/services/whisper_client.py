from __future__ import annotations

import asyncio
import mimetypes
from pathlib import Path

import httpx

from app.services import ollama_client
from app.services.safe_http import err_detail, make_client_kwargs


class WhisperError(Exception):
    """Raised when the external Whisper transcription server fails or is unreachable."""


def validate_whisper_base_url(raw_url: str) -> str:
    """Validate and canonicalize an external OpenAI-compatible Whisper base URL."""
    try:
        return ollama_client.validate_ollama_base_url(raw_url)
    except ValueError as exc:
        raise ValueError(str(exc).replace("Ollama", "Whisper")) from exc


async def _ensure_whisper_host_safe(safe_url: str) -> None:
    try:
        await ollama_client._ensure_ollama_host_safe(safe_url)
    except ollama_client.OllamaError as exc:
        raise WhisperError(str(exc).replace("Ollama", "Whisper")) from exc


async def check_connection(
    base_url: str, *, transport: httpx.AsyncBaseTransport | None = None
) -> tuple[bool, list[str], str | None]:
    """Probe an OpenAI-compatible Whisper server (speaches / faster-whisper-server / whisper.cpp)."""
    try:
        safe_url = validate_whisper_base_url(base_url)
        if transport is None:
            await _ensure_whisper_host_safe(safe_url)
    except (ValueError, WhisperError) as exc:
        return False, [], str(exc)

    try:
        async with httpx.AsyncClient(**make_client_kwargs(httpx.Timeout(8.0), transport)) as client:
            resp = await client.get(f"{safe_url}/v1/models")
            if resp.is_success:
                models: list[str] = []
                try:
                    if isinstance(data := resp.json(), dict) and isinstance(data.get("data"), list):
                        models = [str(m["id"]) for m in data["data"] if isinstance(m, dict) and m.get("id")]
                except Exception:
                    pass
                return True, models, None
            if resp.status_code in (404, 405):
                health_resp = await client.get(f"{safe_url}/health")
                return (True, [], None) if health_resp.is_success else (False, [], f"Whisper server returned HTTP {health_resp.status_code}.")
            return False, [], f"Whisper server returned HTTP {resp.status_code}."
    except Exception as exc:
        return False, [], f"Could not reach Whisper at {safe_url} ({err_detail(exc)})."


def _parse_whisper_response(resp: httpx.Response) -> str:
    if "application/json" not in (resp.headers.get("content-type") or "").lower():
        transcript = resp.text.strip()
    else:
        try:
            payload = resp.json()
        except Exception as exc:
            raise WhisperError(f"Whisper returned invalid JSON: {exc}") from exc
        if not isinstance(payload, dict):
            raise WhisperError("Whisper returned a non-object JSON payload.")
        transcript = str(payload.get("text") or "").strip()
    if not transcript:
        raise WhisperError("Whisper returned an empty transcript.")
    return transcript


async def transcribe_audio(
    base_url: str, model: str, audio_path: Path, *, transport: httpx.AsyncBaseTransport | None = None
) -> str:
    """Upload a short audio clip to an OpenAI-compatible /v1/audio/transcriptions endpoint."""
    try:
        safe_url = validate_whisper_base_url(base_url)
    except ValueError as exc:
        raise WhisperError(str(exc)) from exc
    if transport is None:
        await _ensure_whisper_host_safe(safe_url)
    if not audio_path.is_file():
        raise WhisperError("Audio file for transcription was not found.")
    if not (audio_bytes := await asyncio.to_thread(audio_path.read_bytes)):
        raise WhisperError("Downloaded audio file was empty.")

    mime_type = mimetypes.guess_type(audio_path.name)[0] or "application/octet-stream"
    timeout = httpx.Timeout(connect=10.0, read=180.0, write=60.0, pool=10.0)
    try:
        async with httpx.AsyncClient(**make_client_kwargs(timeout, transport)) as client:
            resp = await client.post(
                f"{safe_url}/v1/audio/transcriptions",
                data={"model": model or "Systran/faster-whisper-small", "response_format": "json"},
                files={"file": (audio_path.name, audio_bytes, mime_type)},
            )
            if resp.status_code >= 300:
                raise WhisperError(f"Whisper returned HTTP {resp.status_code}: {resp.text[:300]}")
    except WhisperError:
        raise
    except Exception as exc:
        raise WhisperError(f"Failed calling Whisper at {safe_url}: {err_detail(exc)}") from exc

    return _parse_whisper_response(resp)
