from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator
from typing import TypeVar

import httpx
from pydantic import BaseModel

T = TypeVar("T", bound=BaseModel)


class OllamaError(Exception):
    """Raised when Ollama is unreachable or returns an invalid response."""


def _extract_json_block(raw: str) -> str:
    text = raw.strip()
    if text.startswith("```"):
        match = re.search(r"```(?:json)?\s*([\s\S]*?)```", text)
        if match:
            return match.group(1).strip()
    return text


async def list_models(base_url: str) -> list[dict]:
    url = f"{base_url.rstrip('/')}/api/tags"
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(10.0)) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            payload = resp.json()
    except Exception as exc:
        raise OllamaError(f"Could not reach Ollama at {base_url}: {exc}") from exc

    models = payload.get("models", [])
    return [
        {
            "name": m.get("name", ""),
            "size": m.get("size"),
            "modified_at": m.get("modified_at"),
            "parameter_size": (m.get("details") or {}).get("parameter_size"),
            "quantization_level": (m.get("details") or {}).get("quantization_level"),
        }
        for m in models
        if m.get("name")
    ]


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
    url = f"{base_url.rstrip('/')}/api/chat"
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
        raise OllamaError(f"Failed calling Ollama at {base_url}: {exc}") from exc

    content = (data.get("message") or {}).get("content", "")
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
    """Stream tokens from Ollama /api/chat."""
    url = f"{base_url.rstrip('/')}/api/chat"
    payload = {
        "model": model,
        "messages": messages,
        "stream": True,
        "options": {"temperature": temperature},
    }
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
                    token = (chunk.get("message") or {}).get("content", "")
                    if token:
                        yield token
                    if chunk.get("done"):
                        break
    except OllamaError:
        raise
    except Exception as exc:
        raise OllamaError(f"Streaming error from Ollama at {base_url}: {exc}") from exc
