from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.orm import Session

LLMProvider = Literal["ollama", "gemini", "openai_compatible", "anthropic"]
_VALID_PROVIDERS: set[str] = {"ollama", "gemini", "openai_compatible", "anthropic"}


def normalize_provider(raw: str | None) -> LLMProvider:
    cleaned = (raw or "").strip().lower()
    if cleaned in _VALID_PROVIDERS:
        return cleaned  # type: ignore[return-value]
    return "ollama"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    database_path: str = "./data/cookerer.db"
    llm_provider: str = "ollama"
    ollama_base_url: str = "http://localhost:11434"
    ollama_model: str = "qwen4:32b"
    gemini_api_key: str = ""
    gemini_model: str = "gemini-2.5-flash"
    openai_base_url: str = "https://api.openai.com/v1"
    openai_api_key: str = ""
    openai_model: str = "gpt-4o-mini"
    anthropic_api_key: str = ""
    anthropic_model: str = "claude-sonnet-4-5"
    anthropic_thinking_budget: int = 0
    whisper_base_url: str = ""
    whisper_api_key: str = ""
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
    provider: LLMProvider
    ollama_base_url: str
    ollama_model: str
    gemini_api_key: str = field(repr=False, default="")
    gemini_model: str = "gemini-2.5-flash"
    openai_base_url: str = "https://api.openai.com/v1"
    openai_api_key: str = field(repr=False, default="")
    openai_model: str = "gpt-4o-mini"
    anthropic_api_key: str = field(repr=False, default="")
    anthropic_model: str = "claude-sonnet-4-5"
    anthropic_thinking_budget: int = 0

    @property
    def active_model(self) -> str:
        if self.provider == "gemini":
            return self.gemini_model
        if self.provider == "openai_compatible":
            return self.openai_model
        if self.provider == "anthropic":
            return self.anthropic_model
        return self.ollama_model

    @property
    def active_target(self) -> str:
        if self.provider == "gemini":
            return "Google Gemini API"
        if self.provider == "anthropic":
            return "Anthropic Claude API"
        if self.provider == "openai_compatible":
            return self.openai_base_url
        return self.ollama_base_url


def cookies_file_exists() -> bool:
    path_str = settings.ytdlp_cookies_path.strip()
    return bool(path_str) and Path(path_str).is_file()


def _load_overrides(db: Session, keys: list[str]) -> dict[str, str]:
    from app.models import AppSetting

    rows = db.query(AppSetting).filter(AppSetting.key.in_(keys)).all()
    return {r.key: (r.value or "").strip() for r in rows}


def _pick_setting(ov: dict[str, str], key: str, env_val: str, default: str) -> str:
    return (ov.get(key) or env_val).strip() or default


def normalize_anthropic_thinking_budget(raw: str | int | None, fallback: int = 0) -> int:
    """Normalize Claude extended thinking budget (0 = off, or clamped to 1024..32000)."""
    val: int | None = None
    if isinstance(raw, int) and not isinstance(raw, bool):
        val = raw
    elif isinstance(raw, str) and raw.strip():
        try:
            val = int(raw.strip())
        except ValueError:
            val = None
    if val is None:
        val = fallback
    if val <= 0:
        return 0
    return max(1024, min(32000, val))


def get_effective_llm_config(db: Session) -> LLMConfig:
    """Return full effective LLM configuration across all providers with DB overrides applied."""
    ov = _load_overrides(
        db,
        [
            "llm_provider",
            "ollama_base_url",
            "ollama_model",
            "gemini_api_key",
            "gemini_model",
            "openai_base_url",
            "openai_api_key",
            "openai_model",
            "anthropic_api_key",
            "anthropic_model",
            "anthropic_thinking_budget",
        ],
    )
    provider = normalize_provider(ov.get("llm_provider") or settings.llm_provider)
    raw_gemini_model = (ov.get("gemini_model") or settings.gemini_model).strip().removeprefix("models/")
    env_thinking_budget = normalize_anthropic_thinking_budget(settings.anthropic_thinking_budget, 0)
    thinking_budget = (
        normalize_anthropic_thinking_budget(ov["anthropic_thinking_budget"], env_thinking_budget)
        if "anthropic_thinking_budget" in ov
        else env_thinking_budget
    )
    return LLMConfig(
        provider=provider,
        ollama_base_url=_pick_setting(ov, "ollama_base_url", settings.ollama_base_url, "http://localhost:11434").rstrip("/"),
        ollama_model=_pick_setting(ov, "ollama_model", settings.ollama_model, "qwen4:32b"),
        gemini_api_key=ov["gemini_api_key"] if "gemini_api_key" in ov else settings.gemini_api_key.strip(),
        gemini_model=raw_gemini_model or "gemini-2.5-flash",
        openai_base_url=_pick_setting(ov, "openai_base_url", settings.openai_base_url, "https://api.openai.com/v1").rstrip("/"),
        openai_api_key=ov["openai_api_key"] if "openai_api_key" in ov else settings.openai_api_key.strip(),
        openai_model=_pick_setting(ov, "openai_model", settings.openai_model, "gpt-4o-mini"),
        anthropic_api_key=ov["anthropic_api_key"] if "anthropic_api_key" in ov else settings.anthropic_api_key.strip(),
        anthropic_model=_pick_setting(ov, "anthropic_model", settings.anthropic_model, "claude-sonnet-4-5"),
        anthropic_thinking_budget=thinking_budget,
    )


def read_effective_llm_config() -> LLMConfig:
    """Read effective LLM config in a short-lived DB session (for async route handlers)."""
    import app.db as db_module

    with db_module.db_session() as db:
        return get_effective_llm_config(db)


def get_effective_whisper_config(db: Session) -> tuple[str, str]:
    """Return (whisper_base_url, whisper_model). Explicit empty DB override disables Whisper."""
    ov = _load_overrides(db, ["whisper_base_url", "whisper_model"])
    base_url = (
        ov["whisper_base_url"] if "whisper_base_url" in ov else settings.whisper_base_url.strip()
    ).rstrip("/")
    return base_url, ov.get("whisper_model") or settings.whisper_model.strip()


def get_effective_whisper_api_key(db: Session) -> str:
    """Return effective optional Bearer API key for the transcription endpoint."""
    ov = _load_overrides(db, ["whisper_api_key"])
    return ov["whisper_api_key"] if "whisper_api_key" in ov else settings.whisper_api_key.strip()
