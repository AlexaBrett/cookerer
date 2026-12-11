from __future__ import annotations

import asyncio
import html
import ipaddress
import json
import math
import re
import socket
from typing import Any
from urllib.parse import urljoin, urlparse, urlunparse

import httpx
from bs4 import BeautifulSoup

from app.schemas import IngredientItem, RecipeData, StepItem, ensure_item_ids

MAX_RESPONSE_BYTES = 3 * 1024 * 1024  # 3 MB cap to prevent memory DoS
MAX_EXTRACTED_CHARS = 16000
MAX_REDIRECTS = 5
_ALLOWED_CONTENT_TYPES = ("text/html", "application/xhtml+xml", "text/plain")


def _clean_html_text(raw: Any) -> str:
    if raw is None:
        return ""
    text = html.unescape(str(raw))
    if "<" in text and ">" in text:
        text = BeautifulSoup(text, "html.parser").get_text(" ", strip=True)
    return re.sub(r"\s+", " ", text).strip()


def _parse_iso_duration_minutes(raw: Any) -> int | None:
    if not raw or not isinstance(raw, str):
        return None
    match = re.match(
        r"^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$",
        raw.strip().upper(),
    )
    if not match or not any(match.groups()):
        return None
    weeks = int(match.group(1) or 0)
    days = int(match.group(2) or 0)
    hours = int(match.group(3) or 0)
    minutes = int(match.group(4) or 0)
    seconds = int(match.group(5) or 0)
    total = weeks * 7 * 1440 + days * 1440 + hours * 60 + minutes + round(seconds / 60)
    return total if total > 0 else None


def _is_type(node_type: Any, expected: str) -> bool:
    exp = expected.lower()

    def _matches(val: Any) -> bool:
        if not isinstance(val, str):
            return False
        tail = val.strip().lower().rsplit("/", 1)[-1].rsplit(":", 1)[-1]
        return tail == exp

    if isinstance(node_type, list):
        return any(_matches(t) for t in node_type)
    return _matches(node_type)


def _find_recipe_jsonld(data: Any) -> dict | None:
    if isinstance(data, dict):
        if _is_type(data.get("@type"), "Recipe"):
            return data
        for key in ("@graph", "mainEntity", "itemListElement"):
            if key in data:
                found = _find_recipe_jsonld(data[key])
                if found:
                    return found
    elif isinstance(data, list):
        for item in data:
            found = _find_recipe_jsonld(item)
            if found:
                return found
    return None


def _extract_instructions_list(raw: Any) -> list[str]:
    steps: list[str] = []
    if isinstance(raw, str):
        for line in raw.splitlines():
            clean = _clean_html_text(line)
            if clean:
                steps.append(clean)
    elif isinstance(raw, dict):
        if _is_type(raw.get("@type"), "HowToSection") and raw.get("itemListElement"):
            steps.extend(_extract_instructions_list(raw["itemListElement"]))
        else:
            text = _clean_html_text(raw.get("text") or raw.get("name"))
            if text:
                steps.append(text)
    elif isinstance(raw, list):
        for entry in raw:
            steps.extend(_extract_instructions_list(entry))
    return steps


def _normalize_ingredients_list(raw: Any) -> list[str]:
    if raw is None:
        return []
    if isinstance(raw, str):
        return [_clean_html_text(line) for line in raw.splitlines() if _clean_html_text(line)]
    if isinstance(raw, list):
        out: list[str] = []
        for entry in raw:
            cleaned = _clean_html_text(entry)
            if cleaned:
                out.append(cleaned)
        return out
    return []


def jsonld_to_recipe_data(node: dict) -> RecipeData:
    title = _clean_html_text(node.get("name")) or "Untitled Recipe"
    description = _clean_html_text(node.get("description"))

    raw_yield = node.get("recipeYield")
    if isinstance(raw_yield, list):
        first_valid = next(
            (_clean_html_text(y) for y in raw_yield if y is not None and _clean_html_text(y)), ""
        )
        servings = first_valid
    else:
        servings = _clean_html_text(raw_yield)

    prep_min = _parse_iso_duration_minutes(node.get("prepTime"))
    cook_min = _parse_iso_duration_minutes(node.get("cookTime"))

    raw_keywords = node.get("keywords") or []
    tags: list[str] = []
    if isinstance(raw_keywords, str):
        tags = [_clean_html_text(k).lower() for k in raw_keywords.split(",") if _clean_html_text(k)]
    elif isinstance(raw_keywords, list):
        tags = [
            _clean_html_text(k).lower() for k in raw_keywords if k is not None and _clean_html_text(k)
        ]

    ingredients = [
        IngredientItem(item=line) for line in _normalize_ingredients_list(node.get("recipeIngredient"))
    ]
    steps = [StepItem(text=s) for s in _extract_instructions_list(node.get("recipeInstructions"))]

    return ensure_item_ids(
        RecipeData(
            title=title,
            description=description,
            servings=servings,
            prep_time_minutes=prep_min,
            cook_time_minutes=cook_min,
            tags=tags[:8],
            ingredients=ingredients,
            prep_tasks=[],
            steps=steps,
        )
    )


def format_jsonld_for_llm(node: dict) -> str:
    parts = [f"Title: {_clean_html_text(node.get('name'))}"]
    if node.get("description"):
        parts.append(f"Description: {_clean_html_text(node.get('description'))}")
    if node.get("recipeYield"):
        parts.append(f"Servings: {node.get('recipeYield')}")
    if node.get("prepTime"):
        parts.append(f"Prep Time: {node.get('prepTime')}")
    if node.get("cookTime"):
        parts.append(f"Cook Time: {node.get('cookTime')}")
    if node.get("keywords"):
        parts.append(f"Keywords: {node.get('keywords')}")
    ing_lines = _normalize_ingredients_list(node.get("recipeIngredient"))
    if ing_lines:
        parts.append("\nIngredients:\n" + "\n".join(f"- {i}" for i in ing_lines))
    steps = _extract_instructions_list(node.get("recipeInstructions"))
    if steps:
        parts.append("\nInstructions:\n" + "\n".join(f"{idx}. {s}" for idx, s in enumerate(steps, 1)))
    return "\n".join(parts)[:MAX_EXTRACTED_CHARS]


def _is_public_routable_ip(ip_str: str) -> bool:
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


async def _resolve_and_pin_public_url(url: str) -> tuple[str, list[str], str, str]:
    """Validate URL + resolved IPs and return (original_url, pinned_ip_urls, host_header, ascii_sni)."""
    parsed = urlparse(url.strip())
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
        if not _is_public_routable_ip(ip_str):
            raise ValueError(
                "URLs pointing to private, loopback, multicast, or internal network addresses are blocked."
            )
        if ip_str in seen:
            continue
        seen.add(ip_str)
        if ":" in ip_str:
            ipv6_list.append(ip_str)
        else:
            ipv4_list.append(ip_str)

    # Prefer IPv4 first for IPv4-only Docker/Unraid networks, falling back across all validated IPs
    ordered_ips = ipv4_list + ipv6_list
    pinned_urls: list[str] = []
    for ip_str in ordered_ips:
        pinned_host = f"[{ip_str}]" if ":" in ip_str else ip_str
        pinned_netloc = f"{pinned_host}:{explicit_port}" if explicit_port is not None else pinned_host
        pinned_urls.append(
            urlunparse((parsed.scheme, pinned_netloc, parsed.path or "/", parsed.params, parsed.query, ""))
        )

    ascii_host_part = f"[{ascii_sni}]" if ":" in ascii_sni else ascii_sni
    host_header = (
        f"{ascii_host_part}:{explicit_port}" if explicit_port is not None else ascii_host_part
    )
    return url.strip(), pinned_urls, host_header, ascii_sni


def _normalize_candidate_image_url(raw_url: Any, base_url: str = "") -> str | None:
    if not isinstance(raw_url, str):
        return None
    cleaned = raw_url.strip()
    if not cleaned or cleaned.startswith("data:"):
        return None
    resolved = urljoin(base_url, cleaned) if base_url else cleaned
    parsed = urlparse(resolved)
    if parsed.scheme in ("http", "https") and parsed.netloc:
        return resolved
    return None


def _extract_jsonld_image_url(node: dict | None, base_url: str = "") -> str | None:
    if not isinstance(node, dict):
        return None
    raw = node.get("image")
    if raw is None:
        return None

    candidates: list[tuple[int, str]] = []

    def _collect(val: Any) -> None:
        if isinstance(val, str):
            url = _normalize_candidate_image_url(val, base_url)
            if url:
                candidates.append((0, url))
        elif isinstance(val, dict):
            url = _normalize_candidate_image_url(val.get("url") or val.get("contentUrl"), base_url)
            if url:
                width_raw = val.get("width")
                width = 0
                if (
                    isinstance(width_raw, (int, float))
                    and not isinstance(width_raw, bool)
                    and math.isfinite(width_raw)
                ):
                    width = int(width_raw)
                elif isinstance(width_raw, str) and width_raw.strip().isdigit():
                    width = int(width_raw.strip())
                candidates.append((width, url))
        elif isinstance(val, list):
            for entry in val:
                _collect(entry)

    _collect(raw)
    if not candidates:
        return None
    # Prefer widest ImageObject if widths are given, otherwise preserve source order
    best_width, best_url = max(candidates, key=lambda pair: pair[0])
    return best_url if best_width > 0 else candidates[0][1]


def _extract_meta_image_url(soup: BeautifulSoup, base_url: str = "") -> str | None:
    meta_specs = (
        ("property", "og:image:secure_url"),
        ("property", "og:image"),
        ("name", "og:image"),
        ("name", "twitter:image"),
        ("property", "twitter:image"),
        ("name", "twitter:image:src"),
    )
    for attr_name, attr_val in meta_specs:
        tag = soup.find("meta", attrs={attr_name: re.compile(f"^{re.escape(attr_val)}$", re.I)})
        if tag:
            url = _normalize_candidate_image_url(tag.get("content"), base_url)
            if url:
                return url
    link_tag = soup.find(
        "link",
        rel=lambda v: v
        and any(str(tok).lower() == "image_src" for tok in ([v] if isinstance(v, str) else v)),
    )
    if link_tag:
        url = _normalize_candidate_image_url(link_tag.get("href"), base_url)
        if url:
            return url
    return None


def _parse_html_content_with_image(
    html_doc: str, base_url: str = "", *, require_text: bool = True
) -> tuple[str, dict | None, str | None]:
    soup = BeautifulSoup(html_doc, "html.parser")
    meta_image = _extract_meta_image_url(soup, base_url)

    for script in soup.find_all("script"):
        script_type = (script.get("type") or "").lower()
        if "application/ld+json" not in script_type:
            continue
        raw_json = script.string or script.get_text() or ""
        if not raw_json.strip():
            continue
        try:
            parsed_json = json.loads(raw_json, strict=False)
            recipe_node = _find_recipe_jsonld(parsed_json)
        except (json.JSONDecodeError, RecursionError):
            continue
        if recipe_node:
            image_url = _extract_jsonld_image_url(recipe_node, base_url) or meta_image
            return format_jsonld_for_llm(recipe_node), recipe_node, image_url

    if not require_text:
        return "", None, meta_image

    for tag in soup(["script", "style", "noscript", "svg", "nav", "footer", "header", "aside"]):
        tag.decompose()

    text = "\n".join(line.strip() for line in soup.get_text(separator="\n").splitlines() if line.strip())
    if len(text) < 80:
        raise ValueError(
            "This page didn't return readable recipe text (common on Instagram/TikTok or JS-only pages). "
            "Copy and paste the text into the Paste Text tab instead."
        )

    return text[:MAX_EXTRACTED_CHARS], None, meta_image


def _parse_html_content(html_doc: str) -> tuple[str, dict | None]:
    text, node, _ = _parse_html_content_with_image(html_doc)
    return text, node


async def _fetch_raw_html(
    url: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[str, str]:
    """Fetch raw HTML and final resolved URL safely (IP-pinned, non-pooled across redirects, size-capped)."""
    current_url = url.strip()

    base_headers = {
        "User-Agent": (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
        ),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
    }

    html_doc = ""
    final_url = current_url
    client_kwargs: dict[str, Any] = {
        "follow_redirects": False,
        "trust_env": False,
        "timeout": httpx.Timeout(15.0),
    }
    if transport is not None:
        client_kwargs["transport"] = transport
    else:
        # Disable keep-alive pooling so redirect hops sharing a CDN IP always negotiate fresh TLS/SNI
        client_kwargs["limits"] = httpx.Limits(max_keepalive_connections=0)

    try:
        async with httpx.AsyncClient(**client_kwargs) as client:
            for _ in range(MAX_REDIRECTS + 1):
                orig_url, pinned_urls, host_header, ascii_sni = await _resolve_and_pin_public_url(
                    current_url
                )
                req_headers = {**base_headers, "Host": host_header}
                # httpcore/anyio requires sni_hostname as an ASCII str (not bytes)
                extensions = {"sni_hostname": ascii_sni}

                last_connect_err: Exception | None = None
                redirect_target: str | None = None
                fetched_doc: str | None = None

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
                            ctype = (resp.headers.get("content-type") or "").lower().split(";")[0].strip()
                            if ctype and ctype not in _ALLOWED_CONTENT_TYPES:
                                raise ValueError(
                                    f"Unsupported content type '{ctype}'. Expected an HTML recipe page."
                                )

                            chunks: list[bytes] = []
                            total_bytes = 0
                            async for chunk in resp.aiter_bytes(chunk_size=65536):
                                total_bytes += len(chunk)
                                if total_bytes > MAX_RESPONSE_BYTES:
                                    raise ValueError(
                                        "Page is too large to scrape (>3 MB). Paste the recipe text instead."
                                    )
                                chunks.append(chunk)

                            encoding = resp.encoding or "utf-8"
                            raw_bytes = b"".join(chunks)
                            try:
                                fetched_doc = raw_bytes.decode(encoding, errors="replace")
                            except LookupError:
                                fetched_doc = raw_bytes.decode("utf-8", errors="replace")
                            break
                    except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
                        last_connect_err = exc
                        continue

                if redirect_target is not None:
                    client.cookies.clear()
                    current_url = redirect_target
                    continue
                if fetched_doc is not None:
                    html_doc = fetched_doc
                    final_url = orig_url
                    break
                if last_connect_err is not None:
                    raise last_connect_err
            else:
                raise ValueError("Too many redirects while fetching URL.")
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError(
            f"Could not fetch URL ({type(exc).__name__}). If this is Instagram/TikTok or a login-gated site, "
            "copy and paste the caption into the Paste Text tab instead."
        ) from exc

    return html_doc, final_url


async def fetch_url_with_image(
    url: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[str, dict | None, str | None]:
    """Fetch a public recipe URL and return (extracted_text, jsonld_node, thumbnail_image_url)."""
    html_doc, final_url = await _fetch_raw_html(url, transport=transport)
    return await asyncio.to_thread(_parse_html_content_with_image, html_doc, final_url)


async def fetch_url_content(
    url: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[str, dict | None]:
    """Fetch a public recipe URL safely (IP-pinned, non-pooled across redirects, size-capped)."""
    text, node, _ = await fetch_url_with_image(url, transport=transport)
    return text, node


async def fetch_image_url_from_page(
    url: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> str | None:
    """Extract only the primary recipe/OG image URL from an HTML webpage."""
    html_doc, final_url = await _fetch_raw_html(url, transport=transport)
    _, _, image_url = await asyncio.to_thread(
        _parse_html_content_with_image, html_doc, final_url, require_text=False
    )
    return image_url
