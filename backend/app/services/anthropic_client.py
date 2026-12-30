from __future__ import annotations

import contextlib
from collections.abc import AsyncIterator
from functools import partial
from typing import Any, TypeVar

import httpx
from pydantic import BaseModel, ValidationError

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

ANTHROPIC_API_BASE = "https://api.anthropic.com/v1"
ANTHROPIC_VERSION = "2023-06-01"


class AnthropicError(LLMError):
    """Raised when the Anthropic API fails, rejects auth, or returns an invalid payload."""


normalize_model_id = partial(
    validate_simple_model_id, label="Anthropic", example="'claude-sonnet-4-5' or 'claude-haiku-4-5'"
)
validate_api_key_format = partial(validate_printable_api_key, label="Anthropic API key")


def _require_key_and_model(api_key: str, model: str | None = None) -> tuple[str, str]:
    return require_api_key_and_model(
        api_key, model, label="Anthropic", env_var="ANTHROPIC_API_KEY", error_cls=AnthropicError,
        validate_key=validate_api_key_format, validate_model=normalize_model_id,
    )


def _headers(api_key: str, *, json_body: bool = True) -> dict[str, str]:
    return {
        "x-api-key": api_key,
        "anthropic-version": ANTHROPIC_VERSION,
        **({"content-type": "application/json"} if json_body else {}),
    }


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
    return await check_connection_from_lister(lambda: list_models(api_key, transport=transport), AnthropicError)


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
    return 4096 if lower.startswith("claude-3-") and not lower.startswith(("claude-3-5-", "claude-3-7-")) else 8192


def _extract_anthropic_content_delta(delta: Any) -> tuple[str, str, str]:
    if not isinstance(delta, dict):
        return "", "", ""
    delta_type = delta.get("type")
    if delta_type == "thinking_delta" and isinstance(t := delta.get("thinking"), str):
        return t, "", ""
    if delta_type == "input_json_delta" and isinstance(j := delta.get("partial_json"), str):
        return "", j, ""
    if delta_type == "text_delta" and isinstance(s := delta.get("text"), str):
        return "", "", s
    return "", "", ""


def _parse_anthropic_structured_event(evt: dict[str, Any]) -> tuple[str, str, str, bool]:
    """Return (thinking_delta, input_json_delta, text_delta, stopped) for streaming structured calls."""
    evt_type = evt.get("type")
    if evt_type == "error":
        err = evt.get("error")
        msg = err.get("message") if isinstance(err, dict) else str(err)
        raise AnthropicError(f"Anthropic API error: {msg}")
    if evt_type == "message_delta":
        delta = evt.get("delta") if isinstance(evt.get("delta"), dict) else {}
        if delta.get("stop_reason") in ("max_tokens", "refusal"):
            raise AnthropicError(f"Anthropic structured response stopped early ({delta['stop_reason']}).")
    if evt_type == "content_block_delta":
        thinking, json_frag, text_frag = _extract_anthropic_content_delta(evt.get("delta"))
        return thinking, json_frag, text_frag, False
    return "", "", "", evt_type == "message_stop"


async def _try_stream_structured_with_thinking(
    key: str,
    model_id: str,
    anthropic_msgs: list[dict[str, str]],
    system_text: str,
    response_model: type[T],
    thinking_budget: int,
    on_thought: ThoughtCallback,
    transport: httpx.AsyncBaseTransport | None,
) -> T | None:
    tool_def = {
        "name": "emit_result",
        "description": "Return the structured JSON result matching the required schema.",
        "input_schema": response_model.model_json_schema(),
    }
    mode = "budget"
    while mode in ("budget", "adaptive"):
        body = _build_stream_body(model_id, anthropic_msgs, system_text, 0.1, mode, thinking_budget)
        body["max_tokens"] = max(_structured_max_tokens(model_id), thinking_budget + _structured_max_tokens(model_id))
        body["tools"] = [tool_def]
        body["tool_choice"] = {"type": "auto"}
        json_parts: list[str] = []
        text_parts: list[str] = []
        emitted = saw_stop = False
        try:
            async with contextlib.aclosing(
                stream_sse_json(
                    f"{ANTHROPIC_API_BASE}/messages",
                    headers=_headers(key),
                    body=body,
                    timeout=httpx.Timeout(connect=10.0, read=180.0, write=30.0, pool=10.0),
                    label="Anthropic API",
                    error_cls=AnthropicError,
                    transport=transport,
                )
            ) as events:
                async for evt in events:
                    thinking, json_frag, text_frag, stopped = _parse_anthropic_structured_event(evt)
                    if thinking:
                        emitted = True
                        await on_thought(thinking)
                    if json_frag:
                        emitted = True
                        json_parts.append(json_frag)
                    if text_frag:
                        emitted = True
                        text_parts.append(text_frag)
                    if stopped:
                        saw_stop = True
        except AnthropicError as exc:
            next_mode = None if emitted else _next_thinking_fallback(mode, exc)
            if next_mode == "adaptive":
                mode = "adaptive"
                continue
            if next_mode == "off":
                return None
            raise

        check_stream_completed(saw_stop, emitted, label="Anthropic structured stream", error_cls=AnthropicError)
        if tool_json := "".join(json_parts).strip():
            return parse_structured_json(tool_json, response_model, error_cls=AnthropicError, label="Anthropic")
        if raw_text := "".join(text_parts).strip():
            try:
                return parse_structured_json(raw_text, response_model, error_cls=AnthropicError, label="Anthropic")
            except AnthropicError:
                return None
        return None
    return None


async def chat_structured(
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    response_model: type[T],
    temperature: float = 0.1,
    *,
    thinking_budget: int = 0,
    on_thought: ThoughtCallback | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> T:
    """Call Anthropic /v1/messages forcing a schema-constrained tool call (or streaming thinking when enabled)."""
    key, model_id = _require_key_and_model(api_key, model)
    system_text, anthropic_msgs = _to_anthropic_messages(messages)
    if on_thought is not None and thinking_budget >= 1024:
        streamed = await _try_stream_structured_with_thinking(
            key, model_id, anthropic_msgs, system_text, response_model, thinking_budget, on_thought, transport
        )
        if streamed is not None:
            return streamed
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
    if tool_input is not None:
        try:
            return response_model.model_validate(tool_input)
        except ValidationError as exc:
            raise AnthropicError(f"Anthropic output did not match expected schema: {exc}") from exc
    if not raw_text:
        raise AnthropicError("Anthropic returned an empty response.")
    return parse_structured_json(raw_text, response_model, error_cls=AnthropicError, label="Anthropic")


def _parse_anthropic_sse_event(evt: dict[str, Any]) -> tuple[str, str, bool]:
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
        delta_type = delta.get("type")
        if delta_type == "thinking_delta" and isinstance(thinking := delta.get("thinking"), str) and thinking:
            return thinking, "", False
        if delta_type == "text_delta" and isinstance(tok := delta.get("text"), str) and tok:
            return "", tok, False
    return "", "", evt_type == "message_stop"


def _build_stream_body(
    model_id: str,
    anthropic_msgs: list[dict[str, str]],
    system_text: str,
    temperature: float,
    thinking_mode: str,
    thinking_budget: int,
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "model": model_id,
        "max_tokens": max(4096, thinking_budget + 4096) if thinking_mode != "off" else 4096,
        "stream": True,
        "messages": anthropic_msgs,
    }
    if thinking_mode == "budget":
        body["thinking"] = {"type": "enabled", "budget_tokens": thinking_budget}
    elif thinking_mode == "adaptive":
        body["thinking"] = {"type": "adaptive"}
    else:
        body["temperature"] = temperature
    if system_text:
        body["system"] = system_text
    return body


def _next_thinking_fallback(current_mode: str, exc: AnthropicError) -> str | None:
    msg = str(exc).lower()
    if "http 400" not in msg or not any(k in msg for k in ("thinking", "adaptive", "budget_tokens", "max_tokens")):
        return None
    if current_mode == "budget" and "adaptive" in msg:
        return "adaptive"
    if current_mode in ("budget", "adaptive"):
        return "off"
    return None


async def _iter_anthropic_sse(
    api_key: str,
    body: dict[str, Any],
    *,
    transport: httpx.AsyncBaseTransport | None,
) -> AsyncIterator[str | ThoughtDelta]:
    saw_stop = yielded_any = False
    async with contextlib.aclosing(
        stream_sse_json(
            f"{ANTHROPIC_API_BASE}/messages",
            headers=_headers(api_key),
            body=body,
            timeout=httpx.Timeout(connect=10.0, read=180.0, write=30.0, pool=10.0),
            label="Anthropic API",
            error_cls=AnthropicError,
            transport=transport,
        )
    ) as events:
        async for evt in events:
            thinking, tok, stopped = _parse_anthropic_sse_event(evt)
            if thinking:
                yielded_any = True
                yield ThoughtDelta(thinking)
            if tok:
                yielded_any = True
                yield tok
            if stopped:
                saw_stop = True

    check_stream_completed(saw_stop, yielded_any, label="Anthropic stream", error_cls=AnthropicError)


async def chat_stream(
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    temperature: float = 0.6,
    *,
    thinking_budget: int = 0,
    transport: httpx.AsyncBaseTransport | None = None,
) -> AsyncIterator[str | ThoughtDelta]:
    """Stream text (and thinking summary) deltas from Anthropic /v1/messages SSE."""
    key, model_id = _require_key_and_model(api_key, model)
    system_text, anthropic_msgs = _to_anthropic_messages(messages)
    mode = "budget" if thinking_budget >= 1024 else "off"

    while True:
        body = _build_stream_body(model_id, anthropic_msgs, system_text, temperature, mode, thinking_budget)
        emitted = False
        try:
            async with contextlib.aclosing(_iter_anthropic_sse(key, body, transport=transport)) as items:
                async for item in items:
                    emitted = True
                    yield item
            return
        except AnthropicError as exc:
            next_mode = None if emitted else _next_thinking_fallback(mode, exc)
            if next_mode is None:
                raise
            mode = next_mode
