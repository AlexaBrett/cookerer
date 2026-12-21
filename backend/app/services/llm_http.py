"""Shared LLM error hierarchy, SSE framing, API key/model validators, and JSON HTTP helper."""

from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator
from typing import Any, TypeVar

import httpx

from app.services.safe_http import err_detail, make_client_kwargs

E = TypeVar("E", bound=Exception)

_SIMPLE_MODEL_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")


class LLMError(Exception):
    """Unified provider-agnostic LLM error (all provider errors subclass this)."""


def validate_printable_api_key(raw_key: str, label: str = "API key", *, allow_empty: bool = False) -> str:
    """Validate printable ASCII format without whitespace for an API key."""
    cleaned = (raw_key or "").strip()
    if not cleaned:
        if allow_empty:
            return ""
        raise ValueError(f"{label} cannot be empty.")
    if any(not (33 <= ord(ch) <= 126) for ch in cleaned):
        raise ValueError(f"{label} must contain only printable ASCII characters without whitespace.")
    return cleaned


def validate_simple_model_id(raw_model: str, label: str, *, strip_prefix: str = "", example: str = "") -> str:
    """Validate a safe model identifier (alphanumeric plus '.', '_', '-')."""
    cleaned = (raw_model or "").strip()
    if strip_prefix:
        cleaned = cleaned.removeprefix(strip_prefix)
    if not cleaned or ".." in cleaned or not _SIMPLE_MODEL_ID_RE.match(cleaned):
        hint = f" Use a model name like {example}." if example else ""
        raise ValueError(f"Invalid {label} model ID.{hint}")
    return cleaned


def extract_api_error_message(raw_text: str) -> str:
    """Extract a concise human-readable error message from JSON API error payloads."""
    try:
        payload = json.loads(raw_text)
        if isinstance(payload, list) and payload and isinstance(payload[0], dict):
            payload = payload[0]
        if isinstance(payload, dict):
            if err := payload.get("error"):
                if isinstance(err, dict) and err.get("message"):
                    return str(err["message"])[:300]
                if isinstance(err, str):
                    return err[:300]
            if isinstance(payload.get("message"), str) and payload["message"]:
                return str(payload["message"])[:300]
    except Exception:
        pass
    return raw_text[:300]


async def iter_sse_data(resp: httpx.Response) -> AsyncIterator[str]:
    """Yield assembled `data:` event payloads from an SSE HTTP response."""
    event_lines: list[str] = []

    def _flush() -> str | None:
        if not event_lines:
            return None
        data_str = "\n".join(event_lines).strip()
        event_lines.clear()
        return data_str or None

    async for line in resp.aiter_lines():
        if line == "":
            if (payload := _flush()) is not None:
                yield payload
        elif line.startswith("data:"):
            event_lines.append(line[5:].lstrip(" "))
    if (payload := _flush()) is not None:
        yield payload


async def request_json_object(
    method: str,
    url: str,
    *,
    headers: dict[str, str],
    timeout: httpx.Timeout,
    label: str,
    error_cls: type[E],
    body: dict[str, Any] | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    """Perform a non-redirecting JSON HTTP request and validate a JSON object response."""
    try:
        async with httpx.AsyncClient(**make_client_kwargs(timeout, transport)) as client:
            resp = await client.request(method, url, headers=headers, json=body)
            if resp.status_code >= 300:
                raise error_cls(f"{label} returned HTTP {resp.status_code}: {extract_api_error_message(resp.text)}")
            data = resp.json()
    except error_cls:
        raise
    except Exception as exc:
        verb = "Could not reach" if method == "GET" else "Failed calling"
        raise error_cls(f"{verb} {label} ({err_detail(exc)}).") from exc
    if not isinstance(data, dict):
        raise error_cls(f"{label} returned a non-object JSON payload.")
    return data
