from __future__ import annotations

from typing import Annotated, Any

from pydantic import BeforeValidator

from app.url_utils import parse_http_url


def strip_if_str(v: Any) -> Any:
    return v.strip() if isinstance(v, str) else v


def strip_opt_str(v: Any) -> Any:
    if v is None:
        return None
    return (v.strip() or None) if isinstance(v, str) else v


def validate_http_url(v: Any) -> str | None:
    if v is None:
        return None
    if not isinstance(v, str):
        raise ValueError("URL must be a string.")
    if not v.strip():
        return None
    cleaned, _, _ = parse_http_url(v)
    return cleaned


def validate_http_url_or_empty(v: Any) -> str:
    return validate_http_url(v) or ""


def coerce_list(v: Any) -> Any:
    return [] if v is None else v


def scalar_str(v: Any) -> str:
    return "" if v is None or isinstance(v, (bool, list, dict)) else str(v).strip()


TrimmedStr = Annotated[str, BeforeValidator(scalar_str)]
StrippedText = Annotated[str, BeforeValidator(strip_if_str)]
OptStrippedText = Annotated[str | None, BeforeValidator(strip_if_str)]
OptTrimmedStr = Annotated[str | None, BeforeValidator(strip_opt_str)]
OptHttpUrl = Annotated[str | None, BeforeValidator(validate_http_url)]
