from __future__ import annotations

import asyncio
import ipaddress
import re
import socket
import sys
import zlib
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any
from urllib.parse import unquote, urljoin, urlparse, urlunparse

import httpx

from app.url_utils import parse_http_url, parse_valid_port

BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
)

UrlResolver = Callable[[str], Awaitable[tuple[str, list[str], str, str]]]
_BAD_ENDPOINT_URL_RE = re.compile(r"[?#;@\\\x00-\x1f\x7f\s]")


def err_detail(exc: Exception) -> str:
    return f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__


def make_client_kwargs(
    timeout: httpx.Timeout,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    kwargs: dict[str, Any] = {"timeout": timeout, "follow_redirects": False, "trust_env": False}
    if transport is not None:
        kwargs["transport"] = transport
    return kwargs


def _parse_ip(ip_str: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address:
    ip = ipaddress.ip_address(ip_str.strip("[]"))
    return ip.ipv4_mapped if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped else ip


def _is_ip_literal(host: str) -> bool:
    try:
        ipaddress.ip_address(host.strip("[]"))
        return True
    except ValueError:
        return False


def is_blocked_local_ip(ip_str: str) -> bool:
    """Return True for link-local, metadata, multicast, or unspecified IP addresses."""
    ip = _parse_ip(ip_str)
    return ip.is_link_local or ip.is_multicast or ip.is_unspecified


def is_public_routable_ip(ip_str: str) -> bool:
    ip = _parse_ip(ip_str)
    return ip.is_global and not (
        ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified
    )


def _format_host_port(host: str, port_suffix: str) -> str:
    return f"{f'[{host}]' if ':' in host else host}{port_suffix}"


def _canonicalize_endpoint_host(hostname: str, label: str) -> str:
    if _is_ip_literal(hostname):
        if is_blocked_local_ip(hostname):
            raise ValueError(f"Link-local, multicast, and unspecified IPs are not allowed for {label}.")
        return _format_host_port(hostname, "")
    try:
        host_part = hostname.encode("idna").decode("ascii")
    except UnicodeError as exc:
        raise ValueError(f"Invalid {label} hostname '{hostname}'.") from exc
    if _is_ip_literal(host_part):
        if is_blocked_local_ip(host_part):
            raise ValueError(f"Link-local, multicast, and unspecified IPs are not allowed for {label}.")
        return _format_host_port(host_part, "")
    return host_part


def _clean_endpoint_path(raw_path: str, label: str, strip_suffixes: tuple[str, ...]) -> str:
    path = (raw_path or "").rstrip("/")
    for seg in path.split("/"):
        if seg and ((d := unquote(seg)) in (".", "..") or "/" in d or "\\" in d):
            raise ValueError(f"{label} path must not contain traversal or encoded slash segments.")
    for suffix in strip_suffixes:
        if path.lower().endswith(suffix):
            return path[: -len(suffix)].rstrip("/")
    return path


def validate_endpoint_base_url(
    raw_url: str,
    *,
    label: str,
    allow_path: bool = False,
    strip_suffixes: tuple[str, ...] = (),
    example: str = "",
) -> str:
    """Validate and canonicalize a local/LAN/cloud HTTP(S) base URL."""
    cleaned = (raw_url or "").strip()
    if _BAD_ENDPOINT_URL_RE.search(cleaned):
        raise ValueError(f"{label} must not contain credentials, whitespace, backslashes, query strings, or fragments.")
    parsed = urlparse(cleaned)
    example_hint = f" (e.g. {example})" if example else ""
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError(f"{label} must be a valid http:// or https:// URL{example_hint}.")
    if not allow_path and parsed.path not in ("", "/"):
        raise ValueError(f"{label} should be an origin only{example_hint}.")
    port = parse_valid_port(parsed, label)

    host_part = _canonicalize_endpoint_host(parsed.hostname, label)
    path = _clean_endpoint_path(parsed.path or "", label, strip_suffixes) if allow_path else ""
    port_suffix = f":{port}" if port is not None else ""
    return f"{parsed.scheme}://{host_part}{port_suffix}{path}"


def _collect_ips(infos: list[Any], *, is_allowed: Callable[[str], bool], blocked_error: str) -> list[str]:
    ipv4s: list[str] = []
    ipv6s: list[str] = []
    seen: set[str] = set()
    for info in infos:
        ip_str = info[4][0]
        if not is_allowed(ip_str):
            raise ValueError(blocked_error)
        if ip_str not in seen:
            seen.add(ip_str)
            (ipv6s if ":" in ip_str else ipv4s).append(ip_str)
    # Prefer IPv4 first for IPv4-only Docker/Unraid networks, falling back across all validated IPs
    return ipv4s + ipv6s


async def _resolve_allowed_ips(
    hostname: str,
    port: int,
    *,
    is_allowed: Callable[[str], bool],
    blocked_error: str,
    invalid_host_error: str,
    unresolved_error: str,
) -> tuple[str, list[str]]:
    try:
        ascii_host = hostname.encode("idna").decode("ascii")
    except UnicodeError as exc:
        raise ValueError(invalid_host_error) from exc
    try:
        infos = await asyncio.to_thread(socket.getaddrinfo, ascii_host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError(unresolved_error) from exc
    if not infos:
        raise ValueError(unresolved_error)
    return ascii_host, _collect_ips(infos, is_allowed=is_allowed, blocked_error=blocked_error)


async def resolve_pinned_endpoint(
    safe_url: str,
    *,
    service_label: str,
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[list[str], dict[str, str], dict[str, Any]]:
    """Resolve and pin an endpoint URL to all validated IPs (prevents DNS rebinding TOCTOU)."""
    if transport is not None:
        return [safe_url], {}, {}
    parsed = urlparse(safe_url)
    hostname = parsed.hostname or ""
    explicit_port = parsed.port
    default_port = 443 if parsed.scheme == "https" else 80
    ascii_host, ips = await _resolve_allowed_ips(
        hostname,
        explicit_port if explicit_port is not None else default_port,
        is_allowed=lambda ip: not is_blocked_local_ip(ip),
        blocked_error=f"{service_label} host resolves to a blocked link-local, multicast, or unspecified address.",
        invalid_host_error=f"Invalid {service_label} hostname '{hostname}'.",
        unresolved_error=f"Could not resolve {service_label} hostname '{hostname}'.",
    )
    port_suffix = f":{explicit_port}" if explicit_port is not None else ""
    pinned_bases = [
        urlunparse((parsed.scheme, _format_host_port(ip, port_suffix), parsed.path, "", "", "")).rstrip("/")
        for ip in ips
    ]
    host_port = f":{explicit_port}" if (explicit_port is not None and explicit_port != default_port) else ""
    extensions = {} if _is_ip_literal(ascii_host) else {"sni_hostname": ascii_host}
    return pinned_bases, {"Host": _format_host_port(ascii_host, host_port)}, extensions


async def resolve_and_pin_public_url(url: str) -> tuple[str, list[str], str, str]:
    """Validate URL + resolved IPs and return (original_url, pinned_ip_urls, host_header, ascii_sni)."""
    cleaned, parsed, explicit_port = parse_http_url(url)
    hostname = parsed.hostname or ""
    default_port = 443 if parsed.scheme == "https" else 80
    port = explicit_port if explicit_port is not None else default_port
    ascii_sni, ips = await _resolve_allowed_ips(
        hostname,
        port,
        is_allowed=is_public_routable_ip,
        blocked_error="URLs pointing to private, loopback, multicast, or internal network addresses are blocked.",
        invalid_host_error=f"Invalid hostname '{hostname}'.",
        unresolved_error=f"Could not resolve hostname '{hostname}'.",
    )
    port_suffix = f":{explicit_port}" if explicit_port is not None else ""
    host_port = f":{explicit_port}" if (explicit_port is not None and explicit_port != default_port) else ""
    pinned_urls = [
        urlunparse((parsed.scheme, _format_host_port(ip, port_suffix), parsed.path or "/", parsed.params, parsed.query, ""))
        for ip in ips
    ]
    return cleaned, pinned_urls, _format_host_port(ascii_sni, host_port), ascii_sni


async def request_pinned(
    client: httpx.AsyncClient,
    method: str,
    pinned_bases: list[str],
    path: str,
    *,
    headers: dict[str, str] | None = None,
    extensions: dict[str, Any] | None = None,
    **kwargs: Any,
) -> httpx.Response:
    """Send an HTTP request across pinned IPs, failing over only on connect errors/timeouts."""
    last_err: Exception | None = None
    for base in pinned_bases:
        try:
            return await client.request(method, f"{base}{path}", headers=headers, extensions=extensions, **kwargs)
        except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
            last_err = exc
    if last_err is not None:
        raise last_err
    raise ValueError("Could not connect to any resolved address.")


@asynccontextmanager
async def stream_pinned(
    client: httpx.AsyncClient,
    method: str,
    pinned_bases: list[str],
    path: str,
    *,
    headers: dict[str, str] | None = None,
    extensions: dict[str, Any] | None = None,
    **kwargs: Any,
) -> AsyncIterator[httpx.Response]:
    """Open a streaming HTTP response across pinned IPs, failing over only on connect errors/timeouts."""
    last_err: Exception | None = None
    for base in pinned_bases:
        cm = client.stream(method, f"{base}{path}", headers=headers, extensions=extensions, **kwargs)
        try:
            resp = await cm.__aenter__()
        except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
            last_err = exc
            continue
        try:
            yield resp
        except BaseException:
            if not await cm.__aexit__(*sys.exc_info()):
                raise
        else:
            await cm.__aexit__(None, None, None)
        return
    if last_err is not None:
        raise last_err
    raise ValueError("Could not connect to any resolved address.")


def extract_json_block(raw: str, *, strip_think: bool = False) -> str:
    text = re.sub(r"<think>[\s\S]*?</think>", "", raw, flags=re.IGNORECASE).strip() if strip_think else raw.strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, flags=re.IGNORECASE)
    return fence.group(1).strip() if fence else text


def _check_pre_dns_hop(current_url: str, allowed_ports: tuple[int, ...] | None) -> None:
    """Reject credentials, non-public IP literals, and disallowed ports before issuing any DNS lookup."""
    _, parsed, hop_port = parse_http_url(current_url)
    host = parsed.hostname or ""
    if host and _is_ip_literal(host) and not is_public_routable_ip(host):
        raise ValueError("URLs pointing to private, loopback, multicast, or internal network addresses are blocked.")
    if allowed_ports is not None and hop_port is not None and hop_port not in allowed_ports:
        raise ValueError("URLs must use standard HTTP/HTTPS ports (80 or 443).")


class UnsupportedContentTypeError(ValueError):
    """Raised when an HTTP response's Content-Type (or sniffed magic bytes) is not allowed."""

    def __init__(self, content_type: str, expected_label: str = "a supported resource") -> None:
        self.content_type = content_type.lower()
        super().__init__(f"Unsupported content type '{self.content_type}'. Expected {expected_label}.")


def detect_image_extension(raw_bytes: bytes) -> str | None:
    """Validate image binary format from magic bytes (never trust URL extension or SVG)."""
    if len(raw_bytes) < 12:
        return None
    if raw_bytes.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WEBP":
        return "webp"
    if raw_bytes[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    return None


def _allows_image_type(allowed_content_types: tuple[str, ...] | None) -> bool:
    return allowed_content_types is None or any(ct.startswith("image/") for ct in allowed_content_types)


def _make_decompressor(encoding: str) -> Any | None:
    if encoding in ("", "identity"):
        return None
    if encoding in ("gzip", "x-gzip"):
        return zlib.decompressobj(16 + zlib.MAX_WBITS)
    if encoding == "deflate":
        return zlib.decompressobj(zlib.MAX_WBITS)
    raise ValueError(f"Unsupported content encoding '{encoding}'.")


def _decode_bounded_chunk(
    decompressor: Any | None, raw_chunk: bytes, remaining: int, make_oversize: Callable[[], Exception]
) -> bytes:
    if decompressor is None:
        if len(raw_chunk) > remaining:
            raise make_oversize()
        return raw_chunk
    chunk = decompressor.decompress(raw_chunk, remaining + 1)
    if len(chunk) > remaining or decompressor.unconsumed_tail:
        raise make_oversize()
    return chunk


async def _iter_bounded_chunks(
    resp: httpx.Response,
    max_bytes: int,
    make_oversize: Callable[[], Exception],
) -> AsyncIterator[bytes]:
    """Stream decoded HTTP response chunks while bounding both wire and decompressed bytes."""
    if resp.is_stream_consumed:
        if len(body := resp.content) > max_bytes:
            raise make_oversize()
        if body:
            yield body
        return
    decompressor = _make_decompressor((resp.headers.get("content-encoding") or "").lower().strip())
    max_raw_bytes = max_bytes + 65536
    raw_bytes = 0
    total_bytes = 0
    try:
        async for raw_chunk in resp.aiter_raw(chunk_size=65536):
            if not raw_chunk:
                continue
            raw_bytes += len(raw_chunk)
            if raw_bytes > max_raw_bytes:
                raise make_oversize()
            if chunk := _decode_bounded_chunk(decompressor, raw_chunk, max_bytes - total_bytes, make_oversize):
                total_bytes += len(chunk)
                yield chunk
        if decompressor is not None:
            remaining = max_bytes - total_bytes
            if len(tail := decompressor.flush()) > remaining:
                raise make_oversize()
            if tail:
                yield tail
    except zlib.error as exc:
        raise ValueError("Invalid compressed HTTP response.") from exc


async def _read_capped_response(
    resp: httpx.Response,
    max_bytes: int,
    allowed_content_types: tuple[str, ...] | None,
    oversize_exc_factory: Callable[[], Exception] | None,
    expected_label: str = "a supported resource",
) -> tuple[bytes, str]:
    resp.raise_for_status()
    ctype = (resp.headers.get("content-type") or "").lower().split(";")[0].strip()
    if allowed_content_types is not None and ctype and ctype not in allowed_content_types:
        raise UnsupportedContentTypeError(ctype, expected_label)
    make_oversize = oversize_exc_factory or (lambda: ValueError(f"Response exceeds the {max_bytes} byte limit."))
    chunks: list[bytes] = []
    total_bytes = 0
    reject_headerless_image = not ctype and not _allows_image_type(allowed_content_types)
    async for chunk in _iter_bounded_chunks(resp, max_bytes, make_oversize):
        total_bytes += len(chunk)
        chunks.append(chunk)
        if reject_headerless_image and total_bytes >= 12:
            reject_headerless_image = False
            if detect_image_extension(b"".join(chunks)[:12]) is not None:
                raise UnsupportedContentTypeError("application/octet-stream", expected_label)
    return b"".join(chunks), (resp.encoding or "utf-8")


async def _fetch_single_hop(
    client: httpx.AsyncClient,
    orig_url: str,
    pinned_urls: list[str],
    req_headers: dict[str, str],
    ascii_sni: str,
    *,
    max_bytes: int,
    allowed_content_types: tuple[str, ...] | None,
    oversize_exc_factory: Callable[[], Exception] | None,
    expected_label: str = "a supported resource",
) -> tuple[bytes, str, str] | str:
    """Try each pinned IP for one hop; returns (bytes, orig_url, encoding) or a redirect target URL."""
    last_connect_err: Exception | None = None
    extensions = {"sni_hostname": ascii_sni} if ascii_sni and not _is_ip_literal(ascii_sni) else {}
    for pinned_url in pinned_urls:
        try:
            async with client.stream("GET", pinned_url, headers=req_headers, extensions=extensions) as resp:
                if resp.status_code in (301, 302, 303, 307, 308):
                    if not (location := resp.headers.get("location")):
                        raise ValueError("Redirect response missing Location header.")
                    return urljoin(orig_url, location)
                body, encoding = await _read_capped_response(
                    resp, max_bytes, allowed_content_types, oversize_exc_factory, expected_label
                )
                return body, orig_url, encoding
        except httpx.InvalidURL as exc:
            raise ValueError("URL must use http:// or https:// with a valid host and path.") from exc
        except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
            last_connect_err = exc
    if last_connect_err is not None:
        raise last_connect_err
    raise ValueError("Could not connect to any resolved address.")


async def fetch_public_bytes(
    url: str,
    *,
    headers: dict[str, str],
    max_bytes: int,
    max_redirects: int = 5,
    timeout_seconds: float = 15.0,
    wall_timeout_seconds: float | None = None,
    allowed_ports: tuple[int, ...] | None = None,
    allowed_content_types: tuple[str, ...] | None = None,
    expected_label: str = "a supported resource",
    oversize_exc_factory: Callable[[], Exception] | None = None,
    referer_fn: Callable[[str], str | None] | None = None,
    resolver: UrlResolver | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[bytes, str, str]:
    """Fetch public HTTP(S) bytes with per-hop SSRF IP pinning, non-pooled redirects, wall cap, and size cap."""
    active_resolver = resolver or resolve_and_pin_public_url
    current_url = url.strip()
    active_referer_fn = referer_fn
    client_kwargs = make_client_kwargs(httpx.Timeout(timeout_seconds), transport)
    if transport is None:
        # Disable keep-alive pooling so redirect hops sharing a CDN IP negotiate fresh TLS/SNI
        client_kwargs["limits"] = httpx.Limits(max_keepalive_connections=0)

    async with asyncio.timeout(wall_timeout_seconds), httpx.AsyncClient(**client_kwargs) as client:
        for _ in range(max_redirects + 1):
            _check_pre_dns_hop(current_url, allowed_ports)
            orig_url, pinned_urls, host_header, ascii_sni = await active_resolver(current_url)
            req_headers = {"Accept-Encoding": "identity", **headers, "Host": host_header}
            if active_referer_fn is not None and (safe_ref := active_referer_fn(orig_url)):
                req_headers["Referer"] = safe_ref

            hop_result = await _fetch_single_hop(
                client,
                orig_url,
                pinned_urls,
                req_headers,
                ascii_sni,
                max_bytes=max_bytes,
                allowed_content_types=allowed_content_types,
                oversize_exc_factory=oversize_exc_factory,
                expected_label=expected_label,
            )
            if isinstance(hop_result, str):
                client.cookies.clear()
                active_referer_fn, current_url = None, hop_result
                continue
            return hop_result
    raise ValueError("Too many redirects while fetching URL.")
