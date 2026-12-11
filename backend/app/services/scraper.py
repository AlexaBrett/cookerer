from __future__ import annotations

import asyncio
import html
import json
import math
import re
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

from app.schemas import IngredientItem, RecipeData, StepItem, ensure_item_ids
from app.services import safe_http

MAX_RESPONSE_BYTES = 3 * 1024 * 1024  # 3 MB cap to prevent memory DoS
MAX_EXTRACTED_CHARS = 16000
MAX_REDIRECTS = 5
_ALLOWED_CONTENT_TYPES = ("text/html", "application/xhtml+xml", "text/plain")

# Re-export for backwards compatibility & test monkeypatching
_resolve_and_pin_public_url = safe_http.resolve_and_pin_public_url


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
    m = re.match(
        r"^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$",
        raw.strip().upper(),
    )
    if not m or not any(m.groups()):
        return None
    w, d, h, mins, secs = (int(g or 0) for g in m.groups())
    total = w * 7 * 1440 + d * 1440 + h * 60 + mins + round(secs / 60)
    return total if total > 0 else None


def _is_type(node_type: Any, expected: str) -> bool:
    exp = expected.lower()

    def _matches(val: Any) -> bool:
        return isinstance(val, str) and val.strip().lower().rsplit("/", 1)[-1].rsplit(":", 1)[-1] == exp

    return any(_matches(t) for t in node_type) if isinstance(node_type, list) else _matches(node_type)


def _find_recipe_jsonld(data: Any) -> dict | None:
    if isinstance(data, dict):
        if _is_type(data.get("@type"), "Recipe"):
            return data
        for key in ("@graph", "mainEntity", "itemListElement"):
            if key in data and (found := _find_recipe_jsonld(data[key])):
                return found
    elif isinstance(data, list):
        for item in data:
            if found := _find_recipe_jsonld(item):
                return found
    return None


def _extract_instructions_list(raw: Any) -> list[str]:
    if isinstance(raw, str):
        return [c for line in raw.splitlines() if (c := _clean_html_text(line))]
    if isinstance(raw, dict):
        if _is_type(raw.get("@type"), "HowToSection") and raw.get("itemListElement"):
            return _extract_instructions_list(raw["itemListElement"])
        text = _clean_html_text(raw.get("text") or raw.get("name"))
        return [text] if text else []
    if isinstance(raw, list):
        return [step for entry in raw for step in _extract_instructions_list(entry)]
    return []


def _normalize_ingredients_list(raw: Any) -> list[str]:
    if isinstance(raw, str):
        return [c for line in raw.splitlines() if (c := _clean_html_text(line))]
    if isinstance(raw, list):
        return [c for entry in raw if (c := _clean_html_text(entry))]
    return []


def jsonld_to_recipe_data(node: dict) -> RecipeData:
    raw_yield = node.get("recipeYield")
    if isinstance(raw_yield, list):
        servings = next((c for y in raw_yield if y is not None and (c := _clean_html_text(y))), "")
    else:
        servings = _clean_html_text(raw_yield)

    raw_kw = node.get("keywords") or []
    kw_list = raw_kw.split(",") if isinstance(raw_kw, str) else (raw_kw if isinstance(raw_kw, list) else [])
    tags = [c.lower() for k in kw_list if k is not None and (c := _clean_html_text(k))]

    return ensure_item_ids(
        RecipeData(
            title=_clean_html_text(node.get("name")) or "Untitled Recipe",
            description=_clean_html_text(node.get("description")),
            servings=servings,
            prep_time_minutes=_parse_iso_duration_minutes(node.get("prepTime")),
            cook_time_minutes=_parse_iso_duration_minutes(node.get("cookTime")),
            tags=tags[:8],
            ingredients=[IngredientItem(item=line) for line in _normalize_ingredients_list(node.get("recipeIngredient"))],
            prep_tasks=[],
            steps=[StepItem(text=s) for s in _extract_instructions_list(node.get("recipeInstructions"))],
        )
    )


def format_jsonld_for_llm(node: dict) -> str:
    parts = [f"Title: {_clean_html_text(node.get('name'))}"]
    for key, label in (
        ("description", "Description"),
        ("recipeYield", "Servings"),
        ("prepTime", "Prep Time"),
        ("cookTime", "Cook Time"),
        ("keywords", "Keywords"),
    ):
        if val := node.get(key):
            parts.append(f"{label}: {_clean_html_text(val) if key == 'description' else val}")
    if ing_lines := _normalize_ingredients_list(node.get("recipeIngredient")):
        parts.append("\nIngredients:\n" + "\n".join(f"- {i}" for i in ing_lines))
    if steps := _extract_instructions_list(node.get("recipeInstructions")):
        parts.append("\nInstructions:\n" + "\n".join(f"{idx}. {s}" for idx, s in enumerate(steps, 1)))
    return "\n".join(parts)[:MAX_EXTRACTED_CHARS]


def _normalize_candidate_image_url(raw_url: Any, base_url: str = "") -> str | None:
    if not isinstance(raw_url, str):
        return None
    cleaned = raw_url.strip()
    if not cleaned or cleaned.startswith("data:"):
        return None
    resolved = urljoin(base_url, cleaned) if base_url else cleaned
    parsed = urlparse(resolved)
    return resolved if parsed.scheme in ("http", "https") and parsed.netloc else None


def _extract_jsonld_image_url(node: dict | None, base_url: str = "") -> str | None:
    if not isinstance(node, dict) or node.get("image") is None:
        return None

    candidates: list[tuple[int, str]] = []

    def _collect(val: Any) -> None:
        if isinstance(val, str):
            if url := _normalize_candidate_image_url(val, base_url):
                candidates.append((0, url))
        elif isinstance(val, dict):
            if url := _normalize_candidate_image_url(val.get("url") or val.get("contentUrl"), base_url):
                w = val.get("width")
                width = (
                    int(w)
                    if isinstance(w, (int, float)) and not isinstance(w, bool) and math.isfinite(w)
                    else (int(w.strip()) if isinstance(w, str) and w.strip().isdigit() else 0)
                )
                candidates.append((width, url))
        elif isinstance(val, list):
            for entry in val:
                _collect(entry)

    _collect(node["image"])
    if not candidates:
        return None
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
        if tag and (url := _normalize_candidate_image_url(tag.get("content"), base_url)):
            return url
    link_tag = soup.find(
        "link",
        rel=lambda v: v and any(str(tok).lower() == "image_src" for tok in ([v] if isinstance(v, str) else v)),
    )
    return _normalize_candidate_image_url(link_tag.get("href"), base_url) if link_tag else None


def _parse_html_content_with_image(
    html_doc: str, base_url: str = "", *, require_text: bool = True
) -> tuple[str, dict | None, str | None]:
    soup = BeautifulSoup(html_doc, "html.parser")
    meta_image = _extract_meta_image_url(soup, base_url)

    for script in soup.find_all("script"):
        if "application/ld+json" not in (script.get("type") or "").lower():
            continue
        raw_json = script.string or script.get_text() or ""
        if not raw_json.strip():
            continue
        try:
            recipe_node = _find_recipe_jsonld(json.loads(raw_json, strict=False))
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
    headers = {
        "User-Agent": safe_http.BROWSER_USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
    }
    try:
        raw_bytes, final_url, encoding = await safe_http.fetch_public_bytes(
            url,
            headers=headers,
            max_bytes=MAX_RESPONSE_BYTES,
            max_redirects=MAX_REDIRECTS,
            timeout_seconds=15.0,
            allowed_content_types=_ALLOWED_CONTENT_TYPES,
            oversize_exc_factory=lambda: ValueError(
                "Page is too large to scrape (>3 MB). Paste the recipe text instead."
            ),
            resolver=_resolve_and_pin_public_url,
            transport=transport,
        )
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError(
            f"Could not fetch URL ({type(exc).__name__}). If this is Instagram/TikTok or a login-gated site, "
            "copy and paste the caption into the Paste Text tab instead."
        ) from exc

    try:
        return raw_bytes.decode(encoding, errors="replace"), final_url
    except LookupError:
        return raw_bytes.decode("utf-8", errors="replace"), final_url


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
    text, node, _ = await fetch_url_with_image(url, transport=transport)
    return text, node


async def fetch_image_url_from_page(
    url: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> str | None:
    html_doc, final_url = await _fetch_raw_html(url, transport=transport)
    _, _, image_url = await asyncio.to_thread(
        _parse_html_content_with_image, html_doc, final_url, require_text=False
    )
    return image_url
