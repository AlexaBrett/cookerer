from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any, TypeVar

import httpx
from pydantic import BaseModel

from app.services.llm_http import LLMError, is_blocked_local_ip, validate_endpoint_base_url
from app.services.safe_http import (
    err_detail,
    extract_json_block,
    make_client_kwargs,
    request_pinned,
    resolve_pinned_endpoint,
    stream_pinned,
)

T = TypeVar("T", bound=BaseModel)


class OllamaError(LLMError):
    """Raised when Ollama is unreachable or returns an invalid response."""


def validate_ollama_base_url(raw_url: str) -> str:
    """Validate and canonicalize an Ollama base URL as a clean http(s) origin."""
    return validate_endpoint_base_url(
        raw_url, label="Ollama base URL", allow_path=False, example="http://192.168.1.50:11434"
    )


async def _ensure_ollama_host_safe(
    safe_url: str, *, transport: httpx.AsyncBaseTransport | None = None
) -> tuple[list[str], dict[str, str], dict[str, Any]]:
    """Resolve and pin hostname/alternate IP forms to block link-local/metadata/multicast targets."""
    try:
        return await resolve_pinned_endpoint(
            safe_url, is_blocked_ip=is_blocked_local_ip, service_label="Ollama", transport=transport
        )
    except ValueError as exc:
        raise OllamaError(str(exc)) from exc


async def _prepare_request(
    base_url: str, timeout: httpx.Timeout, transport: httpx.AsyncBaseTransport | None
) -> tuple[str, list[str], dict[str, str], dict[str, Any], dict[str, Any]]:
    try:
        safe_url = validate_ollama_base_url(base_url)
    except ValueError as exc:
        raise OllamaError(str(exc)) from exc
    pinned_bases, host_headers, extensions = await _ensure_ollama_host_safe(safe_url, transport=transport)
    return safe_url, pinned_bases, host_headers, extensions, make_client_kwargs(timeout, transport, follow_redirects=False)


async def list_models(base_url: str, *, transport: httpx.AsyncBaseTransport | None = None) -> list[dict]:
    safe_url, pinned_bases, host_headers, extensions, client_kwargs = await _prepare_request(
        base_url, httpx.Timeout(10.0), transport
    )
    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            resp = await request_pinned(client, "GET", pinned_bases, "/api/tags", headers=host_headers, extensions=extensions)
            resp.raise_for_status()
            payload = resp.json()
        if not isinstance(payload, dict):
            raise OllamaError("Unexpected response format from Ollama /api/tags.")
        raw_models = payload.get("models")
        raw_models = [] if raw_models is None else raw_models
        if not isinstance(raw_models, list):
            raise OllamaError("Unexpected 'models' payload from Ollama /api/tags.")
    except OllamaError:
        raise
    except httpx.HTTPStatusError as exc:
        raise OllamaError(f"Ollama returned HTTP {exc.response.status_code}: {exc.response.text[:200]}") from exc
    except Exception as exc:
        raise OllamaError(f"Could not reach Ollama at {safe_url}: {type(exc).__name__}") from exc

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
    try:
        return True, [m["name"] for m in await list_models(base_url)], None
    except OllamaError as exc:
        return False, [], str(exc)


async def chat_structured(
    base_url: str,
    model: str,
    messages: list[dict[str, str]],
    response_model: type[T],
    temperature: float = 0.1,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> T:
    """Call Ollama /api/chat with JSON-schema constrained structured output."""
    safe_url, pinned_bases, host_headers, extensions, client_kwargs = await _prepare_request(
        base_url, httpx.Timeout(connect=10.0, read=240.0, write=30.0, pool=10.0), transport
    )
    payload = {
        "model": model, "messages": messages, "stream": False,
        "format": response_model.model_json_schema(), "options": {"temperature": temperature},
    }
    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            resp = await request_pinned(
                client, "POST", pinned_bases, "/api/chat", headers=host_headers, extensions=extensions, json=payload
            )
            resp.raise_for_status()
            data = resp.json()
    except httpx.HTTPStatusError as exc:
        raise OllamaError(f"Ollama returned HTTP {exc.response.status_code}: {exc.response.text[:300]}") from exc
    except Exception as exc:
        raise OllamaError(f"Failed calling Ollama at {safe_url}: {err_detail(exc)}") from exc

    if not isinstance(data, dict):
        raise OllamaError("Ollama returned a non-object JSON payload.")
    if data.get("error"):
        raise OllamaError(f"Ollama error: {data['error']}")
    content = data["message"].get("content", "") if isinstance(data.get("message"), dict) else ""
    if not content:
        raise OllamaError("Ollama returned an empty response.")
    try:
        return response_model.model_validate(json.loads(extract_json_block(content, strip_think=True)))
    except Exception as exc:
        raise OllamaError(f"Ollama output did not match expected schema: {exc}") from exc


async def chat_stream(
    base_url: str,
    model: str,
    messages: list[dict[str, str]],
    temperature: float = 0.6,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> AsyncIterator[str]:
    """Stream tokens from Ollama /api/chat, checking mid-stream errors and clean completion."""
    safe_url, pinned_bases, host_headers, extensions, client_kwargs = await _prepare_request(
        base_url, httpx.Timeout(connect=10.0, read=240.0, write=30.0, pool=10.0), transport
    )
    payload = {"model": model, "messages": messages, "stream": True, "options": {"temperature": temperature}}
    saw_done = False

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            async with stream_pinned(
                client, "POST", pinned_bases, "/api/chat", headers=host_headers, extensions=extensions, json=payload
            ) as resp:
                if resp.status_code >= 300:
                    body = (await resp.aread()).decode("utf-8", errors="ignore")[:300]
                    raise OllamaError(f"Ollama returned HTTP {resp.status_code}: {body}")
                async for line in resp.aiter_lines():
                    if not line.strip() or not isinstance(chunk := json.loads(line), dict):
                        continue
                    if chunk.get("error"):
                        raise OllamaError(f"Ollama error: {chunk['error']}")
                    if isinstance(msg := chunk.get("message"), dict) and (token := msg.get("content", "")):
                        yield token
                    if chunk.get("done"):
                        saw_done = True
                        break
    except OllamaError:
        raise
    except Exception as exc:
        raise OllamaError(f"Streaming error from Ollama at {safe_url}: {err_detail(exc)}") from exc

    if not saw_done:
        raise OllamaError("Ollama stream terminated unexpectedly before completion.")
