from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any, TypeVar
from urllib.parse import urlparse

import httpx
from pydantic import BaseModel

from app.services.llm_http import (
    LLMError,
    extract_api_error_message,
    is_blocked_local_ip,
    iter_sse_data,
    validate_endpoint_base_url,
    validate_printable_api_key,
)
from app.services.safe_http import (
    err_detail,
    extract_json_block,
    make_client_kwargs,
    request_pinned,
    resolve_pinned_endpoint,
    stream_pinned,
)

T = TypeVar("T", bound=BaseModel)


class OpenAICompatError(LLMError):
    """Raised when an OpenAI-compatible LLM endpoint fails, rejects auth, or returns an invalid payload."""


def validate_api_key_format(raw_key: str) -> str:
    """Validate optional API key format (empty allowed for keyless local servers)."""
    return validate_printable_api_key(raw_key, "API key", allow_empty=True)


def validate_openai_base_url(raw_url: str) -> str:
    """Validate and canonicalize an OpenAI-compatible base URL (supports path prefixes like /v1 or /api/v1)."""
    return validate_endpoint_base_url(
        raw_url,
        label="Base URL",
        allow_path=True,
        strip_suffixes=("/chat/completions", "/models"),
        example="https://api.openai.com/v1",
    )


async def _ensure_host_safe(
    safe_url: str, *, transport: httpx.AsyncBaseTransport | None = None
) -> tuple[list[str], dict[str, str], dict[str, Any]]:
    try:
        return await resolve_pinned_endpoint(
            safe_url, is_blocked_ip=is_blocked_local_ip, service_label="Endpoint", transport=transport
        )
    except ValueError as exc:
        raise OpenAICompatError(str(exc)) from exc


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
    base_url: str, api_key: str, timeout: httpx.Timeout, transport: httpx.AsyncBaseTransport | None
) -> tuple[str, list[str], str, dict[str, str], dict[str, Any], dict[str, Any]]:
    try:
        safe_url = validate_openai_base_url(base_url)
        clean_key = validate_api_key_format(api_key)
    except ValueError as exc:
        raise OpenAICompatError(str(exc)) from exc
    pinned_bases, host_headers, extensions = await _ensure_host_safe(safe_url, transport=transport)
    return safe_url, pinned_bases, clean_key, host_headers, extensions, make_client_kwargs(timeout, transport, follow_redirects=False)


async def list_models(
    base_url: str, api_key: str = "", *, transport: httpx.AsyncBaseTransport | None = None
) -> list[dict[str, Any]]:
    safe_url, pinned_bases, clean_key, host_headers, extensions, client_kwargs = await _prepare(
        base_url, api_key, httpx.Timeout(12.0), transport
    )
    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            resp = await request_pinned(
                client,
                "GET",
                pinned_bases,
                "/models",
                headers={**host_headers, **_headers(safe_url, clean_key, json_body=False)},
                extensions=extensions,
            )
            if resp.status_code >= 300:
                raise OpenAICompatError(f"Endpoint returned HTTP {resp.status_code}: {extract_api_error_message(resp.text)}")
            payload = resp.json()
    except OpenAICompatError:
        raise
    except Exception as exc:
        raise OpenAICompatError(f"Could not reach {safe_url} ({err_detail(exc)}).") from exc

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
    try:
        return True, [m["name"] for m in await list_models(base_url, api_key, transport=transport)], None
    except OpenAICompatError as exc:
        return False, [], str(exc)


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


async def chat_structured(
    base_url: str,
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    response_model: type[T],
    temperature: float = 0.1,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> T:
    """Call /chat/completions expecting JSON matching response_model, falling back cleanly if response_format is unsupported."""
    model_id = (model or "").strip()
    if not model_id:
        raise OpenAICompatError("Model name is not configured.")
    safe_url, pinned_bases, clean_key, host_headers, extensions, client_kwargs = await _prepare(
        base_url, api_key, httpx.Timeout(connect=10.0, read=240.0, write=30.0, pool=10.0), transport
    )
    prompt_messages = _with_schema_instruction(messages, response_model.model_json_schema())
    hdrs = {**host_headers, **_headers(safe_url, clean_key)}
    payload: dict[str, Any] = {
        "model": model_id,
        "messages": prompt_messages,
        "stream": False,
        "temperature": temperature,
        "response_format": {"type": "json_object"},
    }

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            resp = await request_pinned(
                client, "POST", pinned_bases, "/chat/completions", headers=hdrs, extensions=extensions, json=payload
            )
            if resp.status_code in (400, 422):
                err_lower = resp.text.lower()
                if any(k in err_lower for k in ("response_format", "json_object", "json mode", "structured output")):
                    payload.pop("response_format", None)
                    resp = await request_pinned(
                        client, "POST", pinned_bases, "/chat/completions", headers=hdrs, extensions=extensions, json=payload
                    )
            if resp.status_code >= 300:
                raise OpenAICompatError(f"Endpoint returned HTTP {resp.status_code}: {extract_api_error_message(resp.text)}")
            data = resp.json()
    except OpenAICompatError:
        raise
    except Exception as exc:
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
    try:
        return response_model.model_validate(json.loads(extract_json_block(content, strip_think=True)))
    except Exception as exc:
        raise OpenAICompatError(f"Model output did not match expected schema: {exc}") from exc


def _parse_openai_sse_chunk(data_str: str) -> tuple[str, bool]:
    """Parse one SSE JSON payload; returns (token_text, is_finished)."""
    chunk = json.loads(data_str)
    if not isinstance(chunk, dict):
        return "", False
    if err := chunk.get("error"):
        raise OpenAICompatError(f"API error: {err.get('message') if isinstance(err, dict) else err}")
    choices = chunk.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return "", False
    choice = choices[0]
    delta = choice.get("delta") if isinstance(choice.get("delta"), dict) else {}
    token = _coerce_text_content(delta.get("content"))
    finish = choice.get("finish_reason")
    if finish and str(finish) in ("content_filter", "error"):
        raise OpenAICompatError(f"Model stopped streaming early ({finish}).")
    return token, bool(finish)


async def chat_stream(
    base_url: str,
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    temperature: float = 0.6,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> AsyncIterator[str]:
    """Stream text deltas from /chat/completions over SSE."""
    model_id = (model or "").strip()
    if not model_id:
        raise OpenAICompatError("Model name is not configured.")
    safe_url, pinned_bases, clean_key, host_headers, extensions, client_kwargs = await _prepare(
        base_url, api_key, httpx.Timeout(connect=10.0, read=240.0, write=30.0, pool=10.0), transport
    )
    payload = {"model": model_id, "messages": messages, "stream": True, "temperature": temperature}
    saw_done = yielded_any = False

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            async with stream_pinned(
                client,
                "POST",
                pinned_bases,
                "/chat/completions",
                headers={**host_headers, **_headers(safe_url, clean_key)},
                extensions=extensions,
                json=payload,
            ) as resp:
                if resp.status_code >= 300:
                    raw_body = (await resp.aread()).decode("utf-8", errors="ignore")
                    raise OpenAICompatError(f"Endpoint returned HTTP {resp.status_code}: {extract_api_error_message(raw_body)}")
                async for data_str in iter_sse_data(resp):
                    if data_str == "[DONE]":
                        saw_done = True
                        break
                    token, finished = _parse_openai_sse_chunk(data_str)
                    if token:
                        yielded_any = True
                        yield token
                    if finished:
                        saw_done = True
    except OpenAICompatError:
        raise
    except Exception as exc:
        raise OpenAICompatError(f"Streaming error from {safe_url} ({err_detail(exc)}).") from exc

    if not saw_done and not yielded_any:
        raise OpenAICompatError("Stream terminated unexpectedly before producing a response.")
    if not saw_done:
        raise OpenAICompatError("Stream terminated unexpectedly before completion.")
