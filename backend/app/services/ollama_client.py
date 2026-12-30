from __future__ import annotations

import contextlib
import json
from collections.abc import AsyncIterator
from typing import Any, TypeVar

import httpx
from pydantic import BaseModel

from app.services.llm_http import (
    HTTP_IO_ERRORS,
    LLMError,
    ThoughtCallback,
    ThoughtDelta,
    check_connection_from_lister,
    extract_api_error_message,
    parse_structured_json,
    request_json_object,
)
from app.services.safe_http import (
    err_detail,
    make_client_kwargs,
    resolve_pinned_endpoint,
    stream_pinned,
    validate_endpoint_base_url,
)

T = TypeVar("T", bound=BaseModel)


class OllamaError(LLMError):
    """Raised when Ollama is unreachable or returns an invalid response."""


def validate_ollama_base_url(raw_url: str) -> str:
    """Validate and canonicalize an Ollama base URL as a clean http(s) origin."""
    return validate_endpoint_base_url(
        raw_url, label="Ollama base URL", allow_path=False, example="http://192.168.1.50:11434"
    )


async def _prepare_request(
    base_url: str, transport: httpx.AsyncBaseTransport | None = None
) -> tuple[str, list[str], dict[str, str], dict[str, Any]]:
    try:
        safe_url = validate_ollama_base_url(base_url)
        pinned_bases, host_headers, extensions = await resolve_pinned_endpoint(
            safe_url, service_label="Ollama", transport=transport
        )
    except ValueError as exc:
        raise OllamaError(str(exc)) from exc
    return safe_url, pinned_bases, host_headers, extensions


async def list_models(base_url: str, *, transport: httpx.AsyncBaseTransport | None = None) -> list[dict]:
    safe_url, pinned_bases, host_headers, extensions = await _prepare_request(base_url, transport)
    payload = await request_json_object(
        "GET", pinned_bases, path="/api/tags", headers=host_headers, extensions=extensions,
        timeout=httpx.Timeout(10.0), label=f"Ollama at {safe_url}", error_cls=OllamaError, transport=transport,
    )
    raw_models = [] if (m := payload.get("models")) is None else m
    if not isinstance(raw_models, list):
        raise OllamaError("Unexpected 'models' payload from Ollama /api/tags.")

    out: list[dict] = []
    for m in raw_models:
        if not isinstance(m, dict) or not m.get("name"):
            continue
        details = m.get("details") if isinstance(m.get("details"), dict) else {}
        out.append({
            "name": str(m["name"]),
            "size": m.get("size"),
            "modified_at": m.get("modified_at"),
            "parameter_size": details.get("parameter_size"),
            "quantization_level": details.get("quantization_level"),
        })
    return out


async def check_connection(base_url: str) -> tuple[bool, list[str], str | None]:
    return await check_connection_from_lister(lambda: list_models(base_url), OllamaError)


async def _stream_ollama_chat(
    safe_url: str,
    pinned_bases: list[str],
    host_headers: dict[str, str],
    extensions: dict[str, Any],
    payload: dict[str, Any],
    transport: httpx.AsyncBaseTransport | None,
) -> AsyncIterator[str | ThoughtDelta]:
    client_kwargs = make_client_kwargs(httpx.Timeout(connect=10.0, read=240.0, write=30.0, pool=10.0), transport)
    saw_done = False

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            async with stream_pinned(
                client, "POST", pinned_bases, "/api/chat", headers=host_headers, extensions=extensions, json=payload
            ) as resp:
                if resp.status_code >= 300:
                    body = (await resp.aread()).decode("utf-8", errors="ignore")
                    raise OllamaError(f"Ollama returned HTTP {resp.status_code}: {extract_api_error_message(body)}")
                async for line in resp.aiter_lines():
                    if not line.strip() or not isinstance(chunk := json.loads(line), dict):
                        continue
                    if chunk.get("error"):
                        raise OllamaError(f"Ollama error: {chunk['error']}")
                    if isinstance(msg := chunk.get("message"), dict):
                        if isinstance(thinking := msg.get("thinking"), str) and thinking:
                            yield ThoughtDelta(thinking)
                        if isinstance(token := msg.get("content"), str) and token:
                            yield token
                    if chunk.get("done"):
                        saw_done = True
                        break
    except (*HTTP_IO_ERRORS, json.JSONDecodeError) as exc:
        raise OllamaError(f"Streaming error from Ollama at {safe_url}: {err_detail(exc)}") from exc

    if not saw_done:
        raise OllamaError("Ollama stream terminated unexpectedly before completion.")


async def chat_structured(
    base_url: str,
    model: str,
    messages: list[dict[str, str]],
    response_model: type[T],
    temperature: float = 0.1,
    *,
    on_thought: ThoughtCallback | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> T:
    """Call Ollama /api/chat with JSON-schema constrained structured output."""
    safe_url, pinned_bases, host_headers, extensions = await _prepare_request(base_url, transport)
    if on_thought is not None:
        payload = {
            "model": model, "messages": messages, "stream": True,
            "format": response_model.model_json_schema(), "options": {"temperature": temperature},
        }
        chunks: list[str] = []
        async with contextlib.aclosing(
            _stream_ollama_chat(safe_url, pinned_bases, host_headers, extensions, payload, transport)
        ) as items:
            async for item in items:
                if isinstance(item, ThoughtDelta):
                    await on_thought(item.text)
                else:
                    chunks.append(item)
        content = "".join(chunks)
        if not content.strip():
            raise OllamaError("Ollama returned an empty response.")
        return parse_structured_json(content, response_model, error_cls=OllamaError, label="Ollama", strip_think=True)

    payload = {
        "model": model, "messages": messages, "stream": False,
        "format": response_model.model_json_schema(), "options": {"temperature": temperature},
    }
    data = await request_json_object(
        "POST", pinned_bases, path="/api/chat", headers=host_headers, extensions=extensions, body=payload,
        timeout=httpx.Timeout(connect=10.0, read=240.0, write=30.0, pool=10.0),
        label=f"Ollama at {safe_url}", error_cls=OllamaError, transport=transport,
    )
    if data.get("error"):
        raise OllamaError(f"Ollama error: {data['error']}")
    raw_content = data["message"].get("content") if isinstance(data.get("message"), dict) else None
    content = raw_content if isinstance(raw_content, str) else ""
    if not content:
        raise OllamaError("Ollama returned an empty response.")
    return parse_structured_json(content, response_model, error_cls=OllamaError, label="Ollama", strip_think=True)


async def chat_stream(
    base_url: str,
    model: str,
    messages: list[dict[str, str]],
    temperature: float = 0.6,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> AsyncIterator[str | ThoughtDelta]:
    """Stream tokens (and thinking deltas when emitted) from Ollama /api/chat."""
    safe_url, pinned_bases, host_headers, extensions = await _prepare_request(base_url, transport)
    payload = {"model": model, "messages": messages, "stream": True, "options": {"temperature": temperature}}
    async with contextlib.aclosing(
        _stream_ollama_chat(safe_url, pinned_bases, host_headers, extensions, payload, transport)
    ) as items:
        async for item in items:
            yield item
