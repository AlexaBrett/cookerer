from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

import app.db as db_module
from app.config import (
    cookies_file_exists,
    get_effective_ollama_config,
    get_effective_whisper_config,
    settings,
)
from app.db import get_db
from app.models import AppSetting
from app.schemas import SettingsOut, SettingsUpdate
from app.services import ollama_client, whisper_client

router = APIRouter(tags=["settings"])


def _read_effective_config() -> tuple[str, str]:
    db = db_module.SessionLocal()
    try:
        return get_effective_ollama_config(db)
    finally:
        db.close()


def _read_effective_whisper_config() -> tuple[str, str]:
    db = db_module.SessionLocal()
    try:
        return get_effective_whisper_config(db)
    finally:
        db.close()


@router.get("/health/live")
def liveness_check():
    """Fast local liveness check for Docker/Unraid HEALTHCHECK (never blocks on Ollama)."""
    return {"status": "ok"}


@router.get("/health")
async def health_check():
    base_url, model = await asyncio.to_thread(_read_effective_config)
    reachable, models, error = await ollama_client.check_connection(base_url)
    model_available = False
    if reachable:
        model_available = model in models or (":" not in model and f"{model}:latest" in models)
    return {
        "status": "ok",
        "ollama": {
            "base_url": base_url,
            "model": model,
            "reachable": reachable,
            "models_count": len(models),
            "model_available": model_available,
            "error": error,
        },
    }


@router.get("/settings", response_model=SettingsOut)
def get_settings(db: Session = Depends(get_db)):
    base_url, model = get_effective_ollama_config(db)
    whisper_url, whisper_model = get_effective_whisper_config(db)
    return SettingsOut(
        ollama_base_url=base_url,
        ollama_model=model,
        whisper_base_url=whisper_url,
        whisper_model=whisper_model,
        cookies_file_present=cookies_file_exists(),
        ytdlp_cookies_path=settings.ytdlp_cookies_path,
        database_path=settings.database_path,
        env_defaults={
            "ollama_base_url": settings.ollama_base_url,
            "ollama_model": settings.ollama_model,
            "whisper_base_url": settings.whisper_base_url,
            "whisper_model": settings.whisper_model,
        },
    )


@router.put("/settings", response_model=SettingsOut)
def update_settings(payload: SettingsUpdate, db: Session = Depends(get_db)):
    updates: dict[str, str] = {}
    if payload.ollama_base_url is not None:
        try:
            updates["ollama_base_url"] = ollama_client.validate_ollama_base_url(
                payload.ollama_base_url
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    if payload.ollama_model is not None:
        cleaned_model = payload.ollama_model.strip()
        if not cleaned_model:
            raise HTTPException(status_code=422, detail="Ollama model name cannot be empty.")
        updates["ollama_model"] = cleaned_model

    if payload.whisper_base_url is not None:
        cleaned_whisper_url = payload.whisper_base_url.strip()
        if not cleaned_whisper_url:
            updates["whisper_base_url"] = ""
        else:
            try:
                updates["whisper_base_url"] = whisper_client.validate_whisper_base_url(
                    cleaned_whisper_url
                )
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc

    if payload.whisper_model is not None:
        cleaned_wmodel = payload.whisper_model.strip()
        if not cleaned_wmodel:
            raise HTTPException(status_code=422, detail="Whisper model name cannot be empty.")
        updates["whisper_model"] = cleaned_wmodel

    for key, val in updates.items():
        row = db.get(AppSetting, key)
        if row:
            row.value = val
        else:
            db.add(AppSetting(key=key, value=val))
    db.commit()

    return get_settings(db)


@router.get("/settings/models")
async def list_ollama_models(base_url: str | None = None):
    if base_url is not None:
        raw_target = base_url
    else:
        raw_target, _ = await asyncio.to_thread(_read_effective_config)
    try:
        target_url = ollama_client.validate_ollama_base_url(raw_target)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    try:
        models = await ollama_client.list_models(target_url)
        return {"base_url": target_url, "models": models}
    except ollama_client.OllamaError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/settings/whisper/test")
async def test_whisper_connection(base_url: str | None = None):
    if base_url is not None:
        raw_target = base_url.strip()
    else:
        raw_target, _ = await asyncio.to_thread(_read_effective_whisper_config)

    if not raw_target:
        raise HTTPException(status_code=422, detail="Whisper base URL is not configured.")

    try:
        target_url = whisper_client.validate_whisper_base_url(raw_target)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    reachable, models, error = await whisper_client.check_connection(target_url)
    if not reachable:
        raise HTTPException(status_code=502, detail=error or "Could not reach Whisper server.")
    return {"base_url": target_url, "reachable": True, "models": models}
