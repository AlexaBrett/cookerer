from __future__ import annotations

import asyncio
import base64
import contextlib
import mimetypes
from collections.abc import AsyncIterator
from functools import partial
from pathlib import Path
from typing import Any, TypeVar

import httpx
from pydantic import BaseModel

from app.services.llm_http import (
    LLMError,
    ThoughtCallback,
    ThoughtDelta,
    check_connection_from_lister,
    check_stream_completed,
    parse_structured_json,
    request_json_object,
    require_api_key_and_model,
    stream_sse_json,
    validate_printable_api_key,
    validate_simple_model_id,
)

T = TypeVar("T", bound=BaseModel)

GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta"
MAX_INLINE_AUDIO_BYTES = 14 * 1024 * 1024  # Keeps base64 (~18.7 MB) under Gemini's 20 MB inline cap

_GEMINI_AUDIO_MIME_BY_EXT = {
    ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav",
    ".ogg": "audio/ogg", ".opus": "audio/ogg", ".flac": "audio/flac", ".webm": "audio/webm", ".mp4": "video/mp4",
}


class GeminiError(LLMError):
    """Raised when the Google Gemini API fails, rejects auth, or returns an invalid payload."""


normalize_model_id = partial(
    validate_simple_model_id, label="Gemini", strip_prefix="models/", example="'gemini-2.5-flash' or 'gemini-2.5-pro'"
)
validate_api_key_format = partial(validate_printable_api_key, label="Gemini API key")


def _require_key_and_model(api_key: str, model: str | None = None) -> tuple[str, str]:
    return require_api_key_and_model(
        api_key, model, label="Gemini", env_var="GEMINI_API_KEY", error_cls=GeminiError,
        validate_key=validate_api_key_format, validate_model=normalize_model_id,
    )


def _headers(api_key: str, *, json_body: bool = True) -> dict[str, str]:
    return {"x-goog-api-key": api_key, **({"Content-Type": "application/json"} if json_body else {})}


def _resolve_audio_mime_type(audio_path: Path) -> str:
    if (ext := audio_path.suffix.lower()) in _GEMINI_AUDIO_MIME_BY_EXT:
        return _GEMINI_AUDIO_MIME_BY_EXT[ext]
    guessed = mimetypes.guess_type(audio_path.name)[0]
    return guessed if guessed and guessed.startswith(("audio/", "video/")) else "audio/mpeg"


def _join_parts(parts: Any, *, thought: bool) -> str:
    if not isinstance(parts, list):
        return ""
    return "".join(
        p["text"]
        for p in parts
        if isinstance(p, dict) and bool(p.get("thought")) is thought and isinstance(p.get("text"), str) and p["text"]
    )


def _extract_candidate_parts(payload: dict[str, Any]) -> tuple[str, str, str | None]:
    """Extract (thought_text, answer_text, finishReason) from a Gemini GenerateContentResponse."""
    if err := payload.get("error"):
        raise GeminiError(f"Gemini API error: {err.get('message') if isinstance(err, dict) else err}")
    if isinstance(fb := payload.get("promptFeedback"), dict) and fb.get("blockReason"):
        raise GeminiError(f"Gemini blocked the prompt ({fb['blockReason']}).")

    candidates = payload.get("candidates")
    if not isinstance(candidates, list) or not candidates:
        return "", "", None
    cand = candidates[0] if isinstance(candidates[0], dict) else {}
    parts = cand["content"].get("parts") if isinstance(cand.get("content"), dict) else []
    finish = cand.get("finishReason")
    return _join_parts(parts, thought=True), _join_parts(parts, thought=False), str(finish) if finish else None


def _extract_candidate_text(payload: dict[str, Any]) -> tuple[str, str | None]:
    """Extract non-thought text and finishReason from a Gemini GenerateContentResponse."""
    _, answer_text, finish = _extract_candidate_parts(payload)
    return answer_text, finish


def _check_complete_finish_reason(finish_reason: str | None, context: str) -> None:
    if finish_reason and finish_reason != "STOP":
        if finish_reason == "MAX_TOKENS":
            raise GeminiError(f"Gemini {context} was truncated by MAX_TOKENS.")
        raise GeminiError(f"Gemini stopped {context} early ({finish_reason}).")


def _to_gemini_payload(
    messages: list[dict[str, str]],
    *,
    temperature: float,
    response_schema: dict[str, Any] | None = None,
    include_thoughts: bool = False,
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
    if include_thoughts:
        gen_config["thinkingConfig"] = {"includeThoughts": True}
    body: dict[str, Any] = {"contents": contents, "generationConfig": gen_config}
    if system_parts:
        body["systemInstruction"] = {"parts": [{"text": "\n\n".join(system_parts)}]}
    return body


async def list_models(api_key: str, *, transport: httpx.AsyncBaseTransport | None = None) -> list[dict[str, Any]]:
    """List available Gemini generateContent models for the supplied API key."""
    key, _ = _require_key_and_model(api_key)
    payload = await request_json_object(
        "GET",
        f"{GEMINI_API_BASE}/models?pageSize=1000",
        headers=_headers(key, json_body=False),
        timeout=httpx.Timeout(12.0),
        label="Gemini API",
        error_cls=GeminiError,
        transport=transport,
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
    return await check_connection_from_lister(lambda: list_models(api_key, transport=transport), GeminiError)


async def chat_structured(
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    response_model: type[T],
    temperature: float = 0.1,
    *,
    on_thought: ThoughtCallback | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> T:
    """Call Gemini generateContent with responseJsonSchema constrained structured output."""
    key, model_id = _require_key_and_model(api_key, model)
    schema = response_model.model_json_schema()
    if on_thought is not None:
        return await _chat_structured_stream(
            key, model_id, messages, response_model, schema, temperature, on_thought=on_thought, transport=transport
        )
    data = await request_json_object(
        "POST",
        f"{GEMINI_API_BASE}/models/{model_id}:generateContent",
        headers=_headers(key),
        timeout=httpx.Timeout(connect=10.0, read=180.0, write=30.0, pool=10.0),
        label="Gemini API",
        error_cls=GeminiError,
        body=_to_gemini_payload(messages, temperature=temperature, response_schema=schema),
        transport=transport,
    )
    content_text, finish_reason = _extract_candidate_text(data)
    _check_complete_finish_reason(finish_reason, "structured response")
    if not content_text.strip():
        raise GeminiError("Gemini returned an empty response.")
    return parse_structured_json(content_text, response_model, error_cls=GeminiError, label="Gemini")


def _is_unsupported_thinking_error(exc: GeminiError) -> bool:
    msg = str(exc).lower()
    return "http 400" in msg and any(k in msg for k in ("thinking", "thought"))


async def _iter_gemini_sse(
    url: str,
    api_key: str,
    body: dict[str, Any],
    *,
    include_thoughts: bool,
    strict_finish: bool = False,
    transport: httpx.AsyncBaseTransport | None,
) -> AsyncIterator[str | ThoughtDelta]:
    saw_finish = yielded_any = False

    async with contextlib.aclosing(
        stream_sse_json(
            url,
            headers=_headers(api_key),
            body=body,
            timeout=httpx.Timeout(connect=10.0, read=180.0, write=30.0, pool=10.0),
            label="Gemini API",
            error_cls=GeminiError,
            transport=transport,
        )
    ) as events:
        async for chunk in events:
            thought_text, token_text, finish_reason = _extract_candidate_parts(chunk)
            if include_thoughts and thought_text:
                yielded_any = True
                yield ThoughtDelta(thought_text)
            if token_text:
                yielded_any = True
                yield token_text
            if finish_reason:
                saw_finish = True
                if strict_finish:
                    _check_complete_finish_reason(finish_reason, "structured response")
                elif finish_reason not in ("STOP", "MAX_TOKENS"):
                    raise GeminiError(f"Gemini stopped early ({finish_reason}).")

    check_stream_completed(saw_finish, yielded_any, label="Gemini stream", error_cls=GeminiError)


async def _stream_gemini_with_fallback(
    key: str,
    model_id: str,
    messages: list[dict[str, str]],
    *,
    temperature: float,
    response_schema: dict[str, Any] | None = None,
    include_thoughts: bool = False,
    strict_finish: bool = False,
    transport: httpx.AsyncBaseTransport | None = None,
) -> AsyncIterator[str | ThoughtDelta]:
    url = f"{GEMINI_API_BASE}/models/{model_id}:streamGenerateContent?alt=sse"
    body = _to_gemini_payload(
        messages, temperature=temperature, response_schema=response_schema, include_thoughts=include_thoughts
    )
    emitted = False
    try:
        async with contextlib.aclosing(
            _iter_gemini_sse(
                url, key, body, include_thoughts=include_thoughts, strict_finish=strict_finish, transport=transport
            )
        ) as items:
            async for item in items:
                emitted = True
                yield item
        return
    except GeminiError as exc:
        if not (include_thoughts and not emitted and _is_unsupported_thinking_error(exc)):
            raise

    fallback_body = _to_gemini_payload(
        messages, temperature=temperature, response_schema=response_schema, include_thoughts=False
    )
    async with contextlib.aclosing(
        _iter_gemini_sse(
            url, key, fallback_body, include_thoughts=False, strict_finish=strict_finish, transport=transport
        )
    ) as items:
        async for item in items:
            yield item


async def _chat_structured_stream(
    key: str,
    model_id: str,
    messages: list[dict[str, str]],
    response_model: type[T],
    schema: dict[str, Any],
    temperature: float,
    *,
    on_thought: ThoughtCallback,
    transport: httpx.AsyncBaseTransport | None,
) -> T:
    chunks: list[str] = []
    async with contextlib.aclosing(
        _stream_gemini_with_fallback(
            key,
            model_id,
            messages,
            temperature=temperature,
            response_schema=schema,
            include_thoughts=True,
            strict_finish=True,
            transport=transport,
        )
    ) as items:
        async for item in items:
            if isinstance(item, ThoughtDelta):
                await on_thought(item.text)
            else:
                chunks.append(item)
    content_text = "".join(chunks)
    if not content_text.strip():
        raise GeminiError("Gemini returned an empty response.")
    return parse_structured_json(content_text, response_model, error_cls=GeminiError, label="Gemini")


async def chat_stream(
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    temperature: float = 0.6,
    *,
    include_thoughts: bool = False,
    transport: httpx.AsyncBaseTransport | None = None,
) -> AsyncIterator[str | ThoughtDelta]:
    """Stream text tokens (and optional thought summaries) from Gemini streamGenerateContent?alt=sse."""
    key, model_id = _require_key_and_model(api_key, model)
    async with contextlib.aclosing(
        _stream_gemini_with_fallback(
            key, model_id, messages, temperature=temperature, include_thoughts=include_thoughts, transport=transport
        )
    ) as items:
        async for item in items:
            yield item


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
    data = await request_json_object(
        "POST",
        f"{GEMINI_API_BASE}/models/{model_id}:generateContent",
        headers=_headers(key),
        timeout=httpx.Timeout(connect=10.0, read=180.0, write=60.0, pool=10.0),
        label="Gemini audio transcription",
        error_cls=GeminiError,
        body=body,
        transport=transport,
    )
    transcript, finish_reason = _extract_candidate_text(data)
    _check_complete_finish_reason(finish_reason, "audio transcription")
    if not (cleaned := transcript.strip()):
        raise GeminiError("Gemini returned an empty audio transcript.")
    return cleaned
