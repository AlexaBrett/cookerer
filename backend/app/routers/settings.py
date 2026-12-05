from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.config import get_effective_ollama_config, settings
from app.db import get_db
from app.models import AppSetting
from app.schemas import SettingsOut, SettingsUpdate
from app.services import ollama_client

router = APIRouter(tags=["settings"])


@router.get("/health")
async def health_check(db: Session = Depends(get_db)):
    base_url, model = get_effective_ollama_config(db)
    reachable, models, error = await ollama_client.check_connection(base_url)
    return {
        "status": "ok",
        "ollama": {
            "base_url": base_url,
            "model": model,
            "reachable": reachable,
            "models_count": len(models),
            "model_available": model in models if reachable else False,
            "error": error,
        },
    }


@router.get("/settings", response_model=SettingsOut)
def get_settings(db: Session = Depends(get_db)):
    base_url, model = get_effective_ollama_config(db)
    return SettingsOut(
        ollama_base_url=base_url,
        ollama_model=model,
        database_path=settings.database_path,
        env_defaults={
            "ollama_base_url": settings.ollama_base_url,
            "ollama_model": settings.ollama_model,
        },
    )


@router.put("/settings", response_model=SettingsOut)
def update_settings(payload: SettingsUpdate, db: Session = Depends(get_db)):
    updates: dict[str, str] = {}
    if payload.ollama_base_url is not None:
        cleaned = payload.ollama_base_url.strip().rstrip("/")
        if cleaned:
            updates["ollama_base_url"] = cleaned
    if payload.ollama_model is not None:
        cleaned_model = payload.ollama_model.strip()
        if cleaned_model:
            updates["ollama_model"] = cleaned_model

    for key, val in updates.items():
        row = db.get(AppSetting, key)
        if row:
            row.value = val
        else:
            db.add(AppSetting(key=key, value=val))
    db.commit()

    return get_settings(db)


@router.get("/settings/models")
async def list_ollama_models(base_url: str | None = None, db: Session = Depends(get_db)):
    effective_url, _ = get_effective_ollama_config(db)
    target_url = (base_url or effective_url).strip().rstrip("/")
    try:
        models = await ollama_client.list_models(target_url)
        return {"base_url": target_url, "models": models}
    except ollama_client.OllamaError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
