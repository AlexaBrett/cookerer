from __future__ import annotations

import math
import re
from dataclasses import dataclass

from app.schemas import RecipeData

US_CUP_ML = 236.5882365
METRIC_CUP_ML = 250.0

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
    "metric cup": METRIC_CUP_ML,
    "pt": 473.176473,
    "uk pt": 568.26125,
    "qt": 946.352946,
}

UNIT_DISPLAY_LABELS: dict[str, str] = {
    "fl oz": "US fl oz",
    "cup": "US cup",
    "metric cup": "metric cup",
    "pt": "US pt",
    "uk pt": "UK pt",
    "qt": "US qt",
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
    "fl oz": "fl oz", "fl. oz": "fl oz", "fl.oz": "fl oz", "floz": "fl oz",
    "fluid ounce": "fl oz", "fluid ounces": "fl oz",
    "cup": "cup", "cups": "cup", "c": "cup", "us cup": "cup", "us cups": "cup",
    "metric cup": "metric cup", "metric cups": "metric cup",
    "pt": "pt", "pint": "pt", "pints": "pt", "us pint": "pt", "us pints": "pt",
    "uk pint": "uk pt", "uk pints": "uk pt", "imperial pint": "uk pt", "imperial pints": "uk pt",
    "qt": "qt", "quart": "qt", "quarts": "qt",
    "°c": "c", "celsius": "c", "centigrade": "c",
    "°f": "f", "fahrenheit": "f",
}

# Grams per US cup (236.59 ml) aligned with USDA FoodData Central & King Arthur Baking.
INGREDIENT_GRAMS_PER_CUP: dict[str, tuple[str, float]] = {
    # Flours & starches
    "almond flour": ("almond flour / ground almonds", 96.0),
    "ground almonds": ("almond flour / ground almonds", 96.0),
    "rice flour": ("rice flour", 158.0),
    "chickpea flour": ("gram / chickpea flour", 92.0),
    "gram flour": ("gram / chickpea flour", 92.0),
    "besan": ("gram / chickpea flour", 92.0),
    "semolina": ("semolina", 167.0),
    "whole wheat flour": ("whole wheat flour", 120.0),
    "wholemeal flour": ("wholemeal flour", 120.0),
    "bread flour": ("bread flour", 127.0),
    "strong flour": ("strong bread flour", 127.0),
    "00 flour": ("00 pizza/pasta flour", 120.0),
    "cake flour": ("cake flour", 114.0),
    "self-raising flour": ("self-raising flour", 120.0),
    "self raising flour": ("self-raising flour", 120.0),
    "all-purpose flour": ("all-purpose / plain flour", 120.0),
    "all purpose flour": ("all-purpose / plain flour", 120.0),
    "plain flour": ("all-purpose / plain flour", 120.0),
    "flour": ("all-purpose / plain flour", 120.0),
    "cornstarch": ("cornstarch / cornflour", 128.0),
    "cornflour": ("cornstarch / cornflour", 128.0),
    "cornmeal": ("cornmeal / polenta", 150.0),
    "polenta": ("cornmeal / polenta", 150.0),
    # Sugars & syrups
    "powdered sugar": ("powdered / icing sugar", 120.0),
    "icing sugar": ("powdered / icing sugar", 120.0),
    "confectioners sugar": ("powdered / icing sugar", 120.0),
    "brown sugar": ("packed brown sugar", 213.0),
    "caster sugar": ("caster / granulated sugar", 200.0),
    "granulated sugar": ("granulated sugar", 200.0),
    "white sugar": ("granulated sugar", 200.0),
    "sugar": ("granulated sugar", 200.0),
    "honey": ("honey", 340.0),
    "maple syrup": ("maple syrup", 315.0),
    "golden syrup": ("golden syrup", 336.0),
    # Fats & oils
    "peanut butter": ("peanut butter", 258.0),
    "almond butter": ("almond butter", 250.0),
    "butter": ("butter", 227.0),
    "ghee": ("ghee", 205.0),
    "olive oil": ("olive oil", 216.0),
    "coconut oil": ("coconut oil", 218.0),
    "vegetable oil": ("neutral oil", 218.0),
    "neutral oil": ("neutral oil", 218.0),
    "oil": ("cooking oil", 218.0),
    # Dairy & plant milks
    "whipped cream": ("whipped cream", 120.0),
    "ice cream": ("ice cream", 132.0),
    "cream cheese": ("cream cheese", 232.0),
    "sour cream": ("sour cream", 230.0),
    "crème fraîche": ("crème fraîche", 230.0),
    "creme fraiche": ("crème fraîche", 230.0),
    "coconut cream": ("coconut cream", 240.0),
    "double cream": ("heavy / double cream", 238.0),
    "heavy cream": ("heavy / double cream", 238.0),
    "single cream": ("single cream", 240.0),
    "cream": ("heavy / double cream", 238.0),
    "greek yogurt": ("yoghurt", 245.0),
    "greek yoghurt": ("yoghurt", 245.0),
    "yogurt": ("yoghurt", 245.0),
    "yoghurt": ("yoghurt", 245.0),
    "sweetened condensed milk": ("sweetened condensed milk", 306.0),
    "condensed milk": ("sweetened condensed milk", 306.0),
    "evaporated milk": ("evaporated milk", 252.0),
    "powdered milk": ("dry milk powder", 128.0),
    "milk powder": ("dry milk powder", 128.0),
    "dry milk": ("dry milk powder", 128.0),
    "coconut milk": ("coconut milk", 240.0),
    "buttermilk": ("buttermilk", 245.0),
    "milk": ("milk", 244.0),
    "water": ("water", 237.0),
    "stock": ("stock / broth", 240.0),
    "broth": ("stock / broth", 240.0),
    # Grains, crumbs & pantry
    "cooked rice": ("cooked rice", 158.0),
    "basmati rice": ("uncooked rice", 185.0),
    "risotto rice": ("uncooked risotto rice", 200.0),
    "arborio rice": ("uncooked risotto rice", 200.0),
    "rice": ("uncooked rice", 185.0),
    "rolled oats": ("rolled oats", 90.0),
    "oats": ("rolled oats", 90.0),
    "panko breadcrumbs": ("panko breadcrumbs", 60.0),
    "panko": ("panko breadcrumbs", 60.0),
    "fresh breadcrumbs": ("fresh breadcrumbs", 50.0),
    "breadcrumbs": ("dry breadcrumbs", 108.0),
    "cocoa powder": ("cocoa powder", 85.0),
    "cocoa": ("cocoa powder", 85.0),
    "parmesan": ("grated parmesan", 100.0),
    "tomato paste": ("tomato purée / paste", 262.0),
    "tomato puree": ("tomato purée / paste", 262.0),
    "tomato purée": ("tomato purée / paste", 262.0),
    # Salts & leaveners
    "morton kosher salt": ("Morton kosher salt", 240.0),
    "diamond crystal kosher salt": ("Diamond Crystal kosher salt", 128.0),
    "kosher salt": ("kosher salt (Diamond Crystal; Morton ~240 g/cup)", 128.0),
    "flaky sea salt": ("flaky sea salt", 120.0),
    "flaky salt": ("flaky sea salt", 120.0),
    "maldon salt": ("flaky sea salt", 120.0),
    "sea salt": ("fine sea salt", 270.0),
    "fine salt": ("fine table salt", 288.0),
    "table salt": ("fine table salt", 288.0),
    "salt": ("fine table salt", 288.0),
    "baking powder": ("baking powder", 192.0),
    "baking soda": ("baking soda", 220.0),
}

# Match density keys at the END of the normalized ingredient phrase so modifiers
# like "sugar snap peas" or "butter beans" never match "sugar" or "butter".
_DENSITY_PATTERNS: list[tuple[re.Pattern[str], str, float]] = [
    (re.compile(rf"(?:^|\b){re.escape(key)}$"), label, grams_per_cup / US_CUP_ML)
    for key, (label, grams_per_cup) in sorted(INGREDIENT_GRAMS_PER_CUP.items(), key=lambda kv: len(kv[0]), reverse=True)
]
_TRAILING_STATE_RE = re.compile(
    r"(?:(?:,\s*|\s+)(?:melted|softened|sifted|packed|grated|finely grated|shredded|room temperature|chilled|cold|warm|hot|unsalted|salted|dry|uncooked|raw))+$",
    re.IGNORECASE,
)

_UNICODE_FRACS: dict[str, float] = {
    "¼": 0.25, "½": 0.5, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3,
    "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875,
    "⅕": 0.2, "⅖": 0.4, "⅗": 0.6, "⅘": 0.8, "⅙": 1 / 6, "⅚": 5 / 6,
}
_FRAC_LABELS: list[tuple[float, str]] = [
    (0.125, "1/8"), (0.25, "1/4"), (1 / 3, "1/3"), (0.375, "3/8"),
    (0.5, "1/2"), (0.625, "5/8"), (2 / 3, "2/3"), (0.75, "3/4"), (0.875, "7/8"),
]

_NUM_TOKEN = r"(?:\d+[ \t]+\d+/\d+|\d+-\d+/\d+|\d+/\d+|\d+[ \t]*[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|\d+(?:\.\d+)?)"
_UNIT_PATTERN = (
    r"imperial[ \t]+pints?|uk[ \t]+pints?|us[ \t]+pints?|us[ \t]+cups?|metric[ \t]+cups?|"
    r"fl\.?[ \t]*oz\.?|fluid[ \t]+ounces?|milligrams?|kilograms?|kilos?|grams?|ounces?|pounds?|"
    r"millilit(?:er|re)s?|lit(?:er|re)s?|tablespoons?|teaspoons?|cups?|pints?|quarts?|"
    r"tbsps?\.?|tsps?\.?|tbs\.?|lbs?\.?|oz\.?|kg|mg|ml|gr|g|l|pt|qt|c"
)
_ING_TOKEN = r"[a-z0-9][a-z0-9 \t\-'’%éèêîïàâç]{0,32}?"
_CONVERSION_RE = re.compile(
    rf"(?<!\w)({_NUM_TOKEN})[ \t]*({_UNIT_PATTERN})(?!\w)(?!-)"
    rf"(?:[ \t]+(?:of[ \t]+)?({_ING_TOKEN}))?"
    rf"[ \t]+(?:to|in|into|as)[ \t]+({_UNIT_PATTERN})(?!\w)(?!-)",
    re.IGNORECASE,
)
_REVERSED_CONVERSION_RE = re.compile(
    rf"\bhow[ \t]+many[ \t]+({_UNIT_PATTERN})(?!\w)(?!-)[ \t]+(?:are[ \t]+)?(?:in|make)[ \t]+"
    rf"({_NUM_TOKEN})[ \t]*({_UNIT_PATTERN})(?!\w)(?!-)"
    rf"(?:[ \t]+(?:of[ \t]+)?({_ING_TOKEN}))?(?=[?.,!\n]|$)",
    re.IGNORECASE,
)
_TEMP_TRIGGER_RE = re.compile(
    r"(?:°[ \t]*[cf]\b|\b(?:convert|celsius|fahrenheit|centigrade|degrees?|deg)\b|\b(?:in|to)[ \t]+(?:°[ \t]*)?[cf]\b)",
    re.IGNORECASE,
)
_TEMP_RE = re.compile(
    r"(?<![\w°])(?<!°[cf] )(-?\d+(?:\.\d+)?)"
    r"(?:[ \t]*°[ \t]*(c|f)|[ \t]*(?:degrees?|deg\.?)[ \t]*(c|f|celsius|fahrenheit|centigrade)|"
    r"[ \t]+(celsius|fahrenheit|centigrade)|[ \t]*(f)|[ \t]*(c))\b",
    re.IGNORECASE,
)
_SERVINGS_NUM_RE = re.compile(r"(\d+(?:\.\d+)?)")
_TARGET_SERVINGS_RE = re.compile(
    r"\b(?:scale|make|adjust|cook|recipe|for|to)\b[^.!?\n]{0,28}?\b(\d+(?:\.\d+)?)\s*(?:servings?|portions?|people|guests)\b",
    re.IGNORECASE,
)
_FACTOR_TOKEN = r"(?:\d+[ \t]+\d+/\d+|\d+/\d+|\d+(?:\.\d+)?)"
_SCALE_BY_RE = re.compile(
    rf"\bscale\s+(?:(?:this|the\s+recipe|it)\s+)?(?:down\s+|up\s+)?(?:by|to)\s+({_FACTOR_TOKEN})(?![ \t]*(?:servings?|portions?|people|guests)\b)(?!\s*/)",
    re.IGNORECASE,
)
_BATCH_MULT_RE = re.compile(
    rf"(?:\b(?:make|cook|do|scale(?:\s+to)?)\s+(?:a\s+)?({_FACTOR_TOKEN})\s*[x×](?!\s*\d)(?!\w)|"
    rf"(?<![/\w])({_FACTOR_TOKEN})\s*[x×](?!\s*\d)(?!\w)\s+(?:the\s+)?(?:recipe|batch|version|yield|amounts?|ingredients?)\b)",
    re.IGNORECASE,
)
_DOUBLE_RE = re.compile(
    r"\b(?:(?:double|doubling)\s+(?:this|the)\s+(?:recipe|batch|amounts?|ingredients?|quantities)|make\s+a\s+double\s+batch)\b",
    re.IGNORECASE,
)
_HALVE_RE = re.compile(
    r"\b(?:(?:halve|halving)\s+(?:this|the)\s+(?:recipe|batch|amounts?|ingredients?|quantities)|"
    r"(?:make\s+)?half\s+(?:this|the|a)\s+(?:recipe|batch)|"
    r"scale\s+down\s+by\s+half|"
    r"cut\s+(?:this\s+recipe|the\s+recipe|the\s+batch)\s+in\s+half)\b",
    re.IGNORECASE,
)
_TRIPLE_RE = re.compile(
    r"\b(?:(?:triple|tripling)\s+(?:this|the)\s+(?:recipe|batch|amounts?|ingredients?|quantities)|make\s+a\s+triple\s+batch)\b",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class ConversionResult:
    value: float
    from_unit: str
    to_unit: str
    ingredient_note: str | None = None


def _parse_fraction_token(s: str) -> float | None:
    if m := re.fullmatch(r"(\d+)[ \t]*([¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚])", s):
        return int(m.group(1)) + _UNICODE_FRACS[m.group(2)]
    if m := re.fullmatch(r"(\d+)(?:[ \t]+|-)(\d+)/(\d+)", s):
        denom = int(m.group(3))
        return int(m.group(1)) + (int(m.group(2)) / denom) if denom > 0 else None
    if m := re.fullmatch(r"(\d+)/(\d+)", s):
        denom = int(m.group(2))
        return int(m.group(1)) / denom if denom > 0 else None
    return None


def parse_kitchen_number(raw: str) -> float | None:
    s = raw.strip()
    if not s or len(s) > 24 or "_" in s:
        return None
    if s in _UNICODE_FRACS:
        return _UNICODE_FRACS[s]
    try:
        val = _parse_fraction_token(s)
        if val is None and re.fullmatch(r"-?\d+(?:\.\d+)?", s):
            val = float(s)
        return val if val is not None and math.isfinite(val) else None
    except (ValueError, OverflowError):
        return None


def _format_fixed_decimal(val: float, decimals: int) -> str:
    text = f"{val:.{decimals}f}".rstrip("0").rstrip(".")
    return "0" if text in ("", "-0") else text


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
        best_sym, best_err = min(((sym, abs(frac - target)) for target, sym in _FRAC_LABELS), key=lambda p: p[1])
        if best_err < 0.02:
            return f"{whole} {best_sym}" if whole > 0 else best_sym
    if abs(val) < 0.1:
        # 3 significant digits without scientific notation
        exp = math.floor(math.log10(abs(val)))
        decimals = max(2, min(8, 2 - exp))
        return _format_fixed_decimal(val, decimals)
    return _format_fixed_decimal(val, 1 if abs(val) >= 10 else 2)


def normalize_unit(raw: str) -> str | None:
    cleaned = re.sub(r"\s+", " ", raw.strip().lower()).rstrip(".")
    return UNIT_ALIASES.get(cleaned)


def lookup_ingredient_density(ingredient: str | None) -> tuple[str, float] | None:
    if not ingredient:
        return None
    norm = re.sub(r"['’]", "", ingredient.strip().lower())
    norm = re.sub(r"\s+", " ", norm).strip(" ,.")
    norm = _TRAILING_STATE_RE.sub("", norm).strip(" ,.")
    if not norm:
        return None
    for pattern, label, g_per_ml in _DENSITY_PATTERNS:
        if pattern.search(norm):
            return label, g_per_ml
    return None


def convert_temperature(value: float, from_unit: str, to_unit: str) -> ConversionResult | None:
    if not math.isfinite(value):
        return None
    f_u, t_u = from_unit.lower(), to_unit.lower()
    if f_u not in ("c", "f") or t_u not in ("c", "f"):
        return None
    if (f_u == "c" and not (-273.15 <= value <= 2000.0)) or (f_u == "f" and not (-459.67 <= value <= 3632.0)):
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
    if amount < 0 or amount > 1e7:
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
    # Parse hyphenated mixed fractions like "1-1/2" before range detection
    if re.fullmatch(r"\d+-\d+/\d+", s):
        num = parse_kitchen_number(s)
        return format_kitchen_number(num * factor) if num is not None else raw_amount
    if m := re.fullmatch(rf"({_NUM_TOKEN})(?:\s*[-–—]\s*|\s+to\s+)({_NUM_TOKEN})", s, re.IGNORECASE):
        lo, hi = parse_kitchen_number(m.group(1)), parse_kitchen_number(m.group(2))
        if lo is not None and hi is not None and lo >= 0 and hi >= lo:
            return f"{format_kitchen_number(lo * factor)}–{format_kitchen_number(hi * factor)}"
    num = parse_kitchen_number(s)
    if num is not None and num >= 0:
        return format_kitchen_number(num * factor)
    return raw_amount


def _valid_scale_factor(factor: float | None) -> bool:
    return factor is not None and 0.1 <= factor <= 20.0 and abs(factor - 1.0) > 1e-6


def _extract_servings_scale(user_text: str, base_servings: float | None) -> tuple[float, str] | None:
    if not base_servings or base_servings <= 0:
        return None
    m = _TARGET_SERVINGS_RE.search(user_text)
    if not m:
        return None
    target = parse_kitchen_number(m.group(1))
    factor = (target / base_servings) if target and target > 0 else None
    if not _valid_scale_factor(factor) or factor is None or target is None:
        return None
    label = (
        f"{format_kitchen_number(target, allow_fractions=False)} servings "
        f"({format_kitchen_number(factor, allow_fractions=False)}× from "
        f"{format_kitchen_number(base_servings, allow_fractions=False)})"
    )
    return factor, label


def _extract_scale_request(user_text: str, base_servings: float | None) -> tuple[float, str] | None:
    if _DOUBLE_RE.search(user_text):
        return 2.0, "2× (doubled)"
    if _HALVE_RE.search(user_text):
        return 0.5, "0.5× (halved)"
    if _TRIPLE_RE.search(user_text):
        return 3.0, "3× (tripled)"
    # Check target servings BEFORE explicit numeric scale factors ("scale to 6 servings")
    if serv_scale := _extract_servings_scale(user_text, base_servings):
        return serv_scale
    m = _SCALE_BY_RE.search(user_text) or _BATCH_MULT_RE.search(user_text)
    raw_factor = (m.group(1) or (m.group(2) if m.lastindex and m.lastindex >= 2 else None)) if m else None
    factor = parse_kitchen_number(raw_factor) if raw_factor else None
    if _valid_scale_factor(factor) and factor is not None:
        return factor, f"{format_kitchen_number(factor, allow_fractions=False)}×"
    return None


def _display_unit(unit_key: str) -> str:
    return UNIT_DISPLAY_LABELS.get(unit_key, unit_key)


def _format_conversion_line(raw_amt: str, res: ConversionResult) -> str:
    use_frac = res.to_unit in ("cup", "metric cup", "tbsp", "tsp")
    formatted = format_kitchen_number(res.value, allow_fractions=use_frac)
    note = f" ({res.ingredient_note} density)" if res.ingredient_note else ""
    return f"- {raw_amt.strip()} {_display_unit(res.from_unit)} = **{formatted} {_display_unit(res.to_unit)}**{note}"


def _is_oven_temp(value: float, unit: str) -> bool:
    return (100.0 <= value <= 300.0) if unit == "°C" else (212.0 <= value <= 575.0)


def _format_temp_match(m: re.Match[str], user_text: str) -> str | None:
    raw_num = m.group(1)
    if raw_num.startswith("-") and m.start() > 0:
        prefix = user_text[max(0, m.start() - 4):m.start()].lower().strip()
        if prefix.endswith(("°c", "°f")):
            raw_num = raw_num[1:]
    val = parse_kitchen_number(raw_num)
    if val is None or (m.group(6) and 0 < val < 30):
        return None
    unit_tok = next((g for g in m.groups()[1:] if g), "").lower()
    src = "c" if unit_tok.startswith("c") else "f"
    res = convert_temperature(val, src, "f" if src == "c" else "c")
    if not res:
        return None
    exact_text = _format_fixed_decimal(res.value, 1)
    oven_note = f" (oven ~{int(round(res.value / 5.0) * 5)}{res.to_unit})" if _is_oven_temp(res.value, res.to_unit) else ""
    return f"- {raw_num}{res.from_unit} = **{exact_text}{res.to_unit}**{oven_note}"


def _collect_temp_conversion_lines(user_text: str, used_spans: list[tuple[int, int]], seen: set[str]) -> list[str]:
    if not _TEMP_TRIGGER_RE.search(user_text):
        return []
    out: list[str] = []
    for m in _TEMP_RE.finditer(user_text):
        if any(m.start() < end and m.end() > start for start, end in used_spans):
            continue
        line = _format_temp_match(m, user_text)
        if line and line not in seen:
            seen.add(line)
            out.append(line)
    return out


def _collect_conversion_lines(user_text: str) -> list[str]:
    lines: list[str] = []
    seen: set[str] = set()
    used_spans: list[tuple[int, int]] = []
    candidates: list[tuple[tuple[int, int], str, str, str, str | None]] = [
        (m.span(), m.group(1), m.group(2), m.group(4), m.group(3)) for m in _CONVERSION_RE.finditer(user_text)
    ]
    candidates.extend(
        (m.span(), m.group(2), m.group(3), m.group(1), m.group(4)) for m in _REVERSED_CONVERSION_RE.finditer(user_text)
    )
    for span, raw_amt, raw_from, raw_to, raw_ing in candidates:
        val = parse_kitchen_number(raw_amt)
        if val is None:
            continue
        used_spans.append(span)
        res = convert_measurement(val, raw_from, raw_to, raw_ing)
        if not res or res.from_unit == res.to_unit:
            continue
        line = _format_conversion_line(raw_amt, res)
        if line not in seen:
            seen.add(line)
            lines.append(line)
    lines.extend(_collect_temp_conversion_lines(user_text, used_spans, seen))
    return lines[:8]


def _clean_inline(raw: str) -> str:
    return " ".join(raw.split())


def _collect_scaling_lines(user_text: str, recipe_data: RecipeData) -> list[str]:
    base_servings: float | None = None
    if recipe_data.servings and (sm := _SERVINGS_NUM_RE.search(recipe_data.servings)):
        base_servings = parse_kitchen_number(sm.group(1))
    req = _extract_scale_request(user_text, base_servings)
    if not req or not recipe_data.ingredients:
        return []
    factor, label = req
    lines = [f"Scaled ingredients for **{label}**:"]
    for ing in recipe_data.ingredients:
        scaled_amt = _clean_inline(scale_amount_text(ing.amount, factor)) if ing.amount.strip() else ""
        qty = " ".join(p for p in (scaled_amt, _clean_inline(ing.unit)) if p).strip()
        item = _clean_inline(ing.item)
        notes = _clean_inline(ing.notes)
        lines.append(f"- {f'{qty} ' if qty else ''}{item}" + (f" — {notes}" if notes else ""))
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
