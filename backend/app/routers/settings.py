from __future__ import annotations

import asyncio
import re
from collections.abc import Callable
from typing import Any
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

import app.db as db_module
from app.config import (
    cookies_file_exists,
    get_effective_llm_config,
    get_effective_whisper_api_key,
    get_effective_whisper_config,
    normalize_provider,
    read_effective_llm_config,
    settings,
)
from app.db import get_db
from app.models import AppSetting
from app.schemas import (
    AnthropicModelInfo,
    ApiKeyTestRequest,
    CloudModelsTestOut,
    EndpointModelsTestOut,
    EndpointTestRequest,
    EnvDefaultsOut,
    GeminiModelInfo,
    HealthOut,
    LivenessOut,
    LLMHealthInfo,
    OllamaHealthInfo,
    OllamaModelsOut,
    SettingsOut,
    SettingsUpdate,
    WhisperTestOut,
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


def _read_effective_whisper_config() -> tuple[str, str, str]:
    with db_module.db_session() as db:
        url, model = get_effective_whisper_config(db)
        return url, model, get_effective_whisper_api_key(db)


def _resolve_origin_scoped_key(
    provided: str | None, saved_key: str, target_url: str, saved_url: str, validator: Callable[[str], str]
) -> str:
    cleaned = (provided or "").strip()
    if cleaned:
        return _validate_422(validator, cleaned)
    if saved_key and _same_origin(target_url, saved_url):
        return _validate_422(validator, saved_key)
    return ""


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


@router.get("/health/live", response_model=LivenessOut)
def liveness_check():
    """Fast local liveness check for Docker/Unraid HEALTHCHECK (never blocks on remote LLMs)."""
    return LivenessOut()


@router.get("/health", response_model=HealthOut)
async def health_check():
    cfg = await asyncio.to_thread(read_effective_llm_config)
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
        OllamaHealthInfo(
            base_url=cfg.ollama_base_url,
            model=cfg.ollama_model,
            reachable=reachable,
            models_count=len(models),
            model_available=model_available,
            error=error,
        )
        if cfg.provider == "ollama"
        else OllamaHealthInfo(
            base_url=cfg.ollama_base_url,
            model=cfg.ollama_model,
            reachable=False,
            models_count=0,
            model_available=False,
            error=f"Active provider is {_PROVIDER_LABELS.get(cfg.provider, cfg.provider)}.",
        )
    )
    return HealthOut(
        llm=LLMHealthInfo(
            provider=cfg.provider,
            target=cfg.active_target,
            model=active_model,
            reachable=reachable,
            models_count=len(models),
            model_available=model_available,
            error=error,
        ),
        ollama=ollama_payload,
    )


@router.get("/settings", response_model=SettingsOut)
def get_settings(db: Session = Depends(get_db)):
    cfg = get_effective_llm_config(db)
    whisper_url, whisper_model = get_effective_whisper_config(db)
    whisper_api_key = get_effective_whisper_api_key(db)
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
        whisper_api_key_set=bool(whisper_api_key),
        cookies_file_present=cookies_file_exists(),
        ytdlp_cookies_path=settings.ytdlp_cookies_path,
        database_path=settings.database_path,
        env_defaults=EnvDefaultsOut(
            llm_provider=normalize_provider(settings.llm_provider),
            ollama_base_url=settings.ollama_base_url,
            ollama_model=settings.ollama_model,
            gemini_model=settings.gemini_model,
            openai_base_url=settings.openai_base_url,
            openai_model=settings.openai_model,
            anthropic_model=settings.anthropic_model,
            whisper_base_url=settings.whisper_base_url,
            whisper_model=settings.whisper_model,
        ),
    )


def _require_nonempty(raw: str, label: str) -> str:
    cleaned = raw.strip()
    if not cleaned:
        raise HTTPException(status_code=422, detail=f"{label} cannot be empty.")
    return cleaned


def _validate_optional_value(raw: str, validator) -> str:
    cleaned = raw.strip()
    return _validate_422(validator, cleaned) if cleaned else ""


def _collect_openai_updates(payload: SettingsUpdate, db: Session) -> dict[str, str]:
    out: dict[str, str] = {}
    if payload.openai_base_url is not None:
        new_url = _validate_422(openai_compat_client.validate_openai_base_url, payload.openai_base_url)
        out["openai_base_url"] = new_url
        if payload.openai_api_key is None and not _same_origin(new_url, get_effective_llm_config(db).openai_base_url):
            # Never forward an old saved/env API key to a different origin after changing base URL
            out["openai_api_key"] = ""
    if payload.openai_api_key is not None:
        out["openai_api_key"] = _validate_optional_value(payload.openai_api_key, openai_compat_client.validate_api_key_format)
    if payload.openai_model is not None:
        out["openai_model"] = _require_nonempty(payload.openai_model, "OpenAI-compatible model name")
    return out


def _collect_whisper_updates(payload: SettingsUpdate, db: Session) -> dict[str, str]:
    out: dict[str, str] = {}
    disabling_whisper = False
    if payload.whisper_base_url is not None:
        new_url = _validate_optional_value(payload.whisper_base_url, whisper_client.validate_whisper_base_url)
        out["whisper_base_url"] = new_url
        disabling_whisper = not new_url
        if disabling_whisper:
            # Always clear any saved/env transcription key when disabling custom transcription
            out["whisper_api_key"] = ""
        elif payload.whisper_api_key is None:
            saved_url, _ = get_effective_whisper_config(db)
            if not _same_origin(new_url, saved_url):
                # Never forward an old saved/env API key to a different origin
                out["whisper_api_key"] = ""
    if payload.whisper_api_key is not None and not disabling_whisper:
        out["whisper_api_key"] = _validate_optional_value(payload.whisper_api_key, whisper_client.validate_api_key_format)
    if payload.whisper_model is not None:
        out["whisper_model"] = _require_nonempty(payload.whisper_model, "Whisper model name")
    return out


def _collect_settings_updates(payload: SettingsUpdate, db: Session) -> dict[str, str]:
    updates = {**_collect_openai_updates(payload, db), **_collect_whisper_updates(payload, db)}
    if payload.llm_provider is not None:
        updates["llm_provider"] = payload.llm_provider
    if payload.ollama_base_url is not None:
        updates["ollama_base_url"] = _validate_422(ollama_client.validate_ollama_base_url, payload.ollama_base_url)
    if payload.ollama_model is not None:
        updates["ollama_model"] = _require_nonempty(payload.ollama_model, "Ollama model name")
    if payload.gemini_api_key is not None:
        updates["gemini_api_key"] = _validate_optional_value(payload.gemini_api_key, gemini_client.validate_api_key_format)
    if payload.gemini_model is not None:
        updates["gemini_model"] = _validate_422(gemini_client.normalize_model_id, payload.gemini_model)
    if payload.anthropic_api_key is not None:
        updates["anthropic_api_key"] = _validate_optional_value(payload.anthropic_api_key, anthropic_client.validate_api_key_format)
    if payload.anthropic_model is not None:
        updates["anthropic_model"] = _validate_422(anthropic_client.normalize_model_id, payload.anthropic_model)
    return updates


@router.put("/settings", response_model=SettingsOut)
def update_settings(payload: SettingsUpdate, db: Session = Depends(get_db)):
    for key, val in _collect_settings_updates(payload, db).items():
        if row := db.get(AppSetting, key):
            row.value = val
        else:
            db.add(AppSetting(key=key, value=val))
    db.commit()
    return get_settings(db)


@router.get("/settings/models", response_model=OllamaModelsOut)
async def list_ollama_models(base_url: str | None = None):
    raw_target = base_url if base_url is not None else (await asyncio.to_thread(read_effective_llm_config)).ollama_base_url
    target_url = _validate_422(ollama_client.validate_ollama_base_url, raw_target)
    try:
        return OllamaModelsOut(base_url=target_url, models=await ollama_client.list_models(target_url))
    except ollama_client.OllamaError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


async def _test_cloud_key_provider(
    payload: ApiKeyTestRequest | None,
    *,
    label: str,
    config_attr: str,
    validator: Callable[[str], str],
    lister: Callable[[str], Any],
    error_cls: type[Exception],
    response_cls: type[CloudModelsTestOut[Any]],
) -> CloudModelsTestOut[Any]:
    provided = payload.api_key.strip() if payload and payload.api_key else ""
    target_key = provided or getattr(await asyncio.to_thread(read_effective_llm_config), config_attr)
    if not target_key:
        raise HTTPException(status_code=422, detail=f"{label} API key is not configured.")
    target_key = _validate_422(validator, target_key)
    try:
        return response_cls(models=await lister(target_key))
    except error_cls as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/settings/gemini/test", response_model=CloudModelsTestOut[GeminiModelInfo])
async def test_gemini_connection(payload: ApiKeyTestRequest | None = None):
    """Test Gemini API connectivity and return available models (POST keeps key out of URLs/logs)."""
    return await _test_cloud_key_provider(
        payload,
        label="Gemini",
        config_attr="gemini_api_key",
        validator=gemini_client.validate_api_key_format,
        lister=gemini_client.list_models,
        error_cls=gemini_client.GeminiError,
        response_cls=CloudModelsTestOut[GeminiModelInfo],
    )


@router.post("/settings/openai/test", response_model=EndpointModelsTestOut)
async def test_openai_connection(payload: EndpointTestRequest | None = None):
    """Test an OpenAI-compatible endpoint (POST keeps key out of URLs/logs; never forwards saved key to a different origin)."""
    cfg = await asyncio.to_thread(read_effective_llm_config)
    provided_url = payload.base_url.strip() if payload and payload.base_url else ""
    raw_url = provided_url or cfg.openai_base_url
    target_url = _validate_422(openai_compat_client.validate_openai_base_url, raw_url)
    target_key = _resolve_origin_scoped_key(
        payload.api_key if payload else None,
        cfg.openai_api_key,
        target_url,
        cfg.openai_base_url,
        openai_compat_client.validate_api_key_format,
    )
    try:
        return EndpointModelsTestOut(base_url=target_url, models=await openai_compat_client.list_models(target_url, target_key))
    except openai_compat_client.OpenAICompatError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/settings/anthropic/test", response_model=CloudModelsTestOut[AnthropicModelInfo])
async def test_anthropic_connection(payload: ApiKeyTestRequest | None = None):
    """Test Anthropic Claude API connectivity and return available models."""
    return await _test_cloud_key_provider(
        payload,
        label="Anthropic",
        config_attr="anthropic_api_key",
        validator=anthropic_client.validate_api_key_format,
        lister=anthropic_client.list_models,
        error_cls=anthropic_client.AnthropicError,
        response_cls=CloudModelsTestOut[AnthropicModelInfo],
    )


@router.post("/settings/whisper/test", response_model=WhisperTestOut)
async def test_whisper_connection(payload: EndpointTestRequest | None = None):
    """Test an OpenAI-compatible Whisper/transcription endpoint (POST keeps API key out of URLs/logs)."""
    saved_url, _, saved_key = await asyncio.to_thread(_read_effective_whisper_config)
    raw_base_url = payload.base_url if payload else None
    raw_target = raw_base_url.strip() if raw_base_url is not None and raw_base_url.strip() else saved_url
    if not raw_target:
        raise HTTPException(status_code=422, detail="Transcription base URL is not configured.")
    target_url = _validate_422(whisper_client.validate_whisper_base_url, raw_target)
    target_key = _resolve_origin_scoped_key(
        payload.api_key if payload else None,
        saved_key,
        target_url,
        saved_url,
        whisper_client.validate_api_key_format,
    )
    reachable, models, error = await whisper_client.check_connection(target_url, api_key=target_key)
    if not reachable:
        raise HTTPException(status_code=502, detail=error or "Could not reach transcription server.")
    return WhisperTestOut(base_url=target_url, models=models)
