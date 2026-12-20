from __future__ import annotations

import asyncio
import base64
import json
import mimetypes
import re
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, TypeVar

import httpx
from pydantic import BaseModel

from app.services.safe_http import err_detail, extract_json_block, make_client_kwargs

T = TypeVar("T", bound=BaseModel)

GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta"
MAX_INLINE_AUDIO_BYTES = 14 * 1024 * 1024  # Keeps base64 (~18.7 MB) under Gemini's 20 MB inline cap

_MODEL_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
_GEMINI_AUDIO_MIME_BY_EXT = {
    ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav",
    ".ogg": "audio/ogg", ".opus": "audio/ogg", ".flac": "audio/flac", ".webm": "audio/webm", ".mp4": "video/mp4",
}


class GeminiError(Exception):
    """Raised when the Google Gemini API fails, rejects auth, or returns an invalid payload."""


def normalize_model_id(raw_model: str) -> str:
    """Validate and normalize a Gemini model ID (stripping optional 'models/' prefix)."""
    cleaned = (raw_model or "").strip().removeprefix("models/")
    if not cleaned or ".." in cleaned or not _MODEL_ID_RE.match(cleaned):
        raise ValueError("Invalid Gemini model ID. Use a model name like 'gemini-2.5-flash' or 'gemini-2.5-pro'.")
    return cleaned


def validate_api_key_format(raw_key: str) -> str:
    """Validate printable ASCII format for a Gemini API key (raises ValueError on invalid chars)."""
    cleaned = (raw_key or "").strip()
    if not cleaned:
        raise ValueError("Gemini API key cannot be empty.")
    if any(not (33 <= ord(ch) <= 126) for ch in cleaned):
        raise ValueError("Gemini API key must contain only printable ASCII characters without whitespace.")
    return cleaned


def _require_key_and_model(api_key: str, model: str | None = None) -> tuple[str, str]:
    if not (cleaned := (api_key or "").strip()):
        raise GeminiError("Gemini API key is not configured. Add it in Settings or GEMINI_API_KEY.")
    try:
        return validate_api_key_format(cleaned), (normalize_model_id(model) if model is not None else "")
    except ValueError as exc:
        raise GeminiError(str(exc)) from exc


def _headers(api_key: str) -> dict[str, str]:
    return {"x-goog-api-key": api_key, "Content-Type": "application/json"}


def _extract_error_message_from_text(raw_text: str) -> str:
    try:
        payload = json.loads(raw_text)
        if isinstance(payload, list) and payload and isinstance(payload[0], dict):
            payload = payload[0]
        if isinstance(payload, dict) and (err := payload.get("error")):
            if isinstance(err, dict) and err.get("message"):
                return str(err["message"])[:300]
            if isinstance(err, str):
                return err[:300]
    except Exception:
        pass
    return raw_text[:300]


def _resolve_audio_mime_type(audio_path: Path) -> str:
    if (ext := audio_path.suffix.lower()) in _GEMINI_AUDIO_MIME_BY_EXT:
        return _GEMINI_AUDIO_MIME_BY_EXT[ext]
    guessed = mimetypes.guess_type(audio_path.name)[0]
    return guessed if guessed and guessed.startswith(("audio/", "video/")) else "audio/mpeg"


def _join_non_thought_parts(parts: Any) -> str:
    if not isinstance(parts, list):
        return ""
    return "".join(
        p["text"]
        for p in parts
        if isinstance(p, dict) and not p.get("thought") and isinstance(p.get("text"), str) and p["text"]
    )


def _extract_candidate_text(payload: dict[str, Any]) -> tuple[str, str | None]:
    """Extract non-thought text and finishReason from a Gemini GenerateContentResponse."""
    if err := payload.get("error"):
        raise GeminiError(f"Gemini API error: {err.get('message') if isinstance(err, dict) else err}")
    if isinstance(fb := payload.get("promptFeedback"), dict) and fb.get("blockReason"):
        raise GeminiError(f"Gemini blocked the prompt ({fb['blockReason']}).")

    candidates = payload.get("candidates")
    if not isinstance(candidates, list) or not candidates:
        return "", None
    cand = candidates[0] if isinstance(candidates[0], dict) else {}
    parts = cand["content"].get("parts") if isinstance(cand.get("content"), dict) else []
    finish = cand.get("finishReason")
    return _join_non_thought_parts(parts), str(finish) if finish else None


def _check_complete_finish_reason(finish_reason: str | None, context: str) -> None:
    if finish_reason and finish_reason != "STOP":
        if finish_reason == "MAX_TOKENS":
            raise GeminiError(f"Gemini {context} was truncated by MAX_TOKENS.")
        raise GeminiError(f"Gemini stopped {context} early ({finish_reason}).")


def _to_gemini_payload(
    messages: list[dict[str, str]], *, temperature: float, response_schema: dict[str, Any] | None = None
) -> dict[str, Any]:
    system_parts: list[str] = []
    contents: list[dict[str, Any]] = []
    for msg in messages:
        role, text = (msg.get("role") or "user").strip().lower(), str(msg.get("content") or "")
        if role == "system":
            if text.strip():
                system_parts.append(text)
            continue
        g_role = "model" if role in ("assistant", "model") else "user"
        if contents and contents[-1]["role"] == g_role:
            contents[-1]["parts"].append({"text": text})
        else:
            contents.append({"role": g_role, "parts": [{"text": text}]})

    if not contents:
        contents = [{"role": "user", "parts": [{"text": "Hello"}]}]
    elif contents[0]["role"] == "model":
        contents.insert(0, {"role": "user", "parts": [{"text": "Continue."}]})

    gen_config: dict[str, Any] = {"temperature": temperature}
    if response_schema is not None:
        gen_config.update(responseMimeType="application/json", responseJsonSchema=response_schema)
    body: dict[str, Any] = {"contents": contents, "generationConfig": gen_config}
    if system_parts:
        body["systemInstruction"] = {"parts": [{"text": "\n\n".join(system_parts)}]}
    return body


async def _gemini_json_request(
    method: str,
    url: str,
    api_key: str,
    *,
    label: str,
    timeout: httpx.Timeout,
    body: dict[str, Any] | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    hdrs = _headers(api_key) if body is not None else {"x-goog-api-key": api_key}
    try:
        async with httpx.AsyncClient(**make_client_kwargs(timeout, transport)) as client:
            resp = await client.request(method, url, headers=hdrs, json=body)
            if resp.status_code >= 300:
                raise GeminiError(f"{label} returned HTTP {resp.status_code}: {_extract_error_message_from_text(resp.text)}")
            data = resp.json()
    except GeminiError:
        raise
    except Exception as exc:
        verb = "Could not reach" if method == "GET" else "Failed calling"
        raise GeminiError(f"{verb} {label} ({err_detail(exc)}).") from exc
    if not isinstance(data, dict):
        raise GeminiError(f"{label} returned a non-object JSON payload.")
    return data


async def list_models(api_key: str, *, transport: httpx.AsyncBaseTransport | None = None) -> list[dict[str, Any]]:
    """List available Gemini generateContent models for the supplied API key."""
    key, _ = _require_key_and_model(api_key)
    payload = await _gemini_json_request(
        "GET", f"{GEMINI_API_BASE}/models?pageSize=1000", key, label="Gemini API", timeout=httpx.Timeout(12.0), transport=transport
    )
    if not isinstance(raw_models := payload.get("models"), list):
        raise GeminiError("Unexpected 'models' payload from Gemini API.")
    return [
        {
            "name": short_name,
            "display_name": str(item.get("displayName") or short_name),
            "description": str(item.get("description") or ""),
            "input_token_limit": item.get("inputTokenLimit"),
            "output_token_limit": item.get("outputTokenLimit"),
        }
        for item in raw_models
        if isinstance(item, dict)
        and isinstance(methods := item.get("supportedGenerationMethods") or [], list)
        and "generateContent" in methods
        and "gemini" in (short_name := str(item.get("name") or "").removeprefix("models/")).lower()
    ]


async def check_connection(
    api_key: str, *, transport: httpx.AsyncBaseTransport | None = None
) -> tuple[bool, list[str], str | None]:
    try:
        return True, [m["name"] for m in await list_models(api_key, transport=transport)], None
    except GeminiError as exc:
        return False, [], str(exc)


async def chat_structured(
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    response_model: type[T],
    temperature: float = 0.1,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> T:
    """Call Gemini generateContent with responseJsonSchema constrained structured output."""
    key, model_id = _require_key_and_model(api_key, model)
    data = await _gemini_json_request(
        "POST",
        f"{GEMINI_API_BASE}/models/{model_id}:generateContent",
        key,
        label="Gemini API",
        timeout=httpx.Timeout(connect=10.0, read=180.0, write=30.0, pool=10.0),
        body=_to_gemini_payload(messages, temperature=temperature, response_schema=response_model.model_json_schema()),
        transport=transport,
    )
    content_text, finish_reason = _extract_candidate_text(data)
    _check_complete_finish_reason(finish_reason, "structured response")
    if not content_text.strip():
        raise GeminiError("Gemini returned an empty response.")
    try:
        return response_model.model_validate(json.loads(extract_json_block(content_text)))
    except Exception as exc:
        raise GeminiError(f"Gemini output did not match expected schema: {exc}") from exc


async def _iter_sse_payloads(resp: httpx.Response) -> AsyncIterator[tuple[str, str | None]]:
    event_lines: list[str] = []

    def _flush() -> tuple[str, str | None] | None:
        if not event_lines:
            return None
        data_str = "\n".join(event_lines).strip()
        event_lines.clear()
        if not data_str or data_str == "[DONE]":
            return None
        chunk = json.loads(data_str)
        return _extract_candidate_text(chunk) if isinstance(chunk, dict) else None

    async for line in resp.aiter_lines():
        if line == "":
            if (parsed := _flush()) is not None:
                yield parsed
        elif line.startswith("data:"):
            event_lines.append(line[5:].lstrip(" "))
    if (parsed := _flush()) is not None:
        yield parsed


async def chat_stream(
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    temperature: float = 0.6,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> AsyncIterator[str]:
    """Stream text tokens from Gemini streamGenerateContent?alt=sse with spec-compliant SSE buffering."""
    key, model_id = _require_key_and_model(api_key, model)
    url = f"{GEMINI_API_BASE}/models/{model_id}:streamGenerateContent?alt=sse"
    timeout = httpx.Timeout(connect=10.0, read=180.0, write=30.0, pool=10.0)
    saw_finish = yielded_any = False

    try:
        async with httpx.AsyncClient(**make_client_kwargs(timeout, transport)) as client:
            async with client.stream("POST", url, headers=_headers(key), json=_to_gemini_payload(messages, temperature=temperature)) as resp:
                if resp.status_code >= 300:
                    raw_body = (await resp.aread()).decode("utf-8", errors="ignore")
                    raise GeminiError(f"Gemini API returned HTTP {resp.status_code}: {_extract_error_message_from_text(raw_body)}")
                async for token_text, finish_reason in _iter_sse_payloads(resp):
                    if token_text:
                        yielded_any = True
                        yield token_text
                    if finish_reason:
                        saw_finish = True
                        if finish_reason not in ("STOP", "MAX_TOKENS"):
                            raise GeminiError(f"Gemini stopped early ({finish_reason}).")
    except GeminiError:
        raise
    except Exception as exc:
        raise GeminiError(f"Streaming error from Gemini API ({err_detail(exc)}).") from exc

    if not saw_finish and not yielded_any:
        raise GeminiError("Gemini stream terminated unexpectedly before producing a response.")
    if not saw_finish:
        raise GeminiError("Gemini stream terminated unexpectedly before completion.")


def _read_inline_audio_file(audio_path: Path) -> bytes:
    if not audio_path.is_file():
        raise GeminiError("Audio file for Gemini transcription was not found.")
    size = audio_path.stat().st_size
    if size <= 0:
        raise GeminiError("Downloaded audio file was empty.")
    if size > MAX_INLINE_AUDIO_BYTES:
        raise ValueError("Audio clip exceeds Gemini's 14 MB inline transcription limit.")
    return audio_path.read_bytes()


async def transcribe_audio(
    api_key: str,
    model: str,
    audio_path: Path,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> str:
    """Use Gemini's native multimodal audio understanding to transcribe a Reel audio clip."""
    key, model_id = _require_key_and_model(api_key, model)
    audio_bytes = await asyncio.to_thread(_read_inline_audio_file, audio_path)
    body = {
        "contents": [{
            "role": "user",
            "parts": [
                {"text": "Transcribe all spoken narration and recipe instructions in this cooking video audio accurately, preserving measurements, temperatures, and timings. Output only the plain transcript text."},
                {"inlineData": {"mimeType": _resolve_audio_mime_type(audio_path), "data": base64.b64encode(audio_bytes).decode("ascii")}},
            ],
        }],
        "generationConfig": {"temperature": 0.0},
    }
    data = await _gemini_json_request(
        "POST",
        f"{GEMINI_API_BASE}/models/{model_id}:generateContent",
        key,
        label="Gemini audio transcription",
        timeout=httpx.Timeout(connect=10.0, read=180.0, write=60.0, pool=10.0),
        body=body,
        transport=transport,
    )
    transcript, finish_reason = _extract_candidate_text(data)
    _check_complete_finish_reason(finish_reason, "audio transcription")
    if not (cleaned := transcript.strip()):
        raise GeminiError("Gemini returned an empty audio transcript.")
    return cleaned
