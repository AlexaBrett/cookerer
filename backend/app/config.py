from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.orm import Session


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    database_path: str = "./data/cookerer.db"
    llm_provider: str = "ollama"
    ollama_base_url: str = "http://localhost:11434"
    ollama_model: str = "qwen4:32b"
    gemini_api_key: str = ""
    gemini_model: str = "gemini-2.5-flash"
    whisper_base_url: str = ""
    whisper_model: str = "Systran/faster-whisper-small"
    ytdlp_cookies_path: str = "/data/cookies.txt"
    static_dir: str = ""
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


settings = Settings()


@dataclass(frozen=True)
class LLMConfig:
    provider: Literal["ollama", "gemini"]
    ollama_base_url: str
    ollama_model: str
    gemini_api_key: str = field(repr=False)
    gemini_model: str

    @property
    def active_model(self) -> str:
        return self.gemini_model if self.provider == "gemini" else self.ollama_model


def cookies_file_exists() -> bool:
    path_str = settings.ytdlp_cookies_path.strip()
    return bool(path_str) and Path(path_str).is_file()


def _load_overrides(db: Session, keys: list[str]) -> dict[str, str]:
    from app.models import AppSetting

    rows = db.query(AppSetting).filter(AppSetting.key.in_(keys)).all()
    return {r.key: (r.value or "").strip() for r in rows}


def get_effective_llm_config(db: Session) -> LLMConfig:
    """Return full effective LLM configuration (Ollama + Gemini) with DB overrides applied."""
    ov = _load_overrides(db, ["llm_provider", "ollama_base_url", "ollama_model", "gemini_api_key", "gemini_model"])
    raw_provider = (ov.get("llm_provider") or settings.llm_provider or "ollama").strip().lower()
    raw_gemini_model = (ov.get("gemini_model") or settings.gemini_model).strip().removeprefix("models/")
    return LLMConfig(
        provider="gemini" if raw_provider == "gemini" else "ollama",
        ollama_base_url=(ov.get("ollama_base_url") or settings.ollama_base_url).strip().rstrip("/"),
        ollama_model=(ov.get("ollama_model") or settings.ollama_model).strip(),
        gemini_api_key=ov["gemini_api_key"] if "gemini_api_key" in ov else settings.gemini_api_key.strip(),
        gemini_model=raw_gemini_model or "gemini-2.5-flash",
    )


def get_effective_ollama_config(db: Session) -> tuple[str, str]:
    """Return (ollama_base_url, ollama_model), letting non-blank DB overrides win over env defaults."""
    cfg = get_effective_llm_config(db)
    return cfg.ollama_base_url, cfg.ollama_model


def get_effective_whisper_config(db: Session) -> tuple[str, str]:
    """Return (whisper_base_url, whisper_model). Explicit empty DB override disables Whisper."""
    ov = _load_overrides(db, ["whisper_base_url", "whisper_model"])
    base_url = (
        ov["whisper_base_url"] if "whisper_base_url" in ov else settings.whisper_base_url.strip()
    ).rstrip("/")
    return base_url, ov.get("whisper_model") or settings.whisper_model.strip()
