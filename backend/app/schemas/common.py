from __future__ import annotations

from typing import Annotated, Any
from urllib.parse import urlparse

from pydantic import BeforeValidator


def coerce_str(v: Any) -> str:
    return "" if v is None else str(v).strip()


def strip_if_str(v: Any) -> Any:
    return v.strip() if isinstance(v, str) else v


def coerce_opt_str(v: Any) -> str | None:
    return (str(v).strip() or None) if v is not None else None


def validate_http_url(v: Any) -> str | None:
    if v is None or not (cleaned := str(v).strip()):
        return None
    try:
        parsed = urlparse(cleaned)
        port = parsed.port
    except ValueError as exc:
        raise ValueError("URL must use http:// or https:// with a valid host and port.") from exc
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("URL must use http:// or https:// with a valid host.")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("URL must not include embedded credentials.")
    if port is not None and not (1 <= port <= 65535):
        raise ValueError("URL port must be between 1 and 65535.")
    return cleaned


def validate_http_url_or_empty(v: Any) -> str:
    return "" if (v is None or not str(v).strip()) else (validate_http_url(v) or "")


def coerce_list(v: Any) -> Any:
    return [] if v is None else v


def scalar_str(v: Any) -> str:
    return "" if v is None or isinstance(v, (bool, list, dict)) else str(v).strip()


TrimmedStr = Annotated[str, BeforeValidator(coerce_str)]
StrippedText = Annotated[str, BeforeValidator(strip_if_str)]
OptStrippedText = Annotated[str | None, BeforeValidator(lambda v: None if v is None else strip_if_str(v))]
OptTrimmedStr = Annotated[str | None, BeforeValidator(coerce_opt_str)]
OptHttpUrl = Annotated[str | None, BeforeValidator(validate_http_url)]
