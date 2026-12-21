from __future__ import annotations

import asyncio
import ipaddress
import re
import socket
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import urljoin, urlparse, urlunparse

import httpx

BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
)

UrlResolver = Callable[[str], Awaitable[tuple[str, list[str], str, str]]]


def err_detail(exc: Exception) -> str:
    return f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__


def make_client_kwargs(
    timeout: httpx.Timeout,
    transport: httpx.AsyncBaseTransport | None = None,
    *,
    follow_redirects: bool = False,
    trust_env: bool = False,
) -> dict[str, Any]:
    kwargs: dict[str, Any] = {"timeout": timeout, "follow_redirects": follow_redirects, "trust_env": trust_env}
    if transport is not None:
        kwargs["transport"] = transport
    return kwargs


def _is_ip_literal(host: str) -> bool:
    try:
        ipaddress.ip_address(host.strip("[]"))
        return True
    except ValueError:
        return False


def _choose_allowed_ip(infos: list[Any], is_blocked_ip: Callable[[str], bool], service_label: str) -> str:
    ipv4s: list[str] = []
    ipv6s: list[str] = []
    seen: set[str] = set()
    for info in infos:
        ip_str = info[4][0]
        if is_blocked_ip(ip_str):
            raise ValueError(f"{service_label} host resolves to a blocked link-local, multicast, or unspecified address.")
        if ip_str not in seen:
            seen.add(ip_str)
            (ipv6s if ":" in ip_str else ipv4s).append(ip_str)
    return (ipv4s + ipv6s)[0]


async def resolve_pinned_endpoint(
    safe_url: str,
    *,
    is_blocked_ip: Callable[[str], bool],
    service_label: str,
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[str, dict[str, str], dict[str, Any]]:
    """Resolve and pin an endpoint URL to a validated IP (prevents DNS rebinding TOCTOU)."""
    if transport is not None:
        return safe_url, {}, {}
    parsed = urlparse(safe_url)
    hostname = parsed.hostname or ""
    explicit_port = parsed.port
    port = explicit_port if explicit_port is not None else (443 if parsed.scheme == "https" else 80)
    try:
        ascii_host = hostname.encode("idna").decode("ascii")
        infos = await asyncio.to_thread(socket.getaddrinfo, ascii_host, port, type=socket.SOCK_STREAM)
    except UnicodeError as exc:
        raise ValueError(f"Invalid {service_label} hostname '{hostname}'.") from exc
    except socket.gaierror as exc:
        raise ValueError(f"Could not resolve {service_label} hostname '{hostname}'.") from exc
    if not infos:
        raise ValueError(f"Could not resolve {service_label} hostname '{hostname}'.")

    chosen_ip = _choose_allowed_ip(infos, is_blocked_ip, service_label)
    port_suffix = f":{explicit_port}" if explicit_port is not None else ""
    pinned_netloc = f"{f'[{chosen_ip}]' if ':' in chosen_ip else chosen_ip}{port_suffix}"
    pinned_base = urlunparse((parsed.scheme, pinned_netloc, parsed.path, "", "", "")).rstrip("/")
    host_header = f"{f'[{ascii_host}]' if ':' in ascii_host else ascii_host}{port_suffix}"
    extensions = {} if _is_ip_literal(ascii_host) else {"sni_hostname": ascii_host}
    return pinned_base, {"Host": host_header}, extensions


def extract_json_block(raw: str, *, strip_think: bool = False) -> str:
    text = re.sub(r"<think>[\s\S]*?</think>", "", raw, flags=re.IGNORECASE).strip() if strip_think else raw.strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, flags=re.IGNORECASE)
    return fence.group(1).strip() if fence else text


def is_public_routable_ip(ip_str: str) -> bool:
    ip = ipaddress.ip_address(ip_str)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return (
        ip.is_global
        and not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified)
    )


def _parse_public_url(url: str) -> tuple[str, Any, str, int | None, int]:
    cleaned = url.strip()
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Please enter a valid http:// or https:// URL.")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("URLs with embedded credentials are not allowed.")
    try:
        ascii_sni = parsed.hostname.encode("idna").decode("ascii")
    except UnicodeError as exc:
        raise ValueError(f"Invalid hostname '{parsed.hostname}'.") from exc
    explicit_port = parsed.port
    if explicit_port is not None and not (1 <= explicit_port <= 65535):
        raise ValueError("URL port must be between 1 and 65535.")
    port = explicit_port if explicit_port is not None else (443 if parsed.scheme == "https" else 80)
    return cleaned, parsed, ascii_sni, explicit_port, port


def _collect_public_ips(infos: list[Any]) -> list[str]:
    ipv4_list: list[str] = []
    ipv6_list: list[str] = []
    seen: set[str] = set()
    for info in infos:
        ip_str = info[4][0]
        if not is_public_routable_ip(ip_str):
            raise ValueError("URLs pointing to private, loopback, multicast, or internal network addresses are blocked.")
        if ip_str not in seen:
            seen.add(ip_str)
            (ipv6_list if ":" in ip_str else ipv4_list).append(ip_str)
    # Prefer IPv4 first for IPv4-only Docker/Unraid networks, falling back across all validated IPs
    return ipv4_list + ipv6_list


async def resolve_and_pin_public_url(url: str) -> tuple[str, list[str], str, str]:
    """Validate URL + resolved IPs and return (original_url, pinned_ip_urls, host_header, ascii_sni)."""
    cleaned, parsed, ascii_sni, explicit_port, port = _parse_public_url(url)
    try:
        infos = await asyncio.to_thread(socket.getaddrinfo, ascii_sni, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError(f"Could not resolve hostname '{parsed.hostname}'.") from exc
    if not infos:
        raise ValueError(f"Could not resolve hostname '{parsed.hostname}'.")

    port_suffix = f":{explicit_port}" if explicit_port is not None else ""
    pinned_urls = [
        urlunparse((parsed.scheme, f"{f'[{ip}]' if ':' in ip else ip}{port_suffix}", parsed.path or "/", parsed.params, parsed.query, ""))
        for ip in _collect_public_ips(infos)
    ]
    host_header = f"{f'[{ascii_sni}]' if ':' in ascii_sni else ascii_sni}{port_suffix}"
    return cleaned, pinned_urls, host_header, ascii_sni


def _validate_hop_port(current_url: str, allowed_ports: tuple[int, ...] | None) -> None:
    if allowed_ports is None:
        return
    try:
        hop_port = urlparse(current_url).port
    except ValueError as exc:
        raise ValueError("Invalid port in URL.") from exc
    if hop_port is not None and hop_port not in allowed_ports:
        raise ValueError("URLs must use standard HTTP/HTTPS ports (80 or 443).")


async def _read_capped_response(
    resp: httpx.Response,
    max_bytes: int,
    allowed_content_types: tuple[str, ...] | None,
    oversize_exc_factory: Callable[[], Exception] | None,
) -> tuple[bytes, str]:
    resp.raise_for_status()
    if allowed_content_types is not None:
        ctype = (resp.headers.get("content-type") or "").lower().split(";")[0].strip()
        if ctype and ctype not in allowed_content_types:
            raise ValueError(f"Unsupported content type '{ctype}'. Expected an HTML recipe page.")
    chunks: list[bytes] = []
    total_bytes = 0
    async for chunk in resp.aiter_bytes(chunk_size=65536):
        total_bytes += len(chunk)
        if total_bytes > max_bytes:
            raise oversize_exc_factory() if oversize_exc_factory else ValueError(f"Response exceeds the {max_bytes} byte limit.")
        chunks.append(chunk)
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
) -> tuple[bytes, str, str] | str:
    """Try each pinned IP for one hop; returns (bytes, orig_url, encoding) or a redirect target URL."""
    last_connect_err: Exception | None = None
    for pinned_url in pinned_urls:
        try:
            async with client.stream("GET", pinned_url, headers=req_headers, extensions={"sni_hostname": ascii_sni}) as resp:
                if resp.status_code in (301, 302, 303, 307, 308):
                    if not (location := resp.headers.get("location")):
                        raise ValueError("Redirect response missing Location header.")
                    return urljoin(orig_url, location)
                body, encoding = await _read_capped_response(resp, max_bytes, allowed_content_types, oversize_exc_factory)
                return body, orig_url, encoding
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
    oversize_exc_factory: Callable[[], Exception] | None = None,
    referer_fn: Callable[[str], str | None] | None = None,
    resolver: UrlResolver = resolve_and_pin_public_url,
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[bytes, str, str]:
    """Fetch public HTTP(S) bytes with per-hop SSRF IP pinning, non-pooled redirects, wall cap, and size cap."""
    current_url = url.strip()
    active_referer_fn = referer_fn
    client_kwargs = make_client_kwargs(httpx.Timeout(timeout_seconds), transport, trust_env=False)
    if transport is None:
        # Disable keep-alive pooling so redirect hops sharing a CDN IP negotiate fresh TLS/SNI
        client_kwargs["limits"] = httpx.Limits(max_keepalive_connections=0)

    async def _run() -> tuple[bytes, str, str]:
        nonlocal current_url, active_referer_fn
        async with httpx.AsyncClient(**client_kwargs) as client:
            for _ in range(max_redirects + 1):
                orig_url, pinned_urls, host_header, ascii_sni = await resolver(current_url)
                _validate_hop_port(orig_url, allowed_ports)
                req_headers = {**headers, "Host": host_header}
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
                )
                if isinstance(hop_result, str):
                    client.cookies.clear()
                    active_referer_fn, current_url = None, hop_result
                    continue
                return hop_result
        raise ValueError("Too many redirects while fetching URL.")

    if wall_timeout_seconds is not None:
        async with asyncio.timeout(wall_timeout_seconds):
            return await _run()
    return await _run()
