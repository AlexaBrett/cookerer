from __future__ import annotations

from collections.abc import AsyncIterator
from typing import TypeVar

from pydantic import BaseModel

from app.config import LLMConfig
from app.services import anthropic_client, gemini_client, ollama_client, openai_compat_client

T = TypeVar("T", bound=BaseModel)


class LLMError(Exception):
    """Unified provider-agnostic LLM error."""


async def check_connection(config: LLMConfig) -> tuple[bool, list[str], str | None]:
    if config.provider == "gemini":
        return await gemini_client.check_connection(config.gemini_api_key)
    if config.provider == "anthropic":
        return await anthropic_client.check_connection(config.anthropic_api_key)
    if config.provider == "openai_compatible":
        return await openai_compat_client.check_connection(config.openai_base_url, config.openai_api_key)
    return await ollama_client.check_connection(config.ollama_base_url)


async def chat_structured(
    config: LLMConfig,
    messages: list[dict[str, str]],
    response_model: type[T],
    temperature: float = 0.1,
) -> T:
    try:
        if config.provider == "gemini":
            return await gemini_client.chat_structured(
                api_key=config.gemini_api_key,
                model=config.gemini_model,
                messages=messages,
                response_model=response_model,
                temperature=temperature,
            )
        if config.provider == "anthropic":
            return await anthropic_client.chat_structured(
                api_key=config.anthropic_api_key,
                model=config.anthropic_model,
                messages=messages,
                response_model=response_model,
                temperature=temperature,
            )
        if config.provider == "openai_compatible":
            return await openai_compat_client.chat_structured(
                base_url=config.openai_base_url,
                api_key=config.openai_api_key,
                model=config.openai_model,
                messages=messages,
                response_model=response_model,
                temperature=temperature,
            )
        return await ollama_client.chat_structured(
            base_url=config.ollama_base_url,
            model=config.ollama_model,
            messages=messages,
            response_model=response_model,
            temperature=temperature,
        )
    except (
        gemini_client.GeminiError,
        anthropic_client.AnthropicError,
        openai_compat_client.OpenAICompatError,
        ollama_client.OllamaError,
    ) as exc:
        raise LLMError(str(exc)) from exc


async def chat_stream(
    config: LLMConfig,
    messages: list[dict[str, str]],
    temperature: float = 0.6,
) -> AsyncIterator[str]:
    try:
        if config.provider == "gemini":
            stream = gemini_client.chat_stream(
                api_key=config.gemini_api_key,
                model=config.gemini_model,
                messages=messages,
                temperature=temperature,
            )
        elif config.provider == "anthropic":
            stream = anthropic_client.chat_stream(
                api_key=config.anthropic_api_key,
                model=config.anthropic_model,
                messages=messages,
                temperature=temperature,
            )
        elif config.provider == "openai_compatible":
            stream = openai_compat_client.chat_stream(
                base_url=config.openai_base_url,
                api_key=config.openai_api_key,
                model=config.openai_model,
                messages=messages,
                temperature=temperature,
            )
        else:
            stream = ollama_client.chat_stream(
                base_url=config.ollama_base_url,
                model=config.ollama_model,
                messages=messages,
                temperature=temperature,
            )
        async for token in stream:
            yield token
    except (
        gemini_client.GeminiError,
        anthropic_client.AnthropicError,
        openai_compat_client.OpenAICompatError,
        ollama_client.OllamaError,
    ) as exc:
        raise LLMError(str(exc)) from exc
