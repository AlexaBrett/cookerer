from __future__ import annotations

import ipaddress
import json
import re
from collections.abc import AsyncIterator
from typing import TypeVar
from urllib.parse import urlparse

import httpx
from pydantic import BaseModel

T = TypeVar("T", bound=BaseModel)


class OllamaError(Exception):
    """Raised when Ollama is unreachable or returns an invalid response."""


def validate_ollama_base_url(raw_url: str) -> str:
    """Validate that an Ollama base URL is a clean http(s) origin without credentials/query/path."""
    cleaned = (raw_url or "").strip().rstrip("/")
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Ollama base URL must be a valid http:// or https:// URL.")
    if parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.params:
        raise ValueError("Ollama base URL must not contain credentials, query strings, or fragments.")
    if parsed.path not in ("", "/"):
        raise ValueError("Ollama base URL should be an origin only (e.g. http://192.168.1.50:11434).")

    # Force port validation (raises ValueError on non-numeric or out-of-range ports)
    port = parsed.port
    if port is not None and not (1 <= port <= 65535):
        raise ValueError("Ollama base URL port must be between 1 and 65535.")

    # Block link-local metadata IP literals (e.g. 169.254.169.254) while allowing localhost & LAN IPs
    try:
        ip = ipaddress.ip_address(parsed.hostname)
        if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        if ip.is_link_local or ip.is_multicast:
            raise ValueError("Link-local and multicast IP addresses are not allowed for Ollama URL.")
    except ValueError as exc:
        if "not allowed" in str(exc):
            raise
        # Hostname (not an IP literal) — allowed

    return cleaned


def _extract_json_block(raw: str) -> str:
    text = re.sub(r"<think>[\s\S]*?</think>", "", raw, flags=re.IGNORECASE).strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, flags=re.IGNORECASE)
    if fence:
        return fence.group(1).strip()
    return text


async def list_models(base_url: str) -> list[dict]:
    try:
        safe_url = validate_ollama_base_url(base_url)
    except ValueError as exc:
        raise OllamaError(str(exc)) from exc

    url = f"{safe_url}/api/tags"
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(10.0)) as client:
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
) -> T:
    """Call Ollama /api/chat with JSON-schema constrained structured output."""
    try:
        safe_url = validate_ollama_base_url(base_url)
    except ValueError as exc:
        raise OllamaError(str(exc)) from exc

    url = f"{safe_url}/api/chat"
    payload = {
        "model": model,
        "messages": messages,
        "stream": False,
        "format": response_model.model_json_schema(),
        "options": {"temperature": temperature},
    }
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(connect=10.0, read=240.0, write=30.0, pool=10.0)
        ) as client:
            resp = await client.post(url, json=payload)
            resp.raise_for_status()
            data = resp.json()
    except httpx.HTTPStatusError as exc:
        detail = exc.response.text[:300]
        raise OllamaError(f"Ollama returned HTTP {exc.response.status_code}: {detail}") from exc
    except Exception as exc:
        raise OllamaError(f"Failed calling Ollama at {safe_url}: {exc}") from exc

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
) -> AsyncIterator[str]:
    """Stream tokens from Ollama /api/chat, checking mid-stream errors and clean completion."""
    try:
        safe_url = validate_ollama_base_url(base_url)
    except ValueError as exc:
        raise OllamaError(str(exc)) from exc

    url = f"{safe_url}/api/chat"
    payload = {
        "model": model,
        "messages": messages,
        "stream": True,
        "options": {"temperature": temperature},
    }
    saw_done = False

    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(connect=10.0, read=240.0, write=30.0, pool=10.0)
        ) as client:
            async with client.stream("POST", url, json=payload) as resp:
                if resp.status_code >= 400:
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
        raise OllamaError(f"Streaming error from Ollama at {safe_url}: {exc}") from exc

    if not saw_done:
        raise OllamaError("Ollama stream terminated unexpectedly before completion.")
