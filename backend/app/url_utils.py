"""Zero-dependency HTTP(S) URL and port validation helpers shared by schemas and services."""

from __future__ import annotations

from urllib.parse import ParseResult, urlparse


def has_control_chars(value: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in value)


def parse_valid_port(parsed: ParseResult, label: str = "URL") -> int | None:
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError(f"{label} port must be between 1 and 65535.") from exc
    if port is not None and not (1 <= port <= 65535):
        raise ValueError(f"{label} port must be between 1 and 65535.")
    return port


def parse_http_url(raw: object, *, allow_credentials: bool = False) -> tuple[str, ParseResult, int | None]:
    """Validate a strict http(s) URL string; return (cleaned, parsed, port) or raise ValueError."""
    if not isinstance(raw, str):
        raise ValueError("URL must be a string.")
    cleaned = raw.strip()
    if not cleaned or has_control_chars(cleaned) or any(ch.isspace() for ch in cleaned):
        raise ValueError("URL must not contain whitespace or control characters.")
    try:
        parsed = urlparse(cleaned)
    except ValueError as exc:
        raise ValueError("URL must use http:// or https:// with a valid host and port.") from exc
    port = parse_valid_port(parsed, "URL")
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("URL must use http:// or https:// with a valid host.")
    if not allow_credentials and ("@" in parsed.netloc or parsed.username is not None or parsed.password is not None):
        raise ValueError("URL must not include embedded credentials.")
    return cleaned, parsed, port
