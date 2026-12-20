from __future__ import annotations

import asyncio
import re
from collections.abc import Callable
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

import app.db as db_module
from app.config import (
    LLMConfig,
    cookies_file_exists,
    get_effective_llm_config,
    get_effective_whisper_config,
    normalize_provider,
    settings,
)
from app.db import get_db
from app.models import AppSetting
from app.schemas import (
    AnthropicTestRequest,
    GeminiTestRequest,
    OpenAITestRequest,
    SettingsOut,
    SettingsUpdate,
)
from app.services import (
    anthropic_client,
    gemini_client,
    llm_client,
    ollama_client,
    openai_compat_client,
    whisper_client,
)

router = APIRouter(tags=["settings"])

_PROVIDER_LABELS = {
    "ollama": "Ollama",
    "gemini": "Gemini",
    "openai_compatible": "OpenAI-Compatible",
    "anthropic": "Anthropic Claude",
}


def _read_effective_llm_config() -> LLMConfig:
    with db_module.db_session() as db:
        return get_effective_llm_config(db)


def _read_effective_whisper_config() -> tuple[str, str]:
    with db_module.db_session() as db:
        return get_effective_whisper_config(db)


def _validate_422(fn: Callable[[str], str], value: str) -> str:
    try:
        return fn(value)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _same_origin(url_a: str, url_b: str) -> bool:
    try:
        pa, pb = urlparse(url_a), urlparse(url_b)
        if pa.scheme not in ("http", "https") or pb.scheme not in ("http", "https"):
            return False
        if not pa.hostname or not pb.hostname:
            return False
        port_a = pa.port or (443 if pa.scheme == "https" else 80)
        port_b = pb.port or (443 if pb.scheme == "https" else 80)
    except ValueError:
        return False
    return pa.scheme == pb.scheme and pa.hostname.lower() == pb.hostname.lower() and port_a == port_b


@router.get("/health/live")
def liveness_check():
    """Fast local liveness check for Docker/Unraid HEALTHCHECK (never blocks on remote LLMs)."""
    return {"status": "ok"}


@router.get("/health")
async def health_check():
    cfg = await asyncio.to_thread(_read_effective_llm_config)
    reachable, models, error = await llm_client.check_connection(cfg)
    active_model = cfg.active_model
    model_available = reachable and (
        active_model in models
        or (cfg.provider == "ollama" and ":" not in active_model and f"{active_model}:latest" in models)
        or (
            cfg.provider == "anthropic"
            and any(re.fullmatch(rf"{re.escape(active_model)}-\d{{8}}", m) for m in models)
        )
        or (cfg.provider == "openai_compatible" and bool(active_model) and len(models) == 0)
    )
    ollama_payload = (
        {
            "base_url": cfg.ollama_base_url,
            "model": cfg.ollama_model,
            "reachable": reachable,
            "models_count": len(models),
            "model_available": model_available,
            "error": error,
        }
        if cfg.provider == "ollama"
        else {
            "base_url": cfg.ollama_base_url,
            "model": cfg.ollama_model,
            "reachable": False,
            "models_count": 0,
            "model_available": False,
            "error": f"Active provider is {_PROVIDER_LABELS.get(cfg.provider, cfg.provider)}.",
        }
    )
    return {
        "status": "ok",
        "llm": {
            "provider": cfg.provider,
            "target": cfg.active_target,
            "model": active_model,
            "reachable": reachable,
            "models_count": len(models),
            "model_available": model_available,
            "error": error,
        },
        "ollama": ollama_payload,
    }


@router.get("/settings", response_model=SettingsOut)
def get_settings(db: Session = Depends(get_db)):
    cfg = get_effective_llm_config(db)
    whisper_url, whisper_model = get_effective_whisper_config(db)
    return SettingsOut(
        llm_provider=cfg.provider,
        ollama_base_url=cfg.ollama_base_url,
        ollama_model=cfg.ollama_model,
        gemini_model=cfg.gemini_model,
        gemini_api_key_set=bool(cfg.gemini_api_key),
        openai_base_url=cfg.openai_base_url,
        openai_model=cfg.openai_model,
        openai_api_key_set=bool(cfg.openai_api_key),
        anthropic_model=cfg.anthropic_model,
        anthropic_api_key_set=bool(cfg.anthropic_api_key),
        whisper_base_url=whisper_url,
        whisper_model=whisper_model,
        cookies_file_present=cookies_file_exists(),
        ytdlp_cookies_path=settings.ytdlp_cookies_path,
        database_path=settings.database_path,
        env_defaults={
            "llm_provider": normalize_provider(settings.llm_provider),
            "ollama_base_url": settings.ollama_base_url,
            "ollama_model": settings.ollama_model,
            "gemini_model": settings.gemini_model,
            "openai_base_url": settings.openai_base_url,
            "openai_model": settings.openai_model,
            "anthropic_model": settings.anthropic_model,
            "whisper_base_url": settings.whisper_base_url,
            "whisper_model": settings.whisper_model,
        },
    )


@router.put("/settings", response_model=SettingsOut)
def update_settings(payload: SettingsUpdate, db: Session = Depends(get_db)):
    updates: dict[str, str] = {}
    if payload.llm_provider is not None:
        updates["llm_provider"] = payload.llm_provider
    if payload.ollama_base_url is not None:
        updates["ollama_base_url"] = _validate_422(ollama_client.validate_ollama_base_url, payload.ollama_base_url)
    if payload.ollama_model is not None:
        cleaned = payload.ollama_model.strip()
        if not cleaned:
            raise HTTPException(status_code=422, detail="Ollama model name cannot be empty.")
        updates["ollama_model"] = cleaned
    if payload.gemini_api_key is not None:
        cleaned = payload.gemini_api_key.strip()
        updates["gemini_api_key"] = _validate_422(gemini_client.validate_api_key_format, cleaned) if cleaned else ""
    if payload.gemini_model is not None:
        updates["gemini_model"] = _validate_422(gemini_client.normalize_model_id, payload.gemini_model)
    if payload.openai_base_url is not None:
        new_openai_url = _validate_422(openai_compat_client.validate_openai_base_url, payload.openai_base_url)
        updates["openai_base_url"] = new_openai_url
        if payload.openai_api_key is None:
            current_cfg = get_effective_llm_config(db)
            if not _same_origin(new_openai_url, current_cfg.openai_base_url):
                # Never forward an old saved/env API key to a different origin after changing base URL
                updates["openai_api_key"] = ""
    if payload.openai_api_key is not None:
        cleaned = payload.openai_api_key.strip()
        updates["openai_api_key"] = _validate_422(openai_compat_client.validate_api_key_format, cleaned) if cleaned else ""
    if payload.openai_model is not None:
        cleaned = payload.openai_model.strip()
        if not cleaned:
            raise HTTPException(status_code=422, detail="OpenAI-compatible model name cannot be empty.")
        updates["openai_model"] = cleaned
    if payload.anthropic_api_key is not None:
        cleaned = payload.anthropic_api_key.strip()
        updates["anthropic_api_key"] = _validate_422(anthropic_client.validate_api_key_format, cleaned) if cleaned else ""
    if payload.anthropic_model is not None:
        updates["anthropic_model"] = _validate_422(anthropic_client.normalize_model_id, payload.anthropic_model)
    if payload.whisper_base_url is not None:
        cleaned = payload.whisper_base_url.strip()
        updates["whisper_base_url"] = _validate_422(whisper_client.validate_whisper_base_url, cleaned) if cleaned else ""
    if payload.whisper_model is not None:
        cleaned = payload.whisper_model.strip()
        if not cleaned:
            raise HTTPException(status_code=422, detail="Whisper model name cannot be empty.")
        updates["whisper_model"] = cleaned

    for key, val in updates.items():
        if row := db.get(AppSetting, key):
            row.value = val
        else:
            db.add(AppSetting(key=key, value=val))
    db.commit()
    return get_settings(db)


@router.get("/settings/models")
async def list_ollama_models(base_url: str | None = None):
    raw_target = base_url if base_url is not None else (await asyncio.to_thread(_read_effective_llm_config)).ollama_base_url
    target_url = _validate_422(ollama_client.validate_ollama_base_url, raw_target)
    try:
        return {"base_url": target_url, "models": await ollama_client.list_models(target_url)}
    except ollama_client.OllamaError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/settings/gemini/test")
async def test_gemini_connection(payload: GeminiTestRequest | None = None):
    """Test Gemini API connectivity and return available models (POST keeps key out of URLs/logs)."""
    provided = payload.api_key.strip() if payload and payload.api_key else ""
    target_key = provided or (await asyncio.to_thread(_read_effective_llm_config)).gemini_api_key
    if not target_key:
        raise HTTPException(status_code=422, detail="Gemini API key is not configured.")
    target_key = _validate_422(gemini_client.validate_api_key_format, target_key)
    try:
        return {"reachable": True, "models": await gemini_client.list_models(target_key)}
    except gemini_client.GeminiError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/settings/openai/test")
async def test_openai_connection(payload: OpenAITestRequest | None = None):
    """Test an OpenAI-compatible endpoint (POST keeps key out of URLs/logs; never forwards saved key to a different origin)."""
    cfg = await asyncio.to_thread(_read_effective_llm_config)
    raw_url = payload.base_url.strip() if payload and payload.base_url else cfg.openai_base_url
    target_url = _validate_422(openai_compat_client.validate_openai_base_url, raw_url)
    provided_key = payload.api_key.strip() if payload and payload.api_key else ""
    if provided_key:
        target_key = _validate_422(openai_compat_client.validate_api_key_format, provided_key)
    elif cfg.openai_api_key and _same_origin(target_url, cfg.openai_base_url):
        target_key = _validate_422(openai_compat_client.validate_api_key_format, cfg.openai_api_key)
    else:
        target_key = ""
    try:
        return {"base_url": target_url, "reachable": True, "models": await openai_compat_client.list_models(target_url, target_key)}
    except openai_compat_client.OpenAICompatError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/settings/anthropic/test")
async def test_anthropic_connection(payload: AnthropicTestRequest | None = None):
    """Test Anthropic Claude API connectivity and return available models."""
    provided = payload.api_key.strip() if payload and payload.api_key else ""
    target_key = provided or (await asyncio.to_thread(_read_effective_llm_config)).anthropic_api_key
    if not target_key:
        raise HTTPException(status_code=422, detail="Anthropic API key is not configured.")
    target_key = _validate_422(anthropic_client.validate_api_key_format, target_key)
    try:
        return {"reachable": True, "models": await anthropic_client.list_models(target_key)}
    except anthropic_client.AnthropicError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/settings/whisper/test")
async def test_whisper_connection(base_url: str | None = None):
    raw_target = (
        base_url.strip()
        if base_url is not None
        else (await asyncio.to_thread(_read_effective_whisper_config))[0]
    )
    if not raw_target:
        raise HTTPException(status_code=422, detail="Whisper base URL is not configured.")
    target_url = _validate_422(whisper_client.validate_whisper_base_url, raw_target)
    reachable, models, error = await whisper_client.check_connection(target_url)
    if not reachable:
        raise HTTPException(status_code=502, detail=error or "Could not reach Whisper server.")
    return {"base_url": target_url, "reachable": True, "models": models}
