from __future__ import annotations

from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.orm import Session


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    database_path: str = "./data/cookerer.db"
    ollama_base_url: str = "http://localhost:11434"
    ollama_model: str = "qwen4:32b"
    whisper_base_url: str = ""
    whisper_model: str = "Systran/faster-whisper-small"
    ytdlp_cookies_path: str = "/data/cookies.txt"
    static_dir: str = ""
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


settings = Settings()


def cookies_file_exists() -> bool:
    path_str = settings.ytdlp_cookies_path.strip()
    return bool(path_str) and Path(path_str).is_file()


def get_effective_ollama_config(db: Session) -> tuple[str, str]:
    """Return (ollama_base_url, ollama_model), letting non-blank DB overrides win over env defaults."""
    from app.models import AppSetting

    rows = db.query(AppSetting).filter(
        AppSetting.key.in_(["ollama_base_url", "ollama_model"])
    ).all()
    overrides = {r.key: r.value.strip() for r in rows if r.value and r.value.strip()}

    base_url = overrides.get("ollama_base_url", settings.ollama_base_url).strip().rstrip("/")
    model = overrides.get("ollama_model", settings.ollama_model).strip()
    return base_url, model


def get_effective_whisper_config(db: Session) -> tuple[str, str]:
    """Return (whisper_base_url, whisper_model). Explicit empty DB override disables Whisper."""
    from app.models import AppSetting

    rows = db.query(AppSetting).filter(
        AppSetting.key.in_(["whisper_base_url", "whisper_model"])
    ).all()
    raw_overrides = {r.key: (r.value or "").strip() for r in rows}

    if "whisper_base_url" in raw_overrides:
        base_url = raw_overrides["whisper_base_url"].rstrip("/")
    else:
        base_url = settings.whisper_base_url.strip().rstrip("/")

    model_override = raw_overrides.get("whisper_model", "")
    model = model_override or settings.whisper_model.strip()
    return base_url, model
