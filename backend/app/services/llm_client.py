from __future__ import annotations

from collections.abc import AsyncIterator
from typing import TypeVar

from pydantic import BaseModel

from app.config import LLMConfig
from app.services import gemini_client, ollama_client

T = TypeVar("T", bound=BaseModel)


class LLMError(Exception):
    """Unified provider-agnostic LLM error."""


async def check_connection(config: LLMConfig) -> tuple[bool, list[str], str | None]:
    if config.provider == "gemini":
        return await gemini_client.check_connection(config.gemini_api_key)
    return await ollama_client.check_connection(config.ollama_base_url)


async def chat_structured(
    config: LLMConfig,
    messages: list[dict[str, str]],
    response_model: type[T],
    temperature: float = 0.1,
) -> T:
    if config.provider == "gemini":
        try:
            return await gemini_client.chat_structured(
                api_key=config.gemini_api_key,
                model=config.gemini_model,
                messages=messages,
                response_model=response_model,
                temperature=temperature,
            )
        except gemini_client.GeminiError as exc:
            raise LLMError(str(exc)) from exc

    try:
        return await ollama_client.chat_structured(
            base_url=config.ollama_base_url,
            model=config.ollama_model,
            messages=messages,
            response_model=response_model,
            temperature=temperature,
        )
    except ollama_client.OllamaError as exc:
        raise LLMError(str(exc)) from exc


async def chat_stream(
    config: LLMConfig,
    messages: list[dict[str, str]],
    temperature: float = 0.6,
) -> AsyncIterator[str]:
    if config.provider == "gemini":
        try:
            async for token in gemini_client.chat_stream(
                api_key=config.gemini_api_key,
                model=config.gemini_model,
                messages=messages,
                temperature=temperature,
            ):
                yield token
        except gemini_client.GeminiError as exc:
            raise LLMError(str(exc)) from exc
        return

    try:
        async for token in ollama_client.chat_stream(
            base_url=config.ollama_base_url,
            model=config.ollama_model,
            messages=messages,
            temperature=temperature,
        ):
            yield token
    except ollama_client.OllamaError as exc:
        raise LLMError(str(exc)) from exc
