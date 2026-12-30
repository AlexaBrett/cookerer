from __future__ import annotations

import contextlib
from collections.abc import AsyncIterator
from typing import TypeVar

from pydantic import BaseModel

from app.config import LLMConfig
from app.services import anthropic_client, gemini_client, ollama_client, openai_compat_client
from app.services.llm_http import LLMError, ThoughtCallback, ThoughtDelta

T = TypeVar("T", bound=BaseModel)

__all__ = ["LLMError", "ThoughtCallback", "ThoughtDelta", "check_connection", "chat_structured", "chat_stream"]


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
    *,
    on_thought: ThoughtCallback | None = None,
) -> T:
    extra = {"on_thought": on_thought} if on_thought is not None else {}
    if config.provider == "gemini":
        return await gemini_client.chat_structured(
            api_key=config.gemini_api_key, model=config.gemini_model,
            messages=messages, response_model=response_model, temperature=temperature, **extra,
        )
    if config.provider == "anthropic":
        ant_extra = {**extra, **({"thinking_budget": config.anthropic_thinking_budget} if on_thought is not None and config.anthropic_thinking_budget > 0 else {})}
        return await anthropic_client.chat_structured(
            api_key=config.anthropic_api_key, model=config.anthropic_model,
            messages=messages, response_model=response_model, temperature=temperature, **ant_extra,
        )
    if config.provider == "openai_compatible":
        return await openai_compat_client.chat_structured(
            base_url=config.openai_base_url, api_key=config.openai_api_key, model=config.openai_model,
            messages=messages, response_model=response_model, temperature=temperature, **extra,
        )
    return await ollama_client.chat_structured(
        base_url=config.ollama_base_url, model=config.ollama_model,
        messages=messages, response_model=response_model, temperature=temperature, **extra,
    )


async def chat_stream(
    config: LLMConfig,
    messages: list[dict[str, str]],
    temperature: float = 0.6,
) -> AsyncIterator[str | ThoughtDelta]:
    if config.provider == "gemini":
        stream = gemini_client.chat_stream(
            api_key=config.gemini_api_key,
            model=config.gemini_model,
            messages=messages,
            temperature=temperature,
            include_thoughts=True,
        )
    elif config.provider == "anthropic":
        kwargs = {"thinking_budget": config.anthropic_thinking_budget} if config.anthropic_thinking_budget > 0 else {}
        stream = anthropic_client.chat_stream(
            api_key=config.anthropic_api_key,
            model=config.anthropic_model,
            messages=messages,
            temperature=temperature,
            **kwargs,
        )
    elif config.provider == "openai_compatible":
        stream = openai_compat_client.chat_stream(
            base_url=config.openai_base_url, api_key=config.openai_api_key,
            model=config.openai_model, messages=messages, temperature=temperature,
        )
    else:
        stream = ollama_client.chat_stream(
            base_url=config.ollama_base_url, model=config.ollama_model, messages=messages, temperature=temperature
        )
    async with contextlib.aclosing(stream) as tokens:
        async for token in tokens:
            yield token
