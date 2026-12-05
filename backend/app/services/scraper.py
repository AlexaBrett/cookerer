from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import urlparse

import httpx
from bs4 import BeautifulSoup

from app.schemas import IngredientItem, PrepTaskItem, RecipeData, StepItem, ensure_item_ids


def _parse_iso_duration_minutes(raw: Any) -> int | None:
    if not raw or not isinstance(raw, str):
        return None
    match = re.match(r"^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?", raw.strip().upper())
    if not match:
        return None
    days = int(match.group(1) or 0)
    hours = int(match.group(2) or 0)
    minutes = int(match.group(3) or 0)
    total = days * 1440 + hours * 60 + minutes
    return total if total > 0 else None


def _is_recipe_type(node_type: Any) -> bool:
    if isinstance(node_type, str):
        return node_type.lower() == "recipe"
    if isinstance(node_type, list):
        return any(isinstance(t, str) and t.lower() == "recipe" for t in node_type)
    return False


def _find_recipe_jsonld(data: Any) -> dict | None:
    if isinstance(data, dict):
        if _is_recipe_type(data.get("@type")):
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
            clean = line.strip()
            if clean:
                steps.append(clean)
    elif isinstance(raw, list):
        for entry in raw:
            if isinstance(entry, str) and entry.strip():
                steps.append(entry.strip())
            elif isinstance(entry, dict):
                if entry.get("@type") == "HowToSection" and entry.get("itemListElement"):
                    steps.extend(_extract_instructions_list(entry["itemListElement"]))
                else:
                    text = (entry.get("text") or entry.get("name") or "").strip()
                    if text:
                        steps.append(text)
    return steps


def jsonld_to_recipe_data(node: dict) -> RecipeData:
    title = str(node.get("name") or "Untitled Recipe").strip()
    description = str(node.get("description") or "").strip()
    raw_yield = node.get("recipeYield")
    if isinstance(raw_yield, list):
        servings = str(raw_yield[0]).strip() if raw_yield else ""
    else:
        servings = str(raw_yield or "").strip()

    prep_min = _parse_iso_duration_minutes(node.get("prepTime"))
    cook_min = _parse_iso_duration_minutes(node.get("cookTime"))

    raw_keywords = node.get("keywords") or []
    tags: list[str] = []
    if isinstance(raw_keywords, str):
        tags = [k.strip().lower() for k in raw_keywords.split(",") if k.strip()]
    elif isinstance(raw_keywords, list):
        tags = [str(k).strip().lower() for k in raw_keywords if str(k).strip()]

    raw_ingredients = node.get("recipeIngredient") or []
    ingredients = [
        IngredientItem(item=str(line).strip())
        for line in raw_ingredients
        if str(line).strip()
    ]

    raw_steps = _extract_instructions_list(node.get("recipeInstructions"))
    steps = [StepItem(text=s) for s in raw_steps]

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
    parts = [f"Title: {node.get('name', '')}"]
    if node.get("description"):
        parts.append(f"Description: {node.get('description')}")
    if node.get("recipeYield"):
        parts.append(f"Servings: {node.get('recipeYield')}")
    if node.get("prepTime"):
        parts.append(f"Prep Time: {node.get('prepTime')}")
    if node.get("cookTime"):
        parts.append(f"Cook Time: {node.get('cookTime')}")
    if node.get("keywords"):
        parts.append(f"Keywords: {node.get('keywords')}")
    if node.get("recipeIngredient"):
        parts.append("\nIngredients:\n" + "\n".join(f"- {i}" for i in node["recipeIngredient"]))
    steps = _extract_instructions_list(node.get("recipeInstructions"))
    if steps:
        parts.append("\nInstructions:\n" + "\n".join(f"{idx}. {s}" for idx, s in enumerate(steps, 1)))
    return "\n".join(parts)


async def fetch_url_content(url: str) -> tuple[str, dict | None]:
    """Fetch a recipe URL and extract either Schema.org Recipe JSON-LD or readable page text."""
    parsed = urlparse(url.strip())
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("Please enter a valid http:// or https:// URL.")

    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
        ),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
    }

    try:
        async with httpx.AsyncClient(follow_redirects=True, timeout=httpx.Timeout(15.0)) as client:
            resp = await client.get(url.strip(), headers=headers)
            resp.raise_for_status()
            html = resp.text
    except Exception as exc:
        raise ValueError(
            f"Could not fetch URL ({exc}). If this is Instagram/TikTok or a login-gated site, "
            "copy and paste the caption into the Paste Text tab instead."
        ) from exc

    soup = BeautifulSoup(html, "html.parser")

    # 1. Look for Schema.org Recipe JSON-LD
    for script in soup.find_all("script", attrs={"type": "application/ld+json"}):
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
