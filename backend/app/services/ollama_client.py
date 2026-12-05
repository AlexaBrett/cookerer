from __future__ import annotations

import asyncio
import ipaddress
import json
import re
import socket
from collections.abc import AsyncIterator
from typing import Any, TypeVar
from urllib.parse import urlparse

import httpx
from pydantic import BaseModel

T = TypeVar("T", bound=BaseModel)


class OllamaError(Exception):
    """Raised when Ollama is unreachable or returns an invalid response."""


def _is_blocked_ollama_ip(ip_str: str) -> bool:
    ip = ipaddress.ip_address(ip_str)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return ip.is_link_local or ip.is_multicast or ip.is_unspecified


def validate_ollama_base_url(raw_url: str) -> str:
    """Validate and canonicalize an Ollama base URL as a clean http(s) origin."""
    cleaned = (raw_url or "").strip()
    if any(ch in cleaned for ch in ("?", "#", ";", "@", "\\")) or any(
        ch.isspace() or ord(ch) < 32 for ch in cleaned
    ):
        raise ValueError(
            "Ollama base URL must not contain credentials, whitespace, backslashes, query strings, or fragments."
        )

    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Ollama base URL must be a valid http:// or https:// URL.")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("Ollama base URL must not contain credentials.")
    if parsed.path not in ("", "/"):
        raise ValueError("Ollama base URL should be an origin only (e.g. http://192.168.1.50:11434).")

    port = parsed.port
    if port is not None and not (1 <= port <= 65535):
        raise ValueError("Ollama base URL port must be between 1 and 65535.")

    hostname = parsed.hostname
    is_ip_literal = False
    try:
        ipaddress.ip_address(hostname)
        is_ip_literal = True
    except ValueError:
        pass

    if is_ip_literal:
        if _is_blocked_ollama_ip(hostname):
            raise ValueError("Link-local, multicast, and unspecified IPs are not allowed for Ollama URL.")
        host_part = f"[{hostname}]" if ":" in hostname else hostname
    else:
        try:
            host_part = hostname.encode("idna").decode("ascii")
        except UnicodeError as exc:
            raise ValueError(f"Invalid Ollama hostname '{hostname}'.") from exc
        # Re-check after IDNA normalization (e.g. fullwidth digits / ideographic dots -> IP literal)
        try:
            ipaddress.ip_address(host_part)
        except ValueError:
            pass
        else:
            if _is_blocked_ollama_ip(host_part):
                raise ValueError(
                    "Link-local, multicast, and unspecified IPs are not allowed for Ollama URL."
                )
            host_part = f"[{host_part}]" if ":" in host_part else host_part

    port_part = f":{port}" if port is not None else ""
    return f"{parsed.scheme}://{host_part}{port_part}"


async def _ensure_ollama_host_safe(safe_url: str) -> None:
    """Resolve hostname/alternate IP forms to block link-local/metadata/multicast targets."""
    parsed = urlparse(safe_url)
    hostname = parsed.hostname or ""
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    try:
        infos = await asyncio.to_thread(socket.getaddrinfo, hostname, port, type=socket.SOCK_STREAM)
    except UnicodeError as exc:
        raise OllamaError(f"Invalid Ollama hostname '{hostname}'.") from exc
    except socket.gaierror:
        # Let httpx surface standard connection/DNS errors cleanly (or allow mocked transports)
        return

    for info in infos:
        ip_str = info[4][0]
        if _is_blocked_ollama_ip(ip_str):
            raise OllamaError(
                "Ollama host resolves to a blocked link-local, multicast, or unspecified address."
            )


def _extract_json_block(raw: str) -> str:
    text = re.sub(r"<think>[\s\S]*?</think>", "", raw, flags=re.IGNORECASE).strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, flags=re.IGNORECASE)
    if fence:
        return fence.group(1).strip()
    return text


async def list_models(
    base_url: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> list[dict]:
    try:
        safe_url = validate_ollama_base_url(base_url)
    except ValueError as exc:
        raise OllamaError(str(exc)) from exc

    if transport is None:
        await _ensure_ollama_host_safe(safe_url)

    url = f"{safe_url}/api/tags"
    client_kwargs: dict[str, Any] = {"timeout": httpx.Timeout(10.0)}
    if transport is not None:
        client_kwargs["transport"] = transport

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            payload = resp.json()
        if not isinstance(payload, dict):
            raise OllamaError("Unexpected response format from Ollama /api/tags.")
        raw_models = payload.get("models")
        if raw_models is None:
            raw_models = []
        if not isinstance(raw_models, list):
            raise OllamaError("Unexpected 'models' payload from Ollama /api/tags.")
    except OllamaError:
        raise
    except httpx.HTTPStatusError as exc:
        detail = exc.response.text[:200]
        raise OllamaError(f"Ollama returned HTTP {exc.response.status_code}: {detail}") from exc
    except Exception as exc:
        raise OllamaError(f"Could not reach Ollama at {safe_url}: {type(exc).__name__}") from exc

    out: list[dict] = []
    for m in raw_models:
        if not isinstance(m, dict) or not m.get("name"):
            continue
        details = m.get("details") if isinstance(m.get("details"), dict) else {}
        out.append(
            {
                "name": str(m["name"]),
                "size": m.get("size"),
                "modified_at": m.get("modified_at"),
                "parameter_size": details.get("parameter_size"),
                "quantization_level": details.get("quantization_level"),
            }
        )
    return out


async def check_connection(base_url: str) -> tuple[bool, list[str], str | None]:
    try:
        models = await list_models(base_url)
        return True, [m["name"] for m in models], None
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
    try:
        safe_url = validate_ollama_base_url(base_url)
    except ValueError as exc:
        raise OllamaError(str(exc)) from exc

    if transport is None:
        await _ensure_ollama_host_safe(safe_url)

    url = f"{safe_url}/api/chat"
    payload = {
        "model": model,
        "messages": messages,
        "stream": False,
        "format": response_model.model_json_schema(),
        "options": {"temperature": temperature},
    }
    client_kwargs: dict[str, Any] = {
        "timeout": httpx.Timeout(connect=10.0, read=240.0, write=30.0, pool=10.0)
    }
    if transport is not None:
        client_kwargs["transport"] = transport

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            resp = await client.post(url, json=payload)
            resp.raise_for_status()
            data = resp.json()
    except httpx.HTTPStatusError as exc:
        detail = exc.response.text[:300]
        raise OllamaError(f"Ollama returned HTTP {exc.response.status_code}: {detail}") from exc
    except Exception as exc:
        err_detail = f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__
        raise OllamaError(f"Failed calling Ollama at {safe_url}: {err_detail}") from exc

    if not isinstance(data, dict):
        raise OllamaError("Ollama returned a non-object JSON payload.")
    if data.get("error"):
        raise OllamaError(f"Ollama error: {data['error']}")

    msg = data.get("message")
    content = msg.get("content", "") if isinstance(msg, dict) else ""
    if not content:
        raise OllamaError("Ollama returned an empty response.")

    cleaned = _extract_json_block(content)
    try:
        parsed = json.loads(cleaned)
        return response_model.model_validate(parsed)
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
    try:
        safe_url = validate_ollama_base_url(base_url)
    except ValueError as exc:
        raise OllamaError(str(exc)) from exc

    if transport is None:
        await _ensure_ollama_host_safe(safe_url)

    url = f"{safe_url}/api/chat"
    payload = {
        "model": model,
        "messages": messages,
        "stream": True,
        "options": {"temperature": temperature},
    }
    saw_done = False

    client_kwargs: dict[str, Any] = {
        "timeout": httpx.Timeout(connect=10.0, read=240.0, write=30.0, pool=10.0)
    }
    if transport is not None:
        client_kwargs["transport"] = transport

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            async with client.stream("POST", url, json=payload) as resp:
                if resp.status_code >= 300:
                    body = (await resp.aread()).decode("utf-8", errors="ignore")[:300]
                    raise OllamaError(f"Ollama returned HTTP {resp.status_code}: {body}")
                async for line in resp.aiter_lines():
                    if not line.strip():
                        continue
                    chunk = json.loads(line)
                    if not isinstance(chunk, dict):
                        continue
                    if chunk.get("error"):
                        raise OllamaError(f"Ollama error: {chunk['error']}")
                    msg = chunk.get("message")
                    token = msg.get("content", "") if isinstance(msg, dict) else ""
                    if token:
                        yield token
                    if chunk.get("done"):
                        saw_done = True
                        break
    except OllamaError:
        raise
    except Exception as exc:
        err_detail = f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__
        raise OllamaError(f"Streaming error from Ollama at {safe_url}: {err_detail}") from exc

    if not saw_done:
        raise OllamaError("Ollama stream terminated unexpectedly before completion.")
