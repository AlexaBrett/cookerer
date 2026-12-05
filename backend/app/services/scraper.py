from __future__ import annotations

import asyncio
import html
import ipaddress
import json
import re
import socket
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

from app.schemas import IngredientItem, RecipeData, StepItem, ensure_item_ids

MAX_RESPONSE_BYTES = 3 * 1024 * 1024  # 3 MB cap to prevent memory DoS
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
    total = weeks * 7 * 1440 + days * 1440 + hours * 60 + minutes + (1 if seconds >= 30 else 0)
    return total if total > 0 else None


def _is_type(node_type: Any, expected: str) -> bool:
    exp = expected.lower()
    if isinstance(node_type, str):
        return node_type.lower() == exp
    if isinstance(node_type, list):
        return any(isinstance(t, str) and t.lower() == exp for t in node_type)
    return False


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
        first_valid = next((_clean_html_text(y) for y in raw_yield if y is not None and _clean_html_text(y)), "")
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
        tags = [_clean_html_text(k).lower() for k in raw_keywords if k is not None and _clean_html_text(k)]

    ingredients = [IngredientItem(item=line) for line in _normalize_ingredients_list(node.get("recipeIngredient"))]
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
    return "\n".join(parts)


async def _validate_public_http_url(url: str) -> str:
    """Validate URL scheme and ensure all resolved IPs are globally routable (SSRF protection)."""
    parsed = urlparse(url.strip())
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Please enter a valid http:// or https:// URL.")
    if parsed.username or parsed.password:
        raise ValueError("URLs with embedded credentials are not allowed.")

    hostname = parsed.hostname
    port = parsed.port or (443 if parsed.scheme == "https" else 80)

    try:
        infos = await asyncio.to_thread(socket.getaddrinfo, hostname, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError(f"Could not resolve hostname '{hostname}'.") from exc

    if not infos:
        raise ValueError(f"Could not resolve hostname '{hostname}'.")

    for info in infos:
        ip_str = info[4][0]
        ip = ipaddress.ip_address(ip_str)
        if not ip.is_global:
            raise ValueError("URLs pointing to private, loopback, or internal network addresses are blocked.")

    return url.strip()


def _parse_html_content(html_doc: str) -> tuple[str, dict | None]:
    soup = BeautifulSoup(html_doc, "html.parser")

    # 1. Look for Schema.org Recipe JSON-LD (case-insensitive, allowing charset suffix)
    for script in soup.find_all("script"):
        script_type = (script.get("type") or "").lower()
        if "application/ld+json" not in script_type:
            continue
        raw_json = script.string or script.get_text() or ""
        if not raw_json.strip():
            continue
        try:
            parsed_json = json.loads(raw_json)
        except json.JSONDecodeError:
            continue
        recipe_node = _find_recipe_jsonld(parsed_json)
        if recipe_node:
            return format_jsonld_for_llm(recipe_node), recipe_node

    # 2. Fallback: extract clean readable text
    for tag in soup(["script", "style", "noscript", "svg", "nav", "footer", "header", "aside"]):
        tag.decompose()

    text = "\n".join(line.strip() for line in soup.get_text(separator="\n").splitlines() if line.strip())
    if len(text) < 80:
        raise ValueError(
            "This page didn't return readable recipe text (common on Instagram/TikTok or JS-only pages). "
            "Copy and paste the text into the Paste Text tab instead."
        )

    return text[:16000], None


async def fetch_url_content(url: str) -> tuple[str, dict | None]:
    """Fetch a public recipe URL safely (SSRF-checked per redirect, size-capped) and parse it."""
    current_url = await _validate_public_http_url(url)

    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
        ),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
    }

    html_doc = ""
    try:
        async with httpx.AsyncClient(follow_redirects=False, timeout=httpx.Timeout(15.0)) as client:
            for _ in range(MAX_REDIRECTS + 1):
                async with client.stream("GET", current_url, headers=headers) as resp:
                    if resp.status_code in (301, 302, 303, 307, 308):
                        location = resp.headers.get("location")
                        if not location:
                            raise ValueError("Redirect response missing Location header.")
                        current_url = await _validate_public_http_url(urljoin(current_url, location))
                        continue

                    resp.raise_for_status()
                    ctype = (resp.headers.get("content-type") or "").lower().split(";")[0].strip()
                    if ctype and ctype not in _ALLOWED_CONTENT_TYPES:
                        raise ValueError(f"Unsupported content type '{ctype}'. Expected an HTML recipe page.")

                    chunks: list[bytes] = []
                    total_bytes = 0
                    async for chunk in resp.aiter_bytes():
                        total_bytes += len(chunk)
                        if total_bytes > MAX_RESPONSE_BYTES:
                            raise ValueError("Page is too large to scrape (>3 MB). Paste the recipe text instead.")
                        chunks.append(chunk)

                    encoding = resp.encoding or "utf-8"
                    html_doc = b"".join(chunks).decode(encoding, errors="replace")
                    break
            else:
                raise ValueError("Too many redirects while fetching URL.")
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError(
            f"Could not fetch URL ({type(exc).__name__}). If this is Instagram/TikTok or a login-gated site, "
            "copy and paste the caption into the Paste Text tab instead."
        ) from exc

    return await asyncio.to_thread(_parse_html_content, html_doc)
