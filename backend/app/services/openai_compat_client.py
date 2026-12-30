from __future__ import annotations

import contextlib
import json
import re
from collections.abc import AsyncIterator, Callable
from functools import partial
from typing import Any, TypeVar
from urllib.parse import urlparse

import httpx
from pydantic import BaseModel

from app.services.llm_http import (
    HTTP_IO_ERRORS,
    LLMError,
    ThoughtCallback,
    ThoughtDelta,
    check_connection_from_lister,
    check_stream_completed,
    parse_json_response,
    parse_structured_json,
    request_json,
    stream_sse_json,
    validate_printable_api_key,
)
from app.services.safe_http import (
    err_detail,
    make_client_kwargs,
    request_pinned,
    resolve_pinned_endpoint,
    validate_endpoint_base_url,
)

T = TypeVar("T", bound=BaseModel)


class OpenAICompatError(LLMError):
    """Raised when an OpenAI-compatible LLM endpoint fails, rejects auth, or returns an invalid payload."""


validate_api_key_format = partial(validate_printable_api_key, label="API key", allow_empty=True)


def validate_openai_base_url(raw_url: str) -> str:
    """Validate and canonicalize an OpenAI-compatible base URL (supports path prefixes like /v1 or /api/v1)."""
    return validate_endpoint_base_url(
        raw_url,
        label="Base URL",
        allow_path=True,
        strip_suffixes=("/chat/completions", "/models"),
        example="https://api.openai.com/v1",
    )


def _headers(safe_url: str, api_key: str, *, json_body: bool = True) -> dict[str, str]:
    hdrs: dict[str, str] = {}
    if json_body:
        hdrs["Content-Type"] = "application/json"
    if api_key:
        hdrs["Authorization"] = f"Bearer {api_key}"
    host = (urlparse(safe_url).hostname or "").lower()
    if host == "openrouter.ai" or host.endswith(".openrouter.ai"):
        hdrs["X-Title"] = "Cookerer"
    return hdrs


async def _prepare(
    base_url: str, api_key: str, transport: httpx.AsyncBaseTransport | None
) -> tuple[str, list[str], str, dict[str, str], dict[str, Any]]:
    try:
        safe_url = validate_openai_base_url(base_url)
        clean_key = validate_api_key_format(api_key)
        pinned_bases, host_headers, extensions = await resolve_pinned_endpoint(
            safe_url, service_label="Endpoint", transport=transport
        )
    except ValueError as exc:
        raise OpenAICompatError(str(exc)) from exc
    return safe_url, pinned_bases, clean_key, host_headers, extensions


async def list_models(
    base_url: str, api_key: str = "", *, transport: httpx.AsyncBaseTransport | None = None
) -> list[dict[str, Any]]:
    safe_url, pinned_bases, clean_key, host_headers, extensions = await _prepare(base_url, api_key, transport)
    payload = await request_json(
        "GET",
        pinned_bases,
        path="/models",
        headers={**host_headers, **_headers(safe_url, clean_key, json_body=False)},
        extensions=extensions,
        timeout=httpx.Timeout(12.0),
        label=safe_url,
        error_cls=OpenAICompatError,
        transport=transport,
    )

    raw_models = payload.get("data") if isinstance(payload, dict) else payload
    if not isinstance(raw_models, list):
        raise OpenAICompatError("Unexpected '/models' payload from OpenAI-compatible endpoint.")

    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for item in raw_models:
        if isinstance(item, str) and item.strip():
            model_id, owned_by = item.strip(), ""
        elif isinstance(item, dict) and item.get("id"):
            model_id = str(item["id"]).strip()
            owned_by = str(item.get("owned_by") or "")
        else:
            continue
        if model_id and model_id not in seen:
            seen.add(model_id)
            out.append({"name": model_id, "owned_by": owned_by})
    out.sort(key=lambda m: m["name"].lower())
    return out


async def check_connection(
    base_url: str, api_key: str = "", *, transport: httpx.AsyncBaseTransport | None = None
) -> tuple[bool, list[str], str | None]:
    return await check_connection_from_lister(
        lambda: list_models(base_url, api_key, transport=transport), OpenAICompatError
    )


def _with_schema_instruction(messages: list[dict[str, str]], schema: dict[str, Any]) -> list[dict[str, str]]:
    directive = (
        "\n\nRespond with a single valid JSON object matching this JSON Schema (no markdown fences or commentary):\n"
        f"{json.dumps(schema, separators=(',', ':'))}"
    )
    out = [dict(m) for m in messages]
    if out and (out[0].get("role") or "").strip().lower() == "system":
        out[0]["content"] = f"{out[0].get('content', '')}{directive}"
    else:
        out.insert(0, {"role": "system", "content": directive.strip()})
    return out


def _coerce_text_content(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(
            str(part.get("text") or "") for part in content if isinstance(part, dict) and part.get("type") == "text"
        )
    return ""


def _extract_choice_content(data: dict[str, Any]) -> tuple[str, str | None]:
    if err := data.get("error"):
        raise OpenAICompatError(f"API error: {err.get('message') if isinstance(err, dict) else err}")
    choices = data.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise OpenAICompatError("Endpoint returned no choices.")
    choice = choices[0]
    msg = choice.get("message") if isinstance(choice.get("message"), dict) else {}
    finish = choice.get("finish_reason")
    return _coerce_text_content(msg.get("content", "")), str(finish) if finish else None


def _is_unsupported_response_format_error(exc: OpenAICompatError) -> bool:
    msg = str(exc).lower()
    return ("http 400" in msg or "http 422" in msg) and any(
        k in msg for k in ("response_format", "json_object", "json mode", "structured output")
    )


async def _collect_streamed_structured(
    stream: AsyncIterator[str | ThoughtDelta],
    response_model: type[T],
    on_thought: ThoughtCallback,
    *,
    on_item: Callable[[], None] | None = None,
) -> T:
    chunks: list[str] = []
    async with contextlib.aclosing(stream) as items:
        async for item in items:
            if on_item is not None:
                on_item()
            if isinstance(item, ThoughtDelta):
                await on_thought(item.text)
            else:
                chunks.append(item)
    content = "".join(chunks)
    if not content.strip():
        raise OpenAICompatError("Endpoint returned an empty response.")
    return parse_structured_json(content, response_model, error_cls=OpenAICompatError, label="Model", strip_think=True)


async def _chat_structured_stream(
    safe_url: str,
    pinned_bases: list[str],
    hdrs: dict[str, str],
    extensions: dict[str, Any],
    model_id: str,
    messages: list[dict[str, str]],
    response_model: type[T],
    temperature: float,
    on_thought: ThoughtCallback,
    transport: httpx.AsyncBaseTransport | None,
) -> T:
    timeout = httpx.Timeout(connect=10.0, read=240.0, write=30.0, pool=10.0)
    schema_messages = _with_schema_instruction(messages, response_model.model_json_schema())
    is_reasoning = _is_official_openai_reasoning(safe_url, model_id)

    if is_reasoning:
        emitted = False

        def _mark_emitted() -> None:
            nonlocal emitted
            emitted = True

        try:
            return await _collect_streamed_structured(
                _stream_responses(
                    safe_url,
                    pinned_bases,
                    hdrs,
                    extensions,
                    model_id,
                    schema_messages,
                    timeout,
                    transport,
                    json_mode=True,
                    strict_finish=True,
                ),
                response_model,
                on_thought,
                on_item=_mark_emitted,
            )
        except OpenAICompatError as exc:
            if emitted or not _is_responses_fallback_error(exc):
                raise

    payload: dict[str, Any] = {
        "model": model_id,
        "messages": schema_messages,
        "stream": True,
        "response_format": {"type": "json_object"},
    }
    if not is_reasoning:
        payload["temperature"] = temperature
    try:
        return await _collect_streamed_structured(
            _stream_chat_completions(
                safe_url, pinned_bases, hdrs, extensions, payload, timeout, transport, strict_finish=True
            ),
            response_model,
            on_thought,
        )
    except OpenAICompatError as exc:
        if not _is_unsupported_response_format_error(exc):
            raise
    payload.pop("response_format", None)
    return await _collect_streamed_structured(
        _stream_chat_completions(
            safe_url, pinned_bases, hdrs, extensions, payload, timeout, transport, strict_finish=True
        ),
        response_model,
        on_thought,
    )


async def chat_structured(
    base_url: str,
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    response_model: type[T],
    temperature: float = 0.1,
    *,
    on_thought: ThoughtCallback | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> T:
    """Call /chat/completions expecting JSON matching response_model, falling back cleanly if response_format is unsupported."""
    if not (model_id := (model or "").strip()):
        raise OpenAICompatError("Model name is not configured.")
    safe_url, pinned_bases, clean_key, host_headers, extensions = await _prepare(base_url, api_key, transport)
    hdrs = {**host_headers, **_headers(safe_url, clean_key)}
    if on_thought is not None:
        return await _chat_structured_stream(
            safe_url, pinned_bases, hdrs, extensions, model_id, messages, response_model, temperature, on_thought, transport
        )
    payload: dict[str, Any] = {
        "model": model_id,
        "messages": _with_schema_instruction(messages, response_model.model_json_schema()),
        "stream": False,
        "temperature": temperature,
        "response_format": {"type": "json_object"},
    }

    try:
        async with httpx.AsyncClient(
            **make_client_kwargs(httpx.Timeout(connect=10.0, read=240.0, write=30.0, pool=10.0), transport)
        ) as client:
            resp = await request_pinned(
                client, "POST", pinned_bases, "/chat/completions", headers=hdrs, extensions=extensions, json=payload
            )
            if resp.status_code in (400, 422) and any(
                k in resp.text.lower() for k in ("response_format", "json_object", "json mode", "structured output")
            ):
                payload.pop("response_format", None)
                resp = await request_pinned(
                    client, "POST", pinned_bases, "/chat/completions", headers=hdrs, extensions=extensions, json=payload
                )
            data = parse_json_response(resp, label="Endpoint", error_cls=OpenAICompatError)
    except HTTP_IO_ERRORS as exc:
        raise OpenAICompatError(f"Failed calling {safe_url} ({err_detail(exc)}).") from exc

    if not isinstance(data, dict):
        raise OpenAICompatError("Endpoint returned a non-object JSON payload.")
    content, finish_reason = _extract_choice_content(data)
    if finish_reason == "length":
        raise OpenAICompatError("Structured response was truncated by max tokens.")
    if finish_reason in ("content_filter", "error"):
        raise OpenAICompatError(f"Structured response stopped early ({finish_reason}).")
    if not content.strip():
        raise OpenAICompatError("Endpoint returned an empty response.")
    return parse_structured_json(content, response_model, error_cls=OpenAICompatError, label="Model", strip_think=True)


_OPENAI_REASONING_MODEL_RE = re.compile(r"^(?:o[1-9]|gpt-[5-9])", re.IGNORECASE)


def _is_official_openai_reasoning(safe_url: str, model_id: str) -> bool:
    host = (urlparse(safe_url).hostname or "").lower()
    return host == "api.openai.com" and bool(_OPENAI_REASONING_MODEL_RE.match(model_id))


def _extract_reasoning_delta(delta: dict[str, Any]) -> str:
    for key in ("reasoning_content", "reasoning"):
        if text := _coerce_text_content(delta.get(key)):
            return text
    details = delta.get("reasoning_details")
    if isinstance(details, list):
        return "".join(
            str(item.get("summary") or item.get("text") or "")
            for item in details
            if isinstance(item, dict)
        )
    return ""


def _parse_openai_sse_chunk(chunk: dict[str, Any], *, strict_finish: bool = False) -> tuple[str, str, bool]:
    """Parse one Chat Completions SSE JSON dict; returns (thought_text, token_text, is_finished)."""
    if err := chunk.get("error"):
        raise OpenAICompatError(f"API error: {err.get('message') if isinstance(err, dict) else err}")
    choices = chunk.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return "", "", False
    choice = choices[0]
    delta = choice.get("delta") if isinstance(choice.get("delta"), dict) else {}
    thought = _extract_reasoning_delta(delta)
    token = _coerce_text_content(delta.get("content"))
    finish = choice.get("finish_reason")
    if strict_finish and str(finish) == "length":
        raise OpenAICompatError("Structured response was truncated by max tokens.")
    if finish and str(finish) in ("content_filter", "error"):
        raise OpenAICompatError(f"Model stopped streaming early ({finish}).")
    return thought, token, bool(finish)


def _to_responses_payload(
    messages: list[dict[str, str]], model_id: str, *, json_mode: bool = False
) -> dict[str, Any]:
    instructions: list[str] = []
    items: list[dict[str, str]] = []
    for msg in messages:
        role = (msg.get("role") or "user").strip().lower()
        text = str(msg.get("content") or "")
        if role == "system":
            if text.strip():
                instructions.append(text)
            continue
        items.append({"role": "assistant" if role in ("assistant", "model") else "user", "content": text})
    if not items:
        items = [{"role": "user", "content": "Hello"}]
    payload: dict[str, Any] = {
        "model": model_id,
        "input": items,
        "reasoning": {"summary": "auto"},
        "stream": True,
    }
    if json_mode:
        payload["text"] = {"format": {"type": "json_object"}}
    if instructions:
        payload["instructions"] = "\n\n".join(instructions)
    return payload


def _parse_responses_sse_event(chunk: dict[str, Any], *, strict_finish: bool = False) -> tuple[str, str, bool]:
    """Parse one OpenAI Responses API SSE JSON dict; returns (thought_text, token_text, is_finished)."""
    evt_type = str(chunk.get("type") or "")
    if evt_type == "error":
        err = chunk.get("error")
        msg = err.get("message") if isinstance(err, dict) else chunk.get("message") or err
        raise OpenAICompatError(f"API error: {msg}")
    if evt_type == "response.failed":
        resp_obj = chunk.get("response") if isinstance(chunk.get("response"), dict) else {}
        err = resp_obj.get("error") if isinstance(resp_obj.get("error"), dict) else {}
        raise OpenAICompatError(f"API error: {err.get('message') or 'Response failed.'}")
    if evt_type == "response.reasoning_summary_text.delta":
        delta = chunk.get("delta")
        return (delta if isinstance(delta, str) else ""), "", False
    if evt_type == "response.output_text.delta":
        delta = chunk.get("delta")
        return "", (delta if isinstance(delta, str) else ""), False
    if evt_type == "response.incomplete":
        if strict_finish:
            raise OpenAICompatError("Structured response was truncated by max tokens.")
        return "", "", True
    return "", "", evt_type == "response.completed"


def _is_responses_fallback_error(exc: OpenAICompatError) -> bool:
    msg = str(exc)
    return any(code in msg for code in ("HTTP 400", "HTTP 403", "HTTP 404"))


async def _stream_responses(
    safe_url: str,
    pinned_bases: list[str],
    headers: dict[str, str],
    extensions: dict[str, Any],
    model_id: str,
    messages: list[dict[str, str]],
    timeout: httpx.Timeout,
    transport: httpx.AsyncBaseTransport | None,
    *,
    json_mode: bool = False,
    strict_finish: bool = False,
) -> AsyncIterator[str | ThoughtDelta]:
    saw_done = yielded_any = False
    async with contextlib.aclosing(
        stream_sse_json(
            pinned_bases,
            path="/responses",
            headers=headers,
            extensions=extensions,
            body=_to_responses_payload(messages, model_id, json_mode=json_mode),
            timeout=timeout,
            label=safe_url,
            error_cls=OpenAICompatError,
            transport=transport,
        )
    ) as events:
        async for chunk in events:
            thought, token, finished = _parse_responses_sse_event(chunk, strict_finish=strict_finish)
            if thought:
                yielded_any = True
                yield ThoughtDelta(thought)
            if token:
                yielded_any = True
                yield token
            if finished:
                saw_done = True

    check_stream_completed(saw_done, yielded_any, label="Stream", error_cls=OpenAICompatError)


async def _stream_chat_completions(
    safe_url: str,
    pinned_bases: list[str],
    headers: dict[str, str],
    extensions: dict[str, Any],
    payload: dict[str, Any],
    timeout: httpx.Timeout,
    transport: httpx.AsyncBaseTransport | None,
    *,
    strict_finish: bool = False,
) -> AsyncIterator[str | ThoughtDelta]:
    saw_done = yielded_any = False

    def _mark_done() -> None:
        nonlocal saw_done
        saw_done = True

    async with contextlib.aclosing(
        stream_sse_json(
            pinned_bases,
            path="/chat/completions",
            headers=headers,
            extensions=extensions,
            body=payload,
            timeout=timeout,
            label=safe_url,
            error_cls=OpenAICompatError,
            transport=transport,
            on_done=_mark_done,
        )
    ) as events:
        async for chunk in events:
            thought, token, finished = _parse_openai_sse_chunk(chunk, strict_finish=strict_finish)
            if thought:
                yielded_any = True
                yield ThoughtDelta(thought)
            if token:
                yielded_any = True
                yield token
            if finished:
                saw_done = True

    check_stream_completed(saw_done, yielded_any, label="Stream", error_cls=OpenAICompatError)


async def chat_stream(
    base_url: str,
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    temperature: float = 0.6,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> AsyncIterator[str | ThoughtDelta]:
    """Stream text (and reasoning summary) deltas over SSE."""
    if not (model_id := (model or "").strip()):
        raise OpenAICompatError("Model name is not configured.")
    timeout = httpx.Timeout(connect=10.0, read=240.0, write=30.0, pool=10.0)
    safe_url, pinned_bases, clean_key, host_headers, extensions = await _prepare(base_url, api_key, transport)
    hdrs = {**host_headers, **_headers(safe_url, clean_key)}

    if _is_official_openai_reasoning(safe_url, model_id):
        emitted = False
        try:
            async with contextlib.aclosing(
                _stream_responses(safe_url, pinned_bases, hdrs, extensions, model_id, messages, timeout, transport)
            ) as items:
                async for item in items:
                    emitted = True
                    yield item
            return
        except OpenAICompatError as exc:
            if emitted or not _is_responses_fallback_error(exc):
                raise

    payload: dict[str, Any] = {"model": model_id, "messages": messages, "stream": True}
    if not _is_official_openai_reasoning(safe_url, model_id):
        payload["temperature"] = temperature
    async with contextlib.aclosing(
        _stream_chat_completions(safe_url, pinned_bases, hdrs, extensions, payload, timeout, transport)
    ) as items:
        async for item in items:
            yield item
