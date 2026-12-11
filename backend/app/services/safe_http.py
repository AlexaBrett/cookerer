from __future__ import annotations

import asyncio
import ipaddress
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


def is_public_routable_ip(ip_str: str) -> bool:
    ip = ipaddress.ip_address(ip_str)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return (
        ip.is_global
        and not ip.is_private
        and not ip.is_loopback
        and not ip.is_link_local
        and not ip.is_multicast
        and not ip.is_reserved
        and not ip.is_unspecified
    )


async def resolve_and_pin_public_url(url: str) -> tuple[str, list[str], str, str]:
    """Validate URL + resolved IPs and return (original_url, pinned_ip_urls, host_header, ascii_sni)."""
    cleaned = url.strip()
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Please enter a valid http:// or https:// URL.")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("URLs with embedded credentials are not allowed.")

    hostname = parsed.hostname
    try:
        ascii_sni = hostname.encode("idna").decode("ascii")
    except UnicodeError as exc:
        raise ValueError(f"Invalid hostname '{hostname}'.") from exc

    explicit_port = parsed.port
    if explicit_port is not None and not (1 <= explicit_port <= 65535):
        raise ValueError("URL port must be between 1 and 65535.")
    port = explicit_port if explicit_port is not None else (443 if parsed.scheme == "https" else 80)

    try:
        infos = await asyncio.to_thread(socket.getaddrinfo, ascii_sni, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError(f"Could not resolve hostname '{hostname}'.") from exc

    if not infos:
        raise ValueError(f"Could not resolve hostname '{hostname}'.")

    ipv4_list: list[str] = []
    ipv6_list: list[str] = []
    seen: set[str] = set()
    for info in infos:
        ip_str = info[4][0]
        if not is_public_routable_ip(ip_str):
            raise ValueError(
                "URLs pointing to private, loopback, multicast, or internal network addresses are blocked."
            )
        if ip_str not in seen:
            seen.add(ip_str)
            (ipv6_list if ":" in ip_str else ipv4_list).append(ip_str)

    # Prefer IPv4 first for IPv4-only Docker/Unraid networks, falling back across all validated IPs
    pinned_urls = []
    for ip_str in ipv4_list + ipv6_list:
        host = f"[{ip_str}]" if ":" in ip_str else ip_str
        netloc = f"{host}:{explicit_port}" if explicit_port is not None else host
        pinned_urls.append(
            urlunparse((parsed.scheme, netloc, parsed.path or "/", parsed.params, parsed.query, ""))
        )

    ascii_host = f"[{ascii_sni}]" if ":" in ascii_sni else ascii_sni
    host_header = f"{ascii_host}:{explicit_port}" if explicit_port is not None else ascii_host
    return cleaned, pinned_urls, host_header, ascii_sni


async def fetch_public_bytes(
    url: str,
    *,
    headers: dict[str, str],
    max_bytes: int,
    max_redirects: int = 5,
    timeout_seconds: float = 15.0,
    allowed_ports: tuple[int, ...] | None = None,
    allowed_content_types: tuple[str, ...] | None = None,
    oversize_exc_factory: Callable[[], Exception] | None = None,
    referer_fn: Callable[[str], str | None] | None = None,
    resolver: UrlResolver = resolve_and_pin_public_url,
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[bytes, str, str]:
    """Fetch public HTTP(S) bytes with per-hop SSRF IP pinning, non-pooled redirects, and size cap."""
    current_url = url.strip()
    active_referer_fn = referer_fn
    client_kwargs: dict[str, Any] = {
        "follow_redirects": False,
        "trust_env": False,
        "timeout": httpx.Timeout(timeout_seconds),
    }
    if transport is not None:
        client_kwargs["transport"] = transport
    else:
        # Disable keep-alive pooling so redirect hops sharing a CDN IP negotiate fresh TLS/SNI
        client_kwargs["limits"] = httpx.Limits(max_keepalive_connections=0)

    async with httpx.AsyncClient(**client_kwargs) as client:
        for _ in range(max_redirects + 1):
            if allowed_ports is not None:
                try:
                    hop_port = urlparse(current_url).port
                except ValueError as exc:
                    raise ValueError("Invalid port in URL.") from exc
                if hop_port is not None and hop_port not in allowed_ports:
                    raise ValueError("URLs must use standard HTTP/HTTPS ports (80 or 443).")

            orig_url, pinned_urls, host_header, ascii_sni = await resolver(current_url)
            req_headers = {**headers, "Host": host_header}
            if active_referer_fn is not None:
                safe_ref = active_referer_fn(orig_url)
                if safe_ref:
                    req_headers["Referer"] = safe_ref
            extensions = {"sni_hostname": ascii_sni}

            last_connect_err: Exception | None = None
            redirect_target: str | None = None

            for pinned_url in pinned_urls:
                try:
                    async with client.stream(
                        "GET", pinned_url, headers=req_headers, extensions=extensions
                    ) as resp:
                        if resp.status_code in (301, 302, 303, 307, 308):
                            location = resp.headers.get("location")
                            if not location:
                                raise ValueError("Redirect response missing Location header.")
                            redirect_target = urljoin(orig_url, location)
                            break

                        resp.raise_for_status()
                        if allowed_content_types is not None:
                            ctype = (resp.headers.get("content-type") or "").lower().split(";")[0].strip()
                            if ctype and ctype not in allowed_content_types:
                                raise ValueError(
                                    f"Unsupported content type '{ctype}'. Expected an HTML recipe page."
                                )

                        chunks: list[bytes] = []
                        total_bytes = 0
                        async for chunk in resp.aiter_bytes(chunk_size=65536):
                            total_bytes += len(chunk)
                            if total_bytes > max_bytes:
                                if oversize_exc_factory is not None:
                                    raise oversize_exc_factory()
                                raise ValueError(f"Response exceeds the {max_bytes} byte limit.")
                            chunks.append(chunk)
                        return b"".join(chunks), orig_url, (resp.encoding or "utf-8")
                except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
                    last_connect_err = exc
                    continue

            if redirect_target is not None:
                client.cookies.clear()
                active_referer_fn = None
                current_url = redirect_target
                continue
            if last_connect_err is not None:
                raise last_connect_err

    raise ValueError("Too many redirects while fetching URL.")
