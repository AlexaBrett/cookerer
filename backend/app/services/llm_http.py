"""Shared LLM error hierarchy, SSE framing, API key/model validators, and JSON HTTP helpers."""

from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any, Literal, TypeVar, overload

import httpx
from pydantic import BaseModel, ValidationError

from app.services.safe_http import (
    err_detail,
    extract_json_block,
    make_client_kwargs,
    request_pinned,
    stream_pinned,
)

E = TypeVar("E", bound=Exception)
T = TypeVar("T", bound=BaseModel)

_SIMPLE_MODEL_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
_HTTP_IO_ERRORS = (httpx.HTTPError, httpx.InvalidURL, OSError)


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
    except json.JSONDecodeError:
        return raw_text[:300]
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
    return raw_text[:300]


def parse_structured_json(
    raw_text: str,
    response_model: type[T],
    *,
    error_cls: type[E],
    label: str,
    strip_think: bool = False,
) -> T:
    """Parse and validate a structured JSON response against a Pydantic model."""
    try:
        return response_model.model_validate(json.loads(extract_json_block(raw_text, strip_think=strip_think)))
    except (json.JSONDecodeError, ValidationError) as exc:
        raise error_cls(f"{label} output did not match expected schema: {exc}") from exc


async def check_connection_from_lister(
    lister: Callable[[], Awaitable[list[dict[str, Any]]]],
    error_cls: type[Exception],
) -> tuple[bool, list[str], str | None]:
    try:
        return True, [m["name"] for m in await lister()], None
    except error_cls as exc:
        return False, [], str(exc)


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


def require_api_key_and_model(
    api_key: str,
    model: str | None,
    *,
    label: str,
    env_var: str,
    error_cls: type[E],
    validate_key: Callable[[str], str],
    validate_model: Callable[[str], str],
) -> tuple[str, str]:
    if not (cleaned := (api_key or "").strip()):
        raise error_cls(f"{label} API key is not configured. Add it in Settings or {env_var}.")
    try:
        return validate_key(cleaned), (validate_model(model) if model is not None else "")
    except ValueError as exc:
        raise error_cls(str(exc)) from exc


def check_stream_completed(saw_done: bool, yielded_any: bool, *, label: str, error_cls: type[E]) -> None:
    if not saw_done and not yielded_any:
        raise error_cls(f"{label} terminated unexpectedly before producing a response.")
    if not saw_done:
        raise error_cls(f"{label} terminated unexpectedly before completion.")


async def request_json(
    method: str,
    url: str | list[str],
    *,
    headers: dict[str, str],
    timeout: httpx.Timeout,
    label: str,
    error_cls: type[E],
    path: str = "",
    extensions: dict[str, Any] | None = None,
    body: dict[str, Any] | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> Any:
    """Perform a non-redirecting JSON HTTP request (direct or pinned) and parse the JSON response."""
    try:
        async with httpx.AsyncClient(**make_client_kwargs(timeout, transport)) as client:
            resp = (
                await request_pinned(client, method, url, path, headers=headers, extensions=extensions, json=body)
                if isinstance(url, list)
                else await client.request(method, url, headers=headers, json=body)
            )
            if resp.status_code >= 300:
                raise error_cls(f"{label} returned HTTP {resp.status_code}: {extract_api_error_message(resp.text)}")
            try:
                return resp.json()
            except json.JSONDecodeError as exc:
                raise error_cls(f"{label} returned invalid JSON ({err_detail(exc)}).") from exc
    except _HTTP_IO_ERRORS as exc:
        verb = "Could not reach" if method == "GET" else "Failed calling"
        raise error_cls(f"{verb} {label} ({err_detail(exc)}).") from exc


async def request_json_object(
    method: str,
    url: str | list[str],
    *,
    headers: dict[str, str],
    timeout: httpx.Timeout,
    label: str,
    error_cls: type[E],
    path: str = "",
    extensions: dict[str, Any] | None = None,
    body: dict[str, Any] | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    """Perform a JSON HTTP request and assert the response payload is a JSON object."""
    data = await request_json(
        method, url, headers=headers, timeout=timeout, label=label, error_cls=error_cls,
        path=path, extensions=extensions, body=body, transport=transport,
    )
    if not isinstance(data, dict):
        raise error_cls(f"{label} returned a non-object JSON payload.")
    return data


@overload
def stream_sse_json(
    url: str | list[str],
    *,
    headers: dict[str, str],
    body: dict[str, Any],
    timeout: httpx.Timeout,
    label: str,
    error_cls: type[E],
    path: str = "",
    extensions: dict[str, Any] | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    stop_on_done: Literal[False] = False,
) -> AsyncIterator[dict[str, Any]]: ...


@overload
def stream_sse_json(
    url: str | list[str],
    *,
    headers: dict[str, str],
    body: dict[str, Any],
    timeout: httpx.Timeout,
    label: str,
    error_cls: type[E],
    path: str = "",
    extensions: dict[str, Any] | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    stop_on_done: Literal[True],
) -> AsyncIterator[dict[str, Any] | None]: ...


async def stream_sse_json(
    url: str | list[str],
    *,
    headers: dict[str, str],
    body: dict[str, Any],
    timeout: httpx.Timeout,
    label: str,
    error_cls: type[E],
    path: str = "",
    extensions: dict[str, Any] | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    stop_on_done: bool = False,
) -> AsyncIterator[dict[str, Any] | None]:
    """Stream SSE JSON dicts (yielding None on `[DONE]` when stop_on_done=True) from a direct or pinned URL."""
    try:
        async with httpx.AsyncClient(**make_client_kwargs(timeout, transport)) as client:
            cm = (
                stream_pinned(client, "POST", url, path, headers=headers, extensions=extensions, json=body)
                if isinstance(url, list)
                else client.stream("POST", url, headers=headers, json=body)
            )
            async with cm as resp:
                if resp.status_code >= 300:
                    raw_body = (await resp.aread()).decode("utf-8", errors="ignore")
                    raise error_cls(f"{label} returned HTTP {resp.status_code}: {extract_api_error_message(raw_body)}")
                async for data_str in iter_sse_data(resp):
                    if data_str == "[DONE]":
                        if stop_on_done:
                            yield None
                            break
                        continue
                    try:
                        chunk = json.loads(data_str)
                    except json.JSONDecodeError as exc:
                        raise error_cls(f"{label} sent malformed SSE JSON ({err_detail(exc)}).") from exc
                    if isinstance(chunk, dict):
                        yield chunk
    except _HTTP_IO_ERRORS as exc:
        raise error_cls(f"Streaming error from {label} ({err_detail(exc)}).") from exc
