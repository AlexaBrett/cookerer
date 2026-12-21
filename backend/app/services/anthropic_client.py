from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any, TypeVar

import httpx
from pydantic import BaseModel

from app.services.llm_http import (
    LLMError,
    extract_api_error_message,
    iter_sse_data,
    request_json_object,
    validate_printable_api_key,
    validate_simple_model_id,
)
from app.services.safe_http import err_detail, extract_json_block, make_client_kwargs

T = TypeVar("T", bound=BaseModel)

ANTHROPIC_API_BASE = "https://api.anthropic.com/v1"
ANTHROPIC_VERSION = "2023-06-01"


class AnthropicError(LLMError):
    """Raised when the Anthropic API fails, rejects auth, or returns an invalid payload."""


def normalize_model_id(raw_model: str) -> str:
    return validate_simple_model_id(raw_model, "Anthropic", example="'claude-sonnet-4-5' or 'claude-haiku-4-5'")


def validate_api_key_format(raw_key: str) -> str:
    return validate_printable_api_key(raw_key, "Anthropic API key")


def _require_key_and_model(api_key: str, model: str | None = None) -> tuple[str, str]:
    if not (cleaned := (api_key or "").strip()):
        raise AnthropicError("Anthropic API key is not configured. Add it in Settings or ANTHROPIC_API_KEY.")
    try:
        return validate_api_key_format(cleaned), (normalize_model_id(model) if model is not None else "")
    except ValueError as exc:
        raise AnthropicError(str(exc)) from exc


def _headers(api_key: str, *, json_body: bool = True) -> dict[str, str]:
    hdrs = {"x-api-key": api_key, "anthropic-version": ANTHROPIC_VERSION}
    if json_body:
        hdrs["content-type"] = "application/json"
    return hdrs


def _to_anthropic_messages(messages: list[dict[str, str]]) -> tuple[str, list[dict[str, str]]]:
    system_parts: list[str] = []
    out: list[dict[str, str]] = []
    for msg in messages:
        role = (msg.get("role") or "user").strip().lower()
        text = str(msg.get("content") or "")
        if role == "system":
            if text.strip():
                system_parts.append(text)
            continue
        if not text.strip():
            continue
        a_role = "assistant" if role in ("assistant", "model") else "user"
        if out and out[-1]["role"] == a_role:
            out[-1]["content"] = f"{out[-1]['content']}\n\n{text}"
        else:
            out.append({"role": a_role, "content": text})

    if not out:
        out = [{"role": "user", "content": "Hello"}]
    elif out[0]["role"] != "user":
        out.insert(0, {"role": "user", "content": "Continue."})
    return "\n\n".join(system_parts), out


async def list_models(api_key: str, *, transport: httpx.AsyncBaseTransport | None = None) -> list[dict[str, Any]]:
    key, _ = _require_key_and_model(api_key)
    payload = await request_json_object(
        "GET",
        f"{ANTHROPIC_API_BASE}/models?limit=100",
        headers=_headers(key, json_body=False),
        timeout=httpx.Timeout(12.0),
        label="Anthropic API",
        error_cls=AnthropicError,
        transport=transport,
    )
    if not isinstance(raw_models := payload.get("data"), list):
        raise AnthropicError("Unexpected 'data' payload from Anthropic /v1/models.")
    return [
        {"name": str(item["id"]), "display_name": str(item.get("display_name") or item["id"])}
        for item in raw_models
        if isinstance(item, dict) and item.get("id")
    ]


async def check_connection(
    api_key: str, *, transport: httpx.AsyncBaseTransport | None = None
) -> tuple[bool, list[str], str | None]:
    try:
        return True, [m["name"] for m in await list_models(api_key, transport=transport)], None
    except AnthropicError as exc:
        return False, [], str(exc)


def _extract_structured_content(data: dict[str, Any]) -> tuple[dict[str, Any] | None, str]:
    stop_reason = data.get("stop_reason")
    if stop_reason == "max_tokens":
        raise AnthropicError("Anthropic structured response was truncated by max_tokens.")
    if stop_reason == "refusal":
        raise AnthropicError("Anthropic refused to generate the structured response.")
    blocks = data.get("content")
    if not isinstance(blocks, list):
        raise AnthropicError("Anthropic returned no content blocks.")
    text_parts: list[str] = []
    for block in blocks:
        if not isinstance(block, dict):
            continue
        if block.get("type") == "tool_use" and block.get("name") == "emit_result" and isinstance(block.get("input"), dict):
            return block["input"], ""
        if block.get("type") == "text" and isinstance(block.get("text"), str):
            text_parts.append(block["text"])
    return None, "".join(text_parts).strip()


def _structured_max_tokens(model_id: str) -> int:
    # Legacy Claude 3 (non-3.5/3.7) models cap max_tokens at 4096; Claude 3.5+ and 4.x support >= 8192
    lower = model_id.lower()
    if lower.startswith("claude-3-") and not lower.startswith(("claude-3-5-", "claude-3-7-")):
        return 4096
    return 8192


async def chat_structured(
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    response_model: type[T],
    temperature: float = 0.1,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> T:
    """Call Anthropic /v1/messages forcing a schema-constrained tool call."""
    key, model_id = _require_key_and_model(api_key, model)
    system_text, anthropic_msgs = _to_anthropic_messages(messages)
    body: dict[str, Any] = {
        "model": model_id,
        "max_tokens": _structured_max_tokens(model_id),
        "temperature": temperature,
        "messages": anthropic_msgs,
        "tools": [{
            "name": "emit_result",
            "description": "Return the structured JSON result matching the required schema.",
            "input_schema": response_model.model_json_schema(),
        }],
        "tool_choice": {"type": "tool", "name": "emit_result"},
    }
    if system_text:
        body["system"] = system_text

    data = await request_json_object(
        "POST",
        f"{ANTHROPIC_API_BASE}/messages",
        headers=_headers(key),
        timeout=httpx.Timeout(connect=10.0, read=180.0, write=30.0, pool=10.0),
        label="Anthropic API",
        error_cls=AnthropicError,
        body=body,
        transport=transport,
    )
    tool_input, raw_text = _extract_structured_content(data)
    try:
        if tool_input is not None:
            return response_model.model_validate(tool_input)
        if not raw_text:
            raise AnthropicError("Anthropic returned an empty response.")
        return response_model.model_validate(json.loads(extract_json_block(raw_text)))
    except AnthropicError:
        raise
    except Exception as exc:
        raise AnthropicError(f"Anthropic output did not match expected schema: {exc}") from exc


def _parse_anthropic_sse_event(evt: dict[str, Any]) -> tuple[str, bool]:
    evt_type = evt.get("type")
    if evt_type == "error":
        err = evt.get("error")
        msg = err.get("message") if isinstance(err, dict) else str(err)
        raise AnthropicError(f"Anthropic API error: {msg}")
    if evt_type == "message_delta":
        delta = evt.get("delta") if isinstance(evt.get("delta"), dict) else {}
        if delta.get("stop_reason") == "refusal":
            raise AnthropicError("Anthropic refused to complete the response.")
    if evt_type == "content_block_delta":
        delta = evt.get("delta") if isinstance(evt.get("delta"), dict) else {}
        if delta.get("type") == "text_delta" and isinstance(tok := delta.get("text"), str) and tok:
            return tok, False
    return "", evt_type == "message_stop"


async def chat_stream(
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    temperature: float = 0.6,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> AsyncIterator[str]:
    """Stream text deltas from Anthropic /v1/messages SSE."""
    key, model_id = _require_key_and_model(api_key, model)
    system_text, anthropic_msgs = _to_anthropic_messages(messages)
    body: dict[str, Any] = {
        "model": model_id,
        "max_tokens": 4096,
        "temperature": temperature,
        "stream": True,
        "messages": anthropic_msgs,
    }
    if system_text:
        body["system"] = system_text

    timeout = httpx.Timeout(connect=10.0, read=180.0, write=30.0, pool=10.0)
    saw_stop = yielded_any = False

    try:
        async with httpx.AsyncClient(**make_client_kwargs(timeout, transport)) as client:
            async with client.stream("POST", f"{ANTHROPIC_API_BASE}/messages", headers=_headers(key), json=body) as resp:
                if resp.status_code >= 300:
                    raw_body = (await resp.aread()).decode("utf-8", errors="ignore")
                    raise AnthropicError(f"Anthropic API returned HTTP {resp.status_code}: {extract_api_error_message(raw_body)}")
                async for data_str in iter_sse_data(resp):
                    if data_str == "[DONE]" or not isinstance(evt := json.loads(data_str), dict):
                        continue
                    tok, stopped = _parse_anthropic_sse_event(evt)
                    if tok:
                        yielded_any = True
                        yield tok
                    if stopped:
                        saw_stop = True
    except AnthropicError:
        raise
    except Exception as exc:
        raise AnthropicError(f"Streaming error from Anthropic API ({err_detail(exc)}).") from exc

    if not saw_stop and not yielded_any:
        raise AnthropicError("Anthropic stream terminated unexpectedly before producing a response.")
    if not saw_stop:
        raise AnthropicError("Anthropic stream terminated unexpectedly before completion.")
