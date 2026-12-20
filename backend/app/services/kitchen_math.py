from __future__ import annotations

import math
import re
from dataclasses import dataclass

from app.schemas import RecipeData

US_CUP_ML = 236.5882365

MASS_TO_GRAMS: dict[str, float] = {
    "mg": 0.001,
    "g": 1.0,
    "kg": 1000.0,
    "oz": 28.349523125,
    "lb": 453.59237,
}

VOLUME_TO_ML: dict[str, float] = {
    "ml": 1.0,
    "l": 1000.0,
    "tsp": 4.92892159375,
    "tbsp": 14.78676478125,
    "fl oz": 29.5735295625,
    "cup": US_CUP_ML,
    "pt": 473.176473,
    "qt": 946.352946,
}

UNIT_ALIASES: dict[str, str] = {
    "mg": "mg", "milligram": "mg", "milligrams": "mg",
    "g": "g", "gram": "g", "grams": "g", "gr": "g",
    "kg": "kg", "kilogram": "kg", "kilograms": "kg", "kilo": "kg", "kilos": "kg",
    "oz": "oz", "ounce": "oz", "ounces": "oz",
    "lb": "lb", "lbs": "lb", "pound": "lb", "pounds": "lb",
    "ml": "ml", "milliliter": "ml", "milliliters": "ml", "millilitre": "ml", "millilitres": "ml",
    "l": "l", "liter": "l", "liters": "l", "litre": "l", "litres": "l",
    "tsp": "tsp", "tsps": "tsp", "teaspoon": "tsp", "teaspoons": "tsp",
    "tbsp": "tbsp", "tbsps": "tbsp", "tbs": "tbsp", "tablespoon": "tbsp", "tablespoons": "tbsp",
    "fl oz": "fl oz", "fl. oz": "fl oz", "fluid ounce": "fl oz", "fluid ounces": "fl oz",
    "cup": "cup", "cups": "cup", "c": "cup",
    "pt": "pt", "pint": "pt", "pints": "pt",
    "qt": "qt", "quart": "qt", "quarts": "qt",
    "°c": "c", "c_temp": "c", "celsius": "c", "centigrade": "c",
    "°f": "f", "f_temp": "f", "fahrenheit": "f",
}

# Grams per US cup (236.59 ml) for common culinary ingredients.
INGREDIENT_GRAMS_PER_CUP: dict[str, tuple[str, float]] = {
    "almond flour": ("almond flour / ground almonds", 96.0),
    "ground almonds": ("almond flour / ground almonds", 96.0),
    "whole wheat flour": ("whole wheat flour", 128.0),
    "wholemeal flour": ("wholemeal flour", 128.0),
    "bread flour": ("bread flour", 127.0),
    "strong flour": ("strong bread flour", 127.0),
    "cake flour": ("cake flour", 114.0),
    "self-raising flour": ("self-raising flour", 125.0),
    "self raising flour": ("self-raising flour", 125.0),
    "all-purpose flour": ("all-purpose / plain flour", 120.0),
    "all purpose flour": ("all-purpose / plain flour", 120.0),
    "plain flour": ("all-purpose / plain flour", 120.0),
    "flour": ("all-purpose / plain flour", 120.0),
    "powdered sugar": ("powdered / icing sugar", 120.0),
    "icing sugar": ("powdered / icing sugar", 120.0),
    "confectioners sugar": ("powdered / icing sugar", 120.0),
    "brown sugar": ("packed brown sugar", 213.0),
    "caster sugar": ("caster / granulated sugar", 200.0),
    "granulated sugar": ("granulated sugar", 200.0),
    "white sugar": ("granulated sugar", 200.0),
    "sugar": ("granulated sugar", 200.0),
    "butter": ("butter", 227.0),
    "ghee": ("ghee", 205.0),
    "olive oil": ("olive oil", 216.0),
    "vegetable oil": ("neutral oil", 218.0),
    "neutral oil": ("neutral oil", 218.0),
    "oil": ("cooking oil", 218.0),
    "double cream": ("heavy / double cream", 238.0),
    "heavy cream": ("heavy / double cream", 238.0),
    "single cream": ("single cream", 240.0),
    "sour cream": ("sour cream", 242.0),
    "cream": ("cream", 238.0),
    "greek yogurt": ("yoghurt", 245.0),
    "greek yoghurt": ("yoghurt", 245.0),
    "yogurt": ("yoghurt", 245.0),
    "yoghurt": ("yoghurt", 245.0),
    "milk": ("milk", 244.0),
    "buttermilk": ("buttermilk", 245.0),
    "water": ("water", 237.0),
    "stock": ("stock / broth", 240.0),
    "broth": ("stock / broth", 240.0),
    "honey": ("honey", 340.0),
    "maple syrup": ("maple syrup", 315.0),
    "golden syrup": ("golden syrup", 340.0),
    "basmati rice": ("uncooked rice", 185.0),
    "risotto rice": ("uncooked risotto rice", 200.0),
    "rice": ("uncooked rice", 185.0),
    "rolled oats": ("rolled oats", 90.0),
    "oats": ("rolled oats", 90.0),
    "cocoa powder": ("cocoa powder", 85.0),
    "cocoa": ("cocoa powder", 85.0),
    "cornstarch": ("cornstarch / cornflour", 128.0),
    "cornflour": ("cornstarch / cornflour", 128.0),
    "kosher salt": ("kosher salt", 144.0),
    "fine salt": ("fine table salt", 288.0),
    "table salt": ("fine table salt", 288.0),
    "salt": ("fine table salt", 288.0),
    "baking powder": ("baking powder", 192.0),
    "baking soda": ("baking soda", 220.0),
    "parmesan": ("grated parmesan", 100.0),
    "tomato paste": ("tomato purée / paste", 262.0),
    "tomato puree": ("tomato purée / paste", 262.0),
    "tomato purée": ("tomato purée / paste", 262.0),
    "breadcrumbs": ("dry breadcrumbs", 108.0),
    "peanut butter": ("peanut butter", 258.0),
}

_DENSITY_PATTERNS: list[tuple[re.Pattern[str], str, float]] = [
    (re.compile(rf"\b{re.escape(key)}\b"), label, grams_per_cup / US_CUP_ML)
    for key, (label, grams_per_cup) in sorted(INGREDIENT_GRAMS_PER_CUP.items(), key=lambda kv: len(kv[0]), reverse=True)
]

_UNICODE_FRACS: dict[str, float] = {
    "¼": 0.25, "½": 0.5, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3,
    "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875,
}
_FRAC_LABELS: list[tuple[float, str]] = [
    (0.125, "1/8"), (0.25, "1/4"), (1 / 3, "1/3"), (0.375, "3/8"),
    (0.5, "1/2"), (0.625, "5/8"), (2 / 3, "2/3"), (0.75, "3/4"), (0.875, "7/8"),
]

_NUM_TOKEN = r"(?:\d+[ \t]+\d+/\d+|\d+/\d+|\d+[ \t]*[¼½¾⅓⅔⅛⅜⅝⅞]|[¼½¾⅓⅔⅛⅜⅝⅞]|\d+(?:\.\d+)?)"
_UNIT_PATTERN = (
    r"fl\.?\s*oz|fluid\s+ounces?|milligrams?|kilograms?|kilos?|grams?|ounces?|pounds?|"
    r"millilit(?:er|re)s?|lit(?:er|re)s?|tablespoons?|teaspoons?|cups?|pints?|quarts?|"
    r"tbsps?|tsps?|tbs|lbs?|oz|kg|mg|ml|gr|g|l|pt|qt|c"
)
_CONVERSION_RE = re.compile(
    rf"(?<!\w)({_NUM_TOKEN})[ \t]*({_UNIT_PATTERN})\b"
    rf"(?:[ \t]+(?:of[ \t]+)?([a-z][a-z \t\-é]{{1,30}}?))?"
    rf"[ \t]+(?:to|in|into|as)[ \t]+({_UNIT_PATTERN})\b",
    re.IGNORECASE,
)
_TEMP_TRIGGER_RE = re.compile(
    r"(?:°[ \t]*[cf]\b|\b(?:convert|celsius|fahrenheit|centigrade)\b|\b(?:in|to)[ \t]+(?:°[ \t]*)?[cf]\b)",
    re.IGNORECASE,
)
_TEMP_RE = re.compile(
    r"(?<!\w)(-?\d+(?:\.\d+)?)(?:[ \t]*°[ \t]*(c|f)|[ \t]+(celsius|fahrenheit|centigrade)|(c|f))\b",
    re.IGNORECASE,
)
_SERVINGS_NUM_RE = re.compile(r"(\d+(?:\.\d+)?)")
_TARGET_SERVINGS_RE = re.compile(
    r"\b(?:scale|make|adjust|cook|recipe|for|to)\b[^.!?\n]{0,28}?\b(\d+(?:\.\d+)?)\s*(?:servings?|portions?|people|guests)\b",
    re.IGNORECASE,
)
_EXPLICIT_FACTOR_RE = re.compile(
    r"(?:\bscale\s+(?:by|to)\s+(\d+(?:\.\d+)?)\b|\b(\d+(?:\.\d+)?)\s*[x×](?!\s*\d)(?!\w))",
    re.IGNORECASE,
)
_DOUBLE_RE = re.compile(
    r"\b(?:double|doubling)\s+(?:(?:this|the)\s+(?:recipe|batch|amounts?|ingredients?|quantities)|it|this)\b",
    re.IGNORECASE,
)
_HALVE_RE = re.compile(
    r"\b(?:(?:halve|halving)\s+(?:(?:this|the)\s+(?:recipe|batch|amounts?|ingredients?|quantities)|it|this)|half\s+(?:this|the)\s+recipe|cut\s+(?:this|the\s+recipe)\s+in\s+half)\b",
    re.IGNORECASE,
)
_TRIPLE_RE = re.compile(
    r"\b(?:triple|tripling)\s+(?:(?:this|the)\s+(?:recipe|batch|amounts?|ingredients?|quantities)|it|this)\b",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class ConversionResult:
    value: float
    from_unit: str
    to_unit: str
    ingredient_note: str | None = None


def parse_kitchen_number(raw: str) -> float | None:
    s = raw.strip()
    if not s:
        return None
    if s in _UNICODE_FRACS:
        return _UNICODE_FRACS[s]
    if m := re.fullmatch(r"(\d+)\s*([¼½¾⅓⅔⅛⅜⅝⅞])", s):
        return int(m.group(1)) + _UNICODE_FRACS[m.group(2)]
    if m := re.fullmatch(r"(\d+)\s+(\d+)/(\d+)", s):
        denom = int(m.group(3))
        return int(m.group(1)) + (int(m.group(2)) / denom) if denom > 0 else None
    if m := re.fullmatch(r"(\d+)/(\d+)", s):
        denom = int(m.group(2))
        return int(m.group(1)) / denom if denom > 0 else None
    try:
        val = float(s)
        return val if math.isfinite(val) else None
    except ValueError:
        return None


def format_kitchen_number(val: float, *, allow_fractions: bool = True) -> str:
    if not math.isfinite(val):
        return ""
    if val == 0:
        return "0"
    nearest = int(round(val))
    if nearest != 0 and abs(val - nearest) < 0.015:
        return str(nearest)
    if allow_fractions and 0 < val < 10:
        whole = int(math.floor(val))
        frac = val - whole
        for target, sym in _FRAC_LABELS:
            if abs(frac - target) < 0.03:
                return f"{whole} {sym}" if whole > 0 else sym
    if abs(val) < 0.1:
        return f"{val:.3g}"
    rounded = round(val, 1 if abs(val) >= 10 else 2)
    return f"{rounded:g}"


def normalize_unit(raw: str) -> str | None:
    cleaned = re.sub(r"\s+", " ", raw.strip().lower().rstrip("."))
    return UNIT_ALIASES.get(cleaned)


def lookup_ingredient_density(ingredient: str | None) -> tuple[str, float] | None:
    if not ingredient:
        return None
    norm = re.sub(r"\s+", " ", ingredient.strip().lower())
    for pattern, label, g_per_ml in _DENSITY_PATTERNS:
        if pattern.search(norm):
            return label, g_per_ml
    return None


def convert_temperature(value: float, from_unit: str, to_unit: str) -> ConversionResult | None:
    f_u, t_u = from_unit.lower(), to_unit.lower()
    if f_u not in ("c", "f") or t_u not in ("c", "f"):
        return None
    if f_u == t_u:
        sym = "°C" if f_u == "c" else "°F"
        return ConversionResult(value=value, from_unit=sym, to_unit=sym)
    if f_u == "c":
        return ConversionResult(value=value * 9.0 / 5.0 + 32.0, from_unit="°C", to_unit="°F")
    return ConversionResult(value=(value - 32.0) * 5.0 / 9.0, from_unit="°F", to_unit="°C")


def _convert_with_density(
    amount: float, from_u: str, to_u: str, ingredient: str | None
) -> ConversionResult | None:
    density = lookup_ingredient_density(ingredient)
    if not density:
        return None
    ing_label, g_per_ml = density
    if from_u in VOLUME_TO_ML and to_u in MASS_TO_GRAMS:
        grams = amount * VOLUME_TO_ML[from_u] * g_per_ml
        return ConversionResult(value=grams / MASS_TO_GRAMS[to_u], from_unit=from_u, to_unit=to_u, ingredient_note=ing_label)
    if from_u in MASS_TO_GRAMS and to_u in VOLUME_TO_ML:
        ml = (amount * MASS_TO_GRAMS[from_u]) / g_per_ml
        return ConversionResult(value=ml / VOLUME_TO_ML[to_u], from_unit=from_u, to_unit=to_u, ingredient_note=ing_label)
    return None


def convert_measurement(
    amount: float,
    from_raw: str,
    to_raw: str,
    ingredient: str | None = None,
) -> ConversionResult | None:
    from_u = normalize_unit(from_raw)
    to_u = normalize_unit(to_raw)
    if not from_u or not to_u or not math.isfinite(amount):
        return None
    if from_u in ("c", "f") and to_u in ("c", "f"):
        return convert_temperature(amount, from_u, to_u)
    if amount < 0:
        return None
    if from_u in MASS_TO_GRAMS and to_u in MASS_TO_GRAMS:
        grams = amount * MASS_TO_GRAMS[from_u]
        return ConversionResult(value=grams / MASS_TO_GRAMS[to_u], from_unit=from_u, to_unit=to_u)
    if from_u in VOLUME_TO_ML and to_u in VOLUME_TO_ML:
        ml = amount * VOLUME_TO_ML[from_u]
        return ConversionResult(value=ml / VOLUME_TO_ML[to_u], from_unit=from_u, to_unit=to_u)
    return _convert_with_density(amount, from_u, to_u, ingredient)


def scale_amount_text(raw_amount: str, factor: float) -> str:
    s = raw_amount.strip()
    if not s or not math.isfinite(factor) or factor <= 0:
        return raw_amount
    if m := re.fullmatch(rf"({_NUM_TOKEN})\s*[-–—]\s*({_NUM_TOKEN})", s):
        lo, hi = parse_kitchen_number(m.group(1)), parse_kitchen_number(m.group(2))
        if lo is not None and hi is not None:
            return f"{format_kitchen_number(lo * factor)}–{format_kitchen_number(hi * factor)}"
    num = parse_kitchen_number(s)
    if num is not None:
        return format_kitchen_number(num * factor)
    return raw_amount


def _extract_scale_request(user_text: str, base_servings: float | None) -> tuple[float, str] | None:
    if _DOUBLE_RE.search(user_text):
        return 2.0, "2× (doubled)"
    if _HALVE_RE.search(user_text):
        return 0.5, "0.5× (halved)"
    if _TRIPLE_RE.search(user_text):
        return 3.0, "3× (tripled)"
    if m := _EXPLICIT_FACTOR_RE.search(user_text):
        raw_val = m.group(1) or m.group(2)
        factor = float(raw_val)
        if 0.1 <= factor <= 20.0 and abs(factor - 1.0) > 1e-6:
            return factor, f"{format_kitchen_number(factor, allow_fractions=False)}×"
    if base_servings and base_servings > 0 and (m := _TARGET_SERVINGS_RE.search(user_text)):
        target = float(m.group(1))
        factor = target / base_servings
        if 0.1 <= factor <= 20.0 and abs(factor - 1.0) > 1e-6:
            return factor, f"{format_kitchen_number(target, allow_fractions=False)} servings ({format_kitchen_number(factor, allow_fractions=False)}× from {format_kitchen_number(base_servings, allow_fractions=False)})"
    return None


def _collect_temp_conversion_lines(user_text: str, used_spans: list[tuple[int, int]], seen: set[str]) -> list[str]:
    if not _TEMP_TRIGGER_RE.search(user_text):
        return []
    out: list[str] = []
    for m in _TEMP_RE.finditer(user_text):
        if any(m.start() < end and m.end() > start for start, end in used_spans):
            continue
        unit_tok = (m.group(2) or m.group(3) or m.group(4) or "").lower()
        src = "c" if unit_tok.startswith("c") else "f"
        res = convert_temperature(float(m.group(1)), src, "f" if src == "c" else "c")
        if not res:
            continue
        exact = round(res.value, 1)
        rounded = int(round(res.value / 5.0) * 5)
        line = f"- {m.group(1)}{res.from_unit} = **{exact:g}{res.to_unit}** (oven ~{rounded}{res.to_unit})"
        if line not in seen:
            seen.add(line)
            out.append(line)
    return out


def _collect_conversion_lines(user_text: str) -> list[str]:
    lines: list[str] = []
    seen: set[str] = set()
    used_spans: list[tuple[int, int]] = []
    for m in _CONVERSION_RE.finditer(user_text):
        val = parse_kitchen_number(m.group(1))
        if val is None:
            continue
        used_spans.append(m.span())
        res = convert_measurement(val, m.group(2), m.group(4), m.group(3))
        if not res:
            continue
        use_frac = res.to_unit in ("cup", "tbsp", "tsp")
        formatted = format_kitchen_number(res.value, allow_fractions=use_frac)
        note = f" ({res.ingredient_note} density)" if res.ingredient_note else ""
        line = f"- {m.group(1).strip()} {res.from_unit} = **{formatted} {res.to_unit}**{note}"
        if line not in seen:
            seen.add(line)
            lines.append(line)
    lines.extend(_collect_temp_conversion_lines(user_text, used_spans, seen))
    return lines[:8]


def _collect_scaling_lines(user_text: str, recipe_data: RecipeData) -> list[str]:
    base_servings: float | None = None
    if recipe_data.servings and (sm := _SERVINGS_NUM_RE.search(recipe_data.servings)):
        base_servings = float(sm.group(1))
    req = _extract_scale_request(user_text, base_servings)
    if not req or not recipe_data.ingredients:
        return []
    factor, label = req
    lines = [f"Scaled ingredients for **{label}**:"]
    for ing in recipe_data.ingredients:
        scaled_amt = scale_amount_text(ing.amount, factor) if ing.amount.strip() else ""
        qty = " ".join(p for p in (scaled_amt, ing.unit) if p).strip()
        lines.append(f"- {f'{qty} ' if qty else ''}{ing.item}" + (f" — {ing.notes}" if ing.notes else ""))
    return lines


def compute_verified_kitchen_math(user_text: str, recipe_data: RecipeData | None = None) -> str:
    """Return an exact math prompt block if the user's message asks for conversions or scaling."""
    if not user_text.strip():
        return ""
    sections: list[str] = []
    if conv_lines := _collect_conversion_lines(user_text):
        sections.append("\n".join(conv_lines))
    if recipe_data is not None and (scale_lines := _collect_scaling_lines(user_text, recipe_data)):
        sections.append("\n".join(scale_lines))
    if not sections:
        return ""
    body = "\n\n".join(sections)
    return (
        "\n\n## Verified Kitchen Math (Exact — use these numbers, do not recalculate)\n"
        "Cookerer pre-computed the exact arithmetic below for the user's question:\n"
        f"{body}"
    )
