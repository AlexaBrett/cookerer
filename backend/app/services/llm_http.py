"""Shared HTTP, SSE, error-parsing, and endpoint-validation helpers for LLM & Whisper clients."""

from __future__ import annotations

import ipaddress
import json
import re
from collections.abc import AsyncIterator
from typing import Any, TypeVar
from urllib.parse import unquote, urlparse

import httpx

from app.services.safe_http import err_detail, make_client_kwargs

E = TypeVar("E", bound=Exception)

_SIMPLE_MODEL_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")


class LLMError(Exception):
    """Unified provider-agnostic LLM error (all provider errors subclass this)."""


def is_blocked_local_ip(ip_str: str) -> bool:
    """Return True for link-local, metadata, multicast, or unspecified IP addresses."""
    ip = ipaddress.ip_address(ip_str)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return ip.is_link_local or ip.is_multicast or ip.is_unspecified


def _check_not_blocked_ip(host: str, label: str) -> bool:
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return False
    if is_blocked_local_ip(host):
        raise ValueError(f"Link-local, multicast, and unspecified IPs are not allowed for {label}.")
    return True


def _canonicalize_endpoint_host(hostname: str, label: str) -> str:
    if _check_not_blocked_ip(hostname, label):
        return f"[{hostname}]" if ":" in hostname else hostname
    try:
        host_part = hostname.encode("idna").decode("ascii")
    except UnicodeError as exc:
        raise ValueError(f"Invalid {label} hostname '{hostname}'.") from exc
    if _check_not_blocked_ip(host_part, label) and ":" in host_part:
        return f"[{host_part}]"
    return host_part


def _clean_endpoint_path(raw_path: str, label: str, strip_suffixes: tuple[str, ...]) -> str:
    path = (raw_path or "").rstrip("/")
    for seg in path.split("/"):
        if not seg:
            continue
        decoded = unquote(seg)
        if decoded in (".", "..") or "/" in decoded or "\\" in decoded:
            raise ValueError(f"{label} path must not contain traversal or encoded slash segments.")
    for suffix in strip_suffixes:
        if path.lower().endswith(suffix):
            return path[: -len(suffix)].rstrip("/")
    return path


def _check_endpoint_url_chars(cleaned: str, label: str) -> None:
    if any(ch in cleaned for ch in ("?", "#", ";", "@", "\\")) or any(ch.isspace() or ord(ch) < 32 for ch in cleaned):
        raise ValueError(f"{label} must not contain credentials, whitespace, backslashes, query strings, or fragments.")


def validate_endpoint_base_url(
    raw_url: str,
    *,
    label: str,
    allow_path: bool = False,
    strip_suffixes: tuple[str, ...] = (),
    example: str = "",
) -> str:
    """Validate and canonicalize a local/LAN/cloud HTTP(S) base URL."""
    cleaned = (raw_url or "").strip()
    _check_endpoint_url_chars(cleaned, label)
    parsed = urlparse(cleaned)
    example_hint = f" (e.g. {example})" if example else ""
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError(f"{label} must be a valid http:// or https:// URL{example_hint}.")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError(f"{label} must not contain credentials.")
    if not allow_path and parsed.path not in ("", "/"):
        raise ValueError(f"{label} should be an origin only{example_hint}.")
    if parsed.port is not None and not (1 <= parsed.port <= 65535):
        raise ValueError(f"{label} port must be between 1 and 65535.")

    host_part = _canonicalize_endpoint_host(parsed.hostname, label)
    path = _clean_endpoint_path(parsed.path or "", label, strip_suffixes) if allow_path else ""
    port_suffix = f":{parsed.port}" if parsed.port is not None else ""
    return f"{parsed.scheme}://{host_part}{port_suffix}{path}"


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
