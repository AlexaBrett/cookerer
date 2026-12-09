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

T = TypeVar("T", bound=BaseModel)

GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta"
# Gemini inlineData payload cap is 20 MB total; 14 MB raw audio stays safely under after base64 (~18.7 MB)
MAX_INLINE_AUDIO_BYTES = 14 * 1024 * 1024

_MODEL_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")

# Explicit Gemini-supported audio/container MIME map (avoids OS mimetypes quirks like audio/mp4a-latm)
_GEMINI_AUDIO_MIME_BY_EXT: dict[str, str] = {
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
    ".flac": "audio/flac",
    ".webm": "audio/webm",
    ".mp4": "video/mp4",
}


class GeminiError(Exception):
    """Raised when the Google Gemini API fails, rejects auth, or returns an invalid payload."""


def normalize_model_id(raw_model: str) -> str:
    """Validate and normalize a Gemini model ID (stripping optional 'models/' prefix)."""
    cleaned = (raw_model or "").strip()
    if cleaned.startswith("models/"):
        cleaned = cleaned[len("models/") :]
    if not cleaned or ".." in cleaned or not _MODEL_ID_RE.match(cleaned):
        raise ValueError(
            "Invalid Gemini model ID. Use a model name like 'gemini-2.5-flash' or 'gemini-2.5-pro'."
        )
    return cleaned


def validate_api_key_format(raw_key: str) -> str:
    """Validate printable ASCII format for a Gemini API key (raises ValueError on invalid chars)."""
    cleaned = (raw_key or "").strip()
    if not cleaned:
        raise ValueError("Gemini API key cannot be empty.")
    if any(not (33 <= ord(ch) <= 126) for ch in cleaned):
        raise ValueError(
            "Gemini API key must contain only printable ASCII characters without whitespace."
        )
    return cleaned


def _require_api_key(api_key: str) -> str:
    cleaned = (api_key or "").strip()
    if not cleaned:
        raise GeminiError("Gemini API key is not configured. Add it in Settings or GEMINI_API_KEY.")
    try:
        return validate_api_key_format(cleaned)
    except ValueError as exc:
        raise GeminiError(str(exc)) from exc


def _headers(api_key: str) -> dict[str, str]:
    return {
        "x-goog-api-key": api_key,
        "Content-Type": "application/json",
    }


def _extract_error_message_from_text(raw_text: str) -> str:
    try:
        payload = json.loads(raw_text)
        # Google alt=sse error payloads can arrive as a single-element JSON array: [{"error": {...}}]
        if isinstance(payload, list) and payload and isinstance(payload[0], dict):
            payload = payload[0]
        if isinstance(payload, dict):
            err = payload.get("error")
            if isinstance(err, dict) and err.get("message"):
                return str(err["message"])[:300]
            if isinstance(err, str) and err:
                return err[:300]
    except Exception:
        pass
    return raw_text[:300]


def _extract_error_message(resp: httpx.Response) -> str:
    return _extract_error_message_from_text(resp.text)


def _extract_json_block(raw: str) -> str:
    text = raw.strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, flags=re.IGNORECASE)
    if fence:
        return fence.group(1).strip()
    return text


def _resolve_audio_mime_type(audio_path: Path) -> str:
    ext = audio_path.suffix.lower()
    if ext in _GEMINI_AUDIO_MIME_BY_EXT:
        return _GEMINI_AUDIO_MIME_BY_EXT[ext]
    guessed = mimetypes.guess_type(audio_path.name)[0]
    if guessed and (guessed.startswith("audio/") or guessed.startswith("video/")):
        return guessed
    return "audio/mpeg"


def _extract_candidate_text(payload: dict[str, Any]) -> tuple[str, str | None]:
    """Extract non-thought text and finishReason from a Gemini GenerateContentResponse."""
    if payload.get("error"):
        err = payload["error"]
        msg = err.get("message") if isinstance(err, dict) else str(err)
        raise GeminiError(f"Gemini API error: {msg}")

    prompt_fb = payload.get("promptFeedback")
    if isinstance(prompt_fb, dict) and prompt_fb.get("blockReason"):
        raise GeminiError(f"Gemini blocked the prompt ({prompt_fb['blockReason']}).")

    candidates = payload.get("candidates")
    if not isinstance(candidates, list) or not candidates:
        return "", None

    cand = candidates[0] if isinstance(candidates[0], dict) else {}
    finish_reason = cand.get("finishReason")
    content = cand.get("content")
    parts = content.get("parts") if isinstance(content, dict) else None
    text_chunks: list[str] = []
    if isinstance(parts, list):
        for part in parts:
            if not isinstance(part, dict):
                continue
            # Skip Gemini 2.5 internal thinking parts so they never corrupt JSON or chat output
            if part.get("thought"):
                continue
            text_val = part.get("text")
            if isinstance(text_val, str) and text_val:
                text_chunks.append(text_val)

    return "".join(text_chunks), str(finish_reason) if finish_reason else None


def _check_complete_finish_reason(finish_reason: str | None, context: str) -> None:
    if not finish_reason or finish_reason == "STOP":
        return
    if finish_reason == "MAX_TOKENS":
        raise GeminiError(f"Gemini {context} was truncated by MAX_TOKENS.")
    raise GeminiError(f"Gemini stopped {context} early ({finish_reason}).")


def _to_gemini_payload(
    messages: list[dict[str, str]],
    *,
    temperature: float,
    response_schema: dict[str, Any] | None = None,
) -> dict[str, Any]:
    system_parts: list[str] = []
    contents: list[dict[str, Any]] = []

    for msg in messages:
        role = (msg.get("role") or "user").strip().lower()
        text = str(msg.get("content") or "")
        if role == "system":
            if text.strip():
                system_parts.append(text)
            continue

        gemini_role = "model" if role in ("assistant", "model") else "user"
        if contents and contents[-1]["role"] == gemini_role:
            contents[-1]["parts"].append({"text": text})
        else:
            contents.append({"role": gemini_role, "parts": [{"text": text}]})

    if not contents:
        contents = [{"role": "user", "parts": [{"text": "Hello"}]}]
    elif contents[0]["role"] == "model":
        contents.insert(0, {"role": "user", "parts": [{"text": "Continue."}]})

    gen_config: dict[str, Any] = {"temperature": temperature}
    if response_schema is not None:
        gen_config["responseMimeType"] = "application/json"
        gen_config["responseJsonSchema"] = response_schema

    body: dict[str, Any] = {
        "contents": contents,
        "generationConfig": gen_config,
    }
    if system_parts:
        body["systemInstruction"] = {"parts": [{"text": "\n\n".join(system_parts)}]}
    return body


async def list_models(
    api_key: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> list[dict[str, Any]]:
    """List available Gemini generateContent models for the supplied API key."""
    key = _require_api_key(api_key)
    url = f"{GEMINI_API_BASE}/models?pageSize=1000"
    client_kwargs: dict[str, Any] = {
        "timeout": httpx.Timeout(12.0),
        "follow_redirects": False,
    }
    if transport is not None:
        client_kwargs["transport"] = transport

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            resp = await client.get(url, headers={"x-goog-api-key": key})
            if resp.status_code >= 300:
                detail = _extract_error_message(resp)
                raise GeminiError(f"Gemini API returned HTTP {resp.status_code}: {detail}")
            payload = resp.json()
    except GeminiError:
        raise
    except Exception as exc:
        err_detail = f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__
        raise GeminiError(f"Could not reach Gemini API ({err_detail}).") from exc

    raw_models = payload.get("models") if isinstance(payload, dict) else None
    if not isinstance(raw_models, list):
        raise GeminiError("Unexpected 'models' payload from Gemini API.")

    out: list[dict[str, Any]] = []
    for item in raw_models:
        if not isinstance(item, dict):
            continue
        raw_name = str(item.get("name") or "")
        methods = item.get("supportedGenerationMethods") or []
        if not isinstance(methods, list) or "generateContent" not in methods:
            continue
        short_name = raw_name[len("models/") :] if raw_name.startswith("models/") else raw_name
        if "gemini" not in short_name.lower():
            continue
        out.append(
            {
                "name": short_name,
                "display_name": str(item.get("displayName") or short_name),
                "description": str(item.get("description") or ""),
                "input_token_limit": item.get("inputTokenLimit"),
                "output_token_limit": item.get("outputTokenLimit"),
            }
        )
    return out


async def check_connection(
    api_key: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[bool, list[str], str | None]:
    try:
        models = await list_models(api_key, transport=transport)
        return True, [m["name"] for m in models], None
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
    key = _require_api_key(api_key)
    try:
        model_id = normalize_model_id(model)
    except ValueError as exc:
        raise GeminiError(str(exc)) from exc

    url = f"{GEMINI_API_BASE}/models/{model_id}:generateContent"
    body = _to_gemini_payload(
        messages,
        temperature=temperature,
        response_schema=response_model.model_json_schema(),
    )
    client_kwargs: dict[str, Any] = {
        "timeout": httpx.Timeout(connect=10.0, read=180.0, write=30.0, pool=10.0),
        "follow_redirects": False,
    }
    if transport is not None:
        client_kwargs["transport"] = transport

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            resp = await client.post(url, headers=_headers(key), json=body)
            if resp.status_code >= 300:
                detail = _extract_error_message(resp)
                raise GeminiError(f"Gemini API returned HTTP {resp.status_code}: {detail}")
            data = resp.json()
    except GeminiError:
        raise
    except Exception as exc:
        err_detail = f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__
        raise GeminiError(f"Failed calling Gemini API ({err_detail}).") from exc

    if not isinstance(data, dict):
        raise GeminiError("Gemini API returned a non-object JSON payload.")

    content_text, finish_reason = _extract_candidate_text(data)
    _check_complete_finish_reason(finish_reason, "structured response")
    if not content_text.strip():
        raise GeminiError("Gemini returned an empty response.")

    cleaned = _extract_json_block(content_text)
    try:
        parsed = json.loads(cleaned)
        return response_model.model_validate(parsed)
    except Exception as exc:
        raise GeminiError(f"Gemini output did not match expected schema: {exc}") from exc


async def chat_stream(
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    temperature: float = 0.6,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> AsyncIterator[str]:
    """Stream text tokens from Gemini streamGenerateContent?alt=sse with spec-compliant SSE buffering."""
    key = _require_api_key(api_key)
    try:
        model_id = normalize_model_id(model)
    except ValueError as exc:
        raise GeminiError(str(exc)) from exc

    url = f"{GEMINI_API_BASE}/models/{model_id}:streamGenerateContent?alt=sse"
    body = _to_gemini_payload(messages, temperature=temperature)
    client_kwargs: dict[str, Any] = {
        "timeout": httpx.Timeout(connect=10.0, read=180.0, write=30.0, pool=10.0),
        "follow_redirects": False,
    }
    if transport is not None:
        client_kwargs["transport"] = transport

    saw_finish = False
    yielded_any = False

    def _parse_sse_event(data_lines: list[str]) -> tuple[str, str | None] | None:
        data_str = "\n".join(data_lines).strip()
        if not data_str or data_str == "[DONE]":
            return None
        chunk = json.loads(data_str)
        if not isinstance(chunk, dict):
            return None
        return _extract_candidate_text(chunk)

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            async with client.stream("POST", url, headers=_headers(key), json=body) as resp:
                if resp.status_code >= 300:
                    raw_body = (await resp.aread()).decode("utf-8", errors="ignore")
                    detail = _extract_error_message_from_text(raw_body)
                    raise GeminiError(f"Gemini API returned HTTP {resp.status_code}: {detail}")

                event_data_lines: list[str] = []
                async for line in resp.aiter_lines():
                    if line == "":
                        if event_data_lines:
                            parsed = _parse_sse_event(event_data_lines)
                            event_data_lines = []
                            if parsed is not None:
                                token_text, finish_reason = parsed
                                if token_text:
                                    yielded_any = True
                                    yield token_text
                                if finish_reason:
                                    saw_finish = True
                                    if finish_reason not in ("STOP", "MAX_TOKENS"):
                                        raise GeminiError(f"Gemini stopped early ({finish_reason}).")
                        continue
                    if line.startswith("data:"):
                        event_data_lines.append(line[5:].lstrip(" "))

                # Flush any trailing SSE event without final blank line at EOF
                if event_data_lines:
                    parsed = _parse_sse_event(event_data_lines)
                    if parsed is not None:
                        token_text, finish_reason = parsed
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
        err_detail = f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__
        raise GeminiError(f"Streaming error from Gemini API ({err_detail}).") from exc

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
    key = _require_api_key(api_key)
    try:
        model_id = normalize_model_id(model)
    except ValueError as exc:
        raise GeminiError(str(exc)) from exc

    audio_bytes = await asyncio.to_thread(_read_inline_audio_file, audio_path)
    mime_type = _resolve_audio_mime_type(audio_path)
    b64_audio = base64.b64encode(audio_bytes).decode("ascii")

    url = f"{GEMINI_API_BASE}/models/{model_id}:generateContent"
    body = {
        "contents": [
            {
                "role": "user",
                "parts": [
                    {
                        "text": (
                            "Transcribe all spoken narration and recipe instructions in this cooking "
                            "video audio accurately, preserving measurements, temperatures, and timings. "
                            "Output only the plain transcript text."
                        )
                    },
                    {"inlineData": {"mimeType": mime_type, "data": b64_audio}},
                ],
            }
        ],
        "generationConfig": {"temperature": 0.0},
    }
    client_kwargs: dict[str, Any] = {
        "timeout": httpx.Timeout(connect=10.0, read=180.0, write=60.0, pool=10.0),
        "follow_redirects": False,
    }
    if transport is not None:
        client_kwargs["transport"] = transport

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            resp = await client.post(url, headers=_headers(key), json=body)
            if resp.status_code >= 300:
                detail = _extract_error_message(resp)
                raise GeminiError(f"Gemini audio transcription returned HTTP {resp.status_code}: {detail}")
            data = resp.json()
    except GeminiError:
        raise
    except Exception as exc:
        err_detail = f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__
        raise GeminiError(f"Failed calling Gemini audio transcription ({err_detail}).") from exc

    if not isinstance(data, dict):
        raise GeminiError("Gemini audio transcription returned a non-object JSON payload.")

    transcript, finish_reason = _extract_candidate_text(data)
    _check_complete_finish_reason(finish_reason, "audio transcription")
    cleaned = transcript.strip()
    if not cleaned:
        raise GeminiError("Gemini returned an empty audio transcript.")
    return cleaned
