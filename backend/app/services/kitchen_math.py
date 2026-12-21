from __future__ import annotations

import bisect
import math
import re
import unicodedata
from dataclasses import dataclass
from decimal import Decimal, ROUND_HALF_UP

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
    "l": "L",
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
    "us fl oz": "fl oz", "fluid ounce": "fl oz", "fluid ounces": "fl oz",
    "cup": "cup", "cups": "cup", "c": "cup", "us cup": "cup", "us cups": "cup",
    "metric cup": "metric cup", "metric cups": "metric cup",
    "pt": "pt", "pint": "pt", "pints": "pt", "us pt": "pt", "us pint": "pt", "us pints": "pt",
    "uk pt": "uk pt", "uk pint": "uk pt", "uk pints": "uk pt", "imperial pint": "uk pt", "imperial pints": "uk pt",
    "qt": "qt", "quart": "qt", "quarts": "qt", "us qt": "qt", "us quart": "qt", "us quarts": "qt",
    "°c": "c", "celsius": "c", "centigrade": "c",
    "°f": "f", "fahrenheit": "f",
}

# Canonical grams per US cup (236.588 ml), aligned with USDA FoodData Central & King Arthur Baking.
# Keys are normalized (lowercase, accents stripped, hyphens->spaces, yoghurt->yogurt, self rising->self raising).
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
    "oat flour": ("oat flour", 92.0),
    "potato flour": ("potato flour", 160.0),
    "self raising flour": ("self-raising flour", 120.0),
    "all purpose flour": ("all-purpose / plain flour", 120.0),
    "plain flour": ("all-purpose / plain flour", 120.0),
    "flour": ("all-purpose / plain flour", 120.0),
    "cornstarch": ("cornstarch / cornflour", 128.0),
    "corn starch": ("cornstarch / cornflour", 128.0),
    "cornflour": ("cornstarch / cornflour", 128.0),
    "corn flour": ("cornstarch / cornflour", 128.0),
    "cornmeal": ("cornmeal / polenta", 150.0),
    "polenta": ("cornmeal / polenta", 150.0),
    # Sugars & syrups
    "powdered sugar": ("powdered / icing sugar", 120.0),
    "sugar powdered": ("powdered / icing sugar", 120.0),
    "icing sugar": ("powdered / icing sugar", 120.0),
    "confectioners sugar": ("powdered / icing sugar", 120.0),
    "confectioner sugar": ("powdered / icing sugar", 120.0),
    "10x sugar": ("powdered / icing sugar", 120.0),
    "10x powdered sugar": ("powdered / icing sugar", 120.0),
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
    "clarified butter": ("ghee / clarified butter", 205.0),
    "butter": ("butter", 227.0),
    "ghee": ("ghee", 205.0),
    "olive oil": ("olive oil", 216.0),
    "coconut oil": ("coconut oil", 218.0),
    "vegetable oil": ("neutral oil", 218.0),
    "neutral oil": ("neutral oil", 218.0),
    "oil": ("cooking oil", 218.0),
    # Dairy & liquids (water uses exact US_CUP_ML so 1 L = 1000 g exactly)
    "whipped cream": ("whipped cream", 120.0),
    "whipped heavy cream": ("whipped cream", 120.0),
    "whipped double cream": ("whipped cream", 120.0),
    "cream whipped": ("whipped cream", 120.0),
    "heavy cream whipped": ("whipped cream", 120.0),
    "double cream whipped": ("whipped cream", 120.0),
    "ice cream": ("ice cream", 132.0),
    "cream cheese": ("cream cheese", 232.0),
    "sour cream": ("sour cream", 230.0),
    "creme fraiche": ("crème fraîche", 230.0),
    "coconut cream": ("coconut cream", 240.0),
    "double cream": ("heavy / double cream", 238.0),
    "heavy cream": ("heavy / double cream", 238.0),
    "heavy whipping cream": ("heavy / double cream", 238.0),
    "whipping cream": ("heavy / double cream", 238.0),
    "single cream": ("single cream", 240.0),
    "cream": ("heavy / double cream", 238.0),
    "greek yogurt": ("yoghurt", 245.0),
    "yogurt": ("yoghurt", 245.0),
    "sweetened condensed milk": ("sweetened condensed milk", 306.0),
    "condensed milk": ("sweetened condensed milk", 306.0),
    "evaporated milk": ("evaporated milk", 252.0),
    "instant nonfat dry milk": ("instant nonfat dry milk", 68.0),
    "instant nonfat milk powder": ("instant nonfat dry milk", 68.0),
    "instant dry milk": ("instant nonfat dry milk", 68.0),
    "instant milk powder": ("instant nonfat dry milk", 68.0),
    "instant powdered milk": ("instant nonfat dry milk", 68.0),
    "nonfat dry milk": ("nonfat dry milk", 120.0),
    "nonfat milk powder": ("nonfat dry milk", 120.0),
    "skim milk powder": ("nonfat dry milk", 120.0),
    "whole milk powder": ("whole dry milk powder", 128.0),
    "instant whole milk powder": ("whole dry milk powder", 128.0),
    "instant whole dry milk": ("whole dry milk powder", 128.0),
    "dry whole milk": ("whole dry milk powder", 128.0),
    "powdered whole milk": ("whole dry milk powder", 128.0),
    "milk dry": ("whole dry milk powder", 128.0),
    "powdered milk": ("whole dry milk powder", 128.0),
    "milk powder": ("whole dry milk powder", 128.0),
    "dry milk": ("whole dry milk powder", 128.0),
    "coconut milk": ("coconut milk", 240.0),
    "buttermilk": ("buttermilk", 245.0),
    "whole milk": ("milk", 244.0),
    "skim milk": ("milk", 244.0),
    "2% milk": ("milk", 244.0),
    "low fat milk": ("milk", 244.0),
    "milk": ("milk", 244.0),
    "water": ("water", US_CUP_ML),
    "hot water": ("water", US_CUP_ML),
    "boiling water": ("water", US_CUP_ML),
    "stock": ("stock / broth", 240.0),
    "chicken stock": ("stock / broth", 240.0),
    "vegetable stock": ("stock / broth", 240.0),
    "beef stock": ("stock / broth", 240.0),
    "broth": ("stock / broth", 240.0),
    "chicken broth": ("stock / broth", 240.0),
    "vegetable broth": ("stock / broth", 240.0),
    "beef broth": ("stock / broth", 240.0),
    # Grains, crumbs & pantry
    "cooked rice": ("cooked rice", 158.0),
    "cooked white rice": ("cooked rice", 158.0),
    "cooked brown rice": ("cooked brown rice", 195.0),
    "cooked basmati rice": ("cooked rice", 158.0),
    "cooked jasmine rice": ("cooked rice", 158.0),
    "cooked long grain rice": ("cooked rice", 158.0),
    "white rice": ("uncooked rice", 185.0),
    "brown rice": ("uncooked rice", 185.0),
    "basmati rice": ("uncooked rice", 185.0),
    "jasmine rice": ("uncooked rice", 185.0),
    "long grain rice": ("uncooked rice", 185.0),
    "risotto rice": ("uncooked risotto rice", 200.0),
    "arborio rice": ("uncooked risotto rice", 200.0),
    "rice": ("uncooked rice", 185.0),
    "steel cut oats": ("steel-cut oats", 156.0),
    "rolled oats": ("rolled oats", 90.0),
    "old fashioned oats": ("rolled oats", 90.0),
    "oats": ("rolled oats", 90.0),
    "panko breadcrumbs": ("panko breadcrumbs", 60.0),
    "panko": ("panko breadcrumbs", 60.0),
    "fresh soft breadcrumbs": ("fresh soft breadcrumbs", 45.0),
    "fresh breadcrumbs": ("fresh soft breadcrumbs", 45.0),
    "breadcrumbs fresh": ("fresh soft breadcrumbs", 45.0),
    "soft breadcrumbs": ("fresh soft breadcrumbs", 45.0),
    "dry breadcrumbs": ("dry breadcrumbs", 108.0),
    "breadcrumbs": ("dry breadcrumbs", 108.0),
    "unsweetened cocoa powder": ("cocoa powder", 85.0),
    "unsweetened cocoa": ("cocoa powder", 85.0),
    "cocoa powder": ("cocoa powder", 85.0),
    "cocoa": ("cocoa powder", 85.0),
    "shredded parmesan": ("shredded parmesan", 80.0),
    "parmesan shredded": ("shredded parmesan", 80.0),
    "parmesan": ("grated parmesan", 100.0),
    "parmigiano reggiano": ("grated parmesan", 100.0),
    "tomato paste": ("tomato purée / paste", 262.0),
    "tomato puree": ("tomato purée / paste", 262.0),
    # Salts & leaveners
    "morton coarse kosher salt": ("Morton kosher salt", 240.0),
    "morton kosher salt": ("Morton kosher salt", 240.0),
    "kosher salt morton": ("Morton kosher salt", 240.0),
    "diamond crystal kosher salt": ("Diamond Crystal kosher salt", 128.0),
    "kosher salt": ("kosher salt (Diamond Crystal; Morton ~240 g/cup)", 128.0),
    "maldon sea salt": ("flaky sea salt", 120.0),
    "maldon flaky sea salt": ("flaky sea salt", 120.0),
    "maldon salt": ("flaky sea salt", 120.0),
    "flaky sea salt": ("flaky sea salt", 120.0),
    "flaky salt": ("flaky sea salt", 120.0),
    "coarse sea salt": ("coarse sea salt", 230.0),
    "coarse salt": ("coarse sea salt", 230.0),
    "fine sea salt": ("fine sea salt", 288.0),
    "sea salt": ("fine sea salt", 288.0),
    "fine salt": ("fine table salt", 288.0),
    "table salt": ("fine table salt", 288.0),
    "salt": ("fine table salt", 288.0),
    "baking powder": ("baking powder", 192.0),
    "baking soda": ("baking soda", 220.0),
    "bicarbonate of soda": ("baking soda", 220.0),
}

# Density-neutral modifiers safe to strip only if the exact phrase is not already in INGREDIENT_GRAMS_PER_CUP.
# Density-changing qualifiers (dry, shredded, whipped, sifted, frozen, cooked, puffed, instant, unsweetened) are excluded.
_SAFE_LEADING_MODS: tuple[str, ...] = (
    "extra virgin", "cold pressed", "room temperature", "lightly packed", "firmly packed",
    "finely grated", "freshly grated", "full fat", "unsalted", "salted", "melted", "softened",
    "packed", "grated", "organic", "raw", "uncooked", "pure", "virgin", "chilled",
    "cold", "warm", "unbleached", "bleached", "plain", "natural", "light", "dark", "fine",
)
_SAFE_TRAILING_MODS: tuple[str, ...] = (
    "room temperature", "lightly packed", "firmly packed", "finely grated", "freshly grated",
    "melted", "softened", "packed", "grated", "chilled", "cold", "warm", "hot",
    "unsalted", "salted", "uncooked", "raw",
)
_INCOMPATIBLE_BASE_MODS: dict[str, frozenset[str]] = {
    "butter": frozenset({"grated", "finely grated", "freshly grated"}),
    "ice cream": frozenset({"melted"}),
    "whipped cream": frozenset({"melted"}),
}
_METRIC_UNITS: frozenset[str] = frozenset({"mg", "g", "kg", "ml", "l"})

_UNICODE_FRACS: dict[str, float] = {
    "¼": 0.25, "½": 0.5, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3,
    "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875,
    "⅕": 0.2, "⅖": 0.4, "⅗": 0.6, "⅘": 0.8, "⅙": 1 / 6, "⅚": 5 / 6,
}
_FRAC_LABELS: list[tuple[float, str]] = [
    (0.125, "1/8"), (0.25, "1/4"), (1 / 3, "1/3"), (0.375, "3/8"),
    (0.5, "1/2"), (0.625, "5/8"), (2 / 3, "2/3"), (0.75, "3/4"), (0.875, "7/8"),
]

# Auto-generated from UNIT_ALIASES (excluding temperature tokens) so aliases and regex never drift.
_NON_TEMP_ALIASES = sorted(
    (k for k, v in UNIT_ALIASES.items() if v not in ("c", "f")),
    key=len,
    reverse=True,
)
_UNIT_PATTERN = "|".join(re.escape(k).replace(r"\ ", r"[ \t]+") + r"\.?" for k in _NON_TEMP_ALIASES)

_NUM_TOKEN = r"(?:\d+[ \t]+\d+/\d+|\d+-\d+/\d+|\d+/\d+|\d+[ \t]*[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|\d+(?:\.\d+)?)"
_ING_WORD = (
    r"(?:00|10x|2%|(?!(?:and|or|to|in|into|as|convert|how|make|add|mix|use|with|from|instead|then|but|if|for)\b)"
    r"[a-z][a-z\-'’éèêîïàâç]*)"
)
_ING_TOKEN = rf"{_ING_WORD}(?:(?:,[ \t]+|[ \t]+){_ING_WORD}){{0,5}}"
_CONVERSION_RE = re.compile(
    rf"(?<![/\w\-–—.])({_NUM_TOKEN})[ \t]*({_UNIT_PATTERN})(?!\w)(?!-)"
    rf"(?:[ \t]+(?:of[ \t]+)?({_ING_TOKEN}))??"
    rf"[ \t]+(?:to|in|into|as)[ \t]+({_UNIT_PATTERN})(?!\w)(?!-)",
    re.IGNORECASE,
)
_REVERSED_CONVERSION_RE = re.compile(
    rf"\bhow[ \t]+many[ \t]+({_UNIT_PATTERN})(?!\w)(?!-)[ \t]+(?:(?:are[ \t]+)?(?:in|make)|is)[ \t]+"
    rf"({_NUM_TOKEN})[ \t]*({_UNIT_PATTERN})(?!\w)(?!-)"
    rf"(?:[ \t]+(?:of[ \t]+)?({_ING_TOKEN}))?(?=[?.!;\n]|$|(?:,[ \t]+|[ \t]+)(?:and|or)[ \t]+how\b)",
    re.IGNORECASE,
)

# Explicit temperature signals (linear-time O(N): captures optional first unit so mixed-unit pairs like "180°C to 350°F" stay accurate).
_TEMP_RANGE_OR_SINGLE_RE = re.compile(
    r"(?<![\w°.])(?<!\d/)(?P<n1>-?\d+(?:\.\d+)?)"
    r"(?:[ \t]*(?:°[ \t]*)?(?:(?P<u1_dash>[cf])[ \t]*)?[-–—][ \t]*(?P<n2_dash>-?\d+(?:\.\d+)?)"
    r"|(?:[ \t]+(?:°[ \t]*)?(?:(?P<u1_sp>[cf])[ \t]+)?|°[ \t]*(?:(?P<u1_deg>[cf])[ \t]+)?|(?P<u1_bare>[cf])[ \t]+)to[ \t]+(?P<n2_to>-?\d+(?:\.\d+)?))?"
    r"(?:[ \t]*°[ \t]*(?P<u2_deg>c|f)|[ \t]*(?:degrees?|deg\.?)[ \t]*(?P<u2_word>c|f|celsius|fahrenheit|centigrade)|"
    r"[ \t]+(?P<u2_full>celsius|fahrenheit|centigrade)|"
    r"[ \t]*(?P<u2_bare>c|f)(?=[ \t]+(?:to|in|into)[ \t]+(?:°[ \t]*)?(?P<u2_target>c|f|celsius|fahrenheit)\b))\b",
    re.IGNORECASE,
)

_SERVINGS_NUM_RE = re.compile(r"(\d+(?:\.\d+)?)")
_FACTOR_TOKEN = r"(?:\d+[ \t]+\d+/\d+|\d+-\d+/\d+|\d+/\d+|\d+(?:\.\d+)?)"
_TARGET_SERVINGS_RE = re.compile(
    r"\b(?:scale|adjust|convert|resize|adapt|change|make\s+(?:this|the\s+recipe|it)|(?:this\s+)?recipe\s+(?:for|to))\b"
    r"(?:[ \t]+(?:(?:(?:this|the|my)[ \t]+)?recipe|this|it))?"
    r"(?:[ \t]+(?:down|up))?"
    rf"(?:[ \t]+from[ \t]+{_FACTOR_TOKEN}(?:[ \t]+(?:servings?|portions?|people|guests))?)?"
    rf"[^.!?\n]{{0,24}}?(?<![/\w\-–—.])({_FACTOR_TOKEN})(?![/\d.])\s*(?:servings?|portions?|people|guests)\b",
    re.IGNORECASE,
)
_SCALE_BY_RE = re.compile(
    r"\bscale[ \t]+(?:(?:(?:this|the)[ \t]+recipe|this|it)[ \t]+)?(?:(?P<dir>down|up)[ \t]+)?(?P<prep>by|to)[ \t]+"
    rf"(?P<factor>{_FACTOR_TOKEN})(?![\d/%]|\.\d)"
    r"(?:[ \t]*(?P<mult>[x×](?!\w)|times\b)|(?=$|[.,!?;:\n)]|[ \t]+(?:and|or|for|please|then|so|but|if|before|after|when|while|with|instead|right|now)\b))",
    re.IGNORECASE,
)
_BATCH_MULT_RE = re.compile(
    rf"(?:\b(?:make|cook|do|scale(?:\s+to)?)\s+(?:a\s+)?({_FACTOR_TOKEN})\s*[x×](?!\s*\d)(?!\w)"
    r"(?:(?=$|[.,!?;:\n)])|[ \t]+(?:(?:the|this)[ \t]+)?(?:recipe|batch|version|yield|amounts?|ingredients?)\b)|"
    rf"(?<![/\w\-–—.])({_FACTOR_TOKEN})\s*[x×](?!\s*\d)(?!\w)\s+(?:(?:the|this)\s+)?(?:recipe|batch|version|yield|amounts?|ingredients?)\b)",
    re.IGNORECASE,
)
_NAMED_SCALE_RE = re.compile(
    r"\b(?P<double>(?:double|doubling)\s+(?:this|the)\s+(?:recipe|batch|amounts?|ingredients?|quantities)|make\s+a\s+double\s+batch)"
    r"|\b(?P<halve>(?:halve|halving)\s+(?:this|the)\s+(?:recipe|batch|amounts?|ingredients?|quantities)|(?:make\s+)?half\s+(?:this|the|a)\s+(?:recipe|batch)|scale\s+down\s+by\s+half|cut\s+(?:this\s+recipe|the\s+recipe|the\s+batch)\s+in\s+half)"
    r"|\b(?P<triple>(?:triple|tripling)\s+(?:this|the)\s+(?:recipe|batch|amounts?|ingredients?|quantities)|make\s+a\s+triple\s+batch)\b",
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


def _round_half_up(val: float, decimals: int = 0) -> Decimal:
    q = Decimal(1) if decimals == 0 else Decimal(10) ** -decimals
    return Decimal(str(val)).quantize(q, rounding=ROUND_HALF_UP)


def _format_fixed_decimal(val: float, decimals: int) -> str:
    text = format(_round_half_up(val, decimals), "f")
    if decimals > 0:
        text = text.rstrip("0").rstrip(".")
    return "0" if text in ("", "-0") else text


def format_kitchen_number(val: float, *, allow_fractions: bool = True) -> str:
    if not math.isfinite(val):
        return ""
    if val == 0:
        return "0"
    nearest = int(_round_half_up(val, 0))
    if nearest != 0 and abs(val - nearest) < 0.015:
        return str(nearest)
    if allow_fractions and 0 < val < 10:
        whole = int(math.floor(val))
        frac = val - whole
        best_sym, best_err = min(((sym, abs(frac - target)) for target, sym in _FRAC_LABELS), key=lambda p: p[1])
        if best_err < min(0.02, val * 0.05):
            return f"{whole} {best_sym}" if whole > 0 else best_sym
    if abs(val) < 0.1:
        exp = math.floor(math.log10(abs(val)))
        decimals = max(2, min(8, 2 - exp))
        return _format_fixed_decimal(val, decimals)
    return _format_fixed_decimal(val, 1 if abs(val) >= 10 else 2)


def normalize_unit(raw: str) -> str | None:
    cleaned = re.sub(r"\s+", " ", raw.strip().lower()).rstrip(".")
    return UNIT_ALIASES.get(cleaned)


def _normalize_ingredient_name(ingredient: str) -> str:
    raw = ingredient.strip()
    if not raw or len(raw) > 80:
        return ""
    decomposed = unicodedata.normalize("NFKD", raw.lower())
    ascii_text = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    norm = re.sub(r"['’]s\b", "", ascii_text)
    norm = re.sub(r"['’]", "", norm).replace("-", " ")
    norm = re.sub(r"[,\s]+", " ", norm).strip(" .")
    return norm.replace("yoghurt", "yogurt").replace("self rising", "self raising").replace("skimmed", "skim")


def _strip_one_safe_modifier(norm: str) -> tuple[str, str] | None:
    for mod in _SAFE_TRAILING_MODS:
        suffix = f" {mod}"
        if norm.endswith(suffix):
            return norm[: -len(suffix)].strip(), mod
    for mod in _SAFE_LEADING_MODS:
        prefix = f"{mod} "
        if norm.startswith(prefix):
            return norm[len(prefix) :].strip(), mod
    return None


def lookup_ingredient_density(ingredient: str | None) -> tuple[str, float] | None:
    if not ingredient:
        return None
    norm = _normalize_ingredient_name(ingredient)
    stripped_mods: set[str] = set()
    for _ in range(5):
        if not norm:
            return None
        if entry := INGREDIENT_GRAMS_PER_CUP.get(norm):
            blocked = _INCOMPATIBLE_BASE_MODS.get(entry[0])
            if blocked and (stripped_mods & blocked):
                return None
            return entry[0], entry[1] / US_CUP_ML
        res = _strip_one_safe_modifier(norm)
        if not res:
            return None
        norm, mod = res
        stripped_mods.add(mod)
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


def _convert_with_density(amount: float, from_u: str, to_u: str, ingredient: str | None) -> ConversionResult | None:
    density = lookup_ingredient_density(ingredient)
    if not density:
        return None
    ing_label, g_per_ml = density
    if from_u in VOLUME_TO_ML and to_u in MASS_TO_GRAMS:
        grams = amount * VOLUME_TO_ML[from_u] * g_per_ml
        return ConversionResult(value=grams / MASS_TO_GRAMS[to_u], from_unit=from_u, to_unit=to_u, ingredient_note=ing_label)
    if from_u in MASS_TO_GRAMS and to_u in VOLUME_TO_ML:
        val = (amount * MASS_TO_GRAMS[from_u]) / (g_per_ml * VOLUME_TO_ML[to_u])
        return ConversionResult(value=val, from_unit=from_u, to_unit=to_u, ingredient_note=ing_label)
    return None


def convert_measurement(amount: float, from_raw: str, to_raw: str, ingredient: str | None = None) -> ConversionResult | None:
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


def scale_amount_text(raw_amount: str, factor: float, unit: str = "") -> str:
    s = raw_amount.strip()
    if not s or not math.isfinite(factor) or factor <= 0:
        return raw_amount
    allow_fracs = normalize_unit(unit) not in _METRIC_UNITS
    if re.fullmatch(r"\d+-\d+/\d+", s):
        num = parse_kitchen_number(s)
        return format_kitchen_number(num * factor, allow_fractions=allow_fracs) if num is not None else raw_amount
    if m := re.fullmatch(rf"({_NUM_TOKEN})(?:\s*[-–—]\s*|\s+to\s+)({_NUM_TOKEN})", s, re.IGNORECASE):
        lo, hi = parse_kitchen_number(m.group(1)), parse_kitchen_number(m.group(2))
        if lo is not None and hi is not None and lo >= 0 and hi >= lo:
            lo_str = format_kitchen_number(lo * factor, allow_fractions=allow_fracs)
            hi_str = format_kitchen_number(hi * factor, allow_fractions=allow_fracs)
            return f"{lo_str}–{hi_str}"
    num = parse_kitchen_number(s)
    if num is not None and num >= 0:
        return format_kitchen_number(num * factor, allow_fractions=allow_fracs)
    return raw_amount


def _valid_scale_factor(factor: float | None) -> bool:
    return factor is not None and (0.1 - 1e-9) <= factor <= (20.0 + 1e-9) and abs(factor - 1.0) > 1e-6


_MIXED_NEG_CONT_RE = re.compile(r"[-–—][ \t]*\d+[ \t]+$")
_RANGE_LEFT_NUM = r"(?:\d+(?:\.\d+|/\d+)?|\d*[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚])"
_SPACED_RANGE_CONT_RE = re.compile(
    rf"(?:(?P<prev>[a-z]+)[ \t]+)?(?<![\w/]){_RANGE_LEFT_NUM}[ \t]+(?P<sep>[-–—]|to)[ \t]+$",
    re.IGNORECASE,
)
_PROSE_LABEL_PREFIX_RE = re.compile(r"(?:\b(?:step|part|bowl|stage|batch|tray|pan|tin|layer)[ \t]+|#)$", re.IGNORECASE)
_FROM_PREFIX_RE = re.compile(r"\bfrom[ \t]+$", re.IGNORECASE)


def _is_range_or_neg_continuation(text: str, num_start: int) -> bool:
    """Reject trailing numbers orphaned from a dashed/spaced/word range or negative mixed number (O(1) bounded window)."""
    prefix = text[max(0, num_start - 48) : num_start]
    if _MIXED_NEG_CONT_RE.search(prefix):
        return True
    if m := _SPACED_RANGE_CONT_RE.search(prefix):
        prev = (m.group("prev") or "").lower()
        if m.group("sep").lower() == "to":
            return prev != "from"
        return prev not in ("step", "part", "bowl", "stage")
    return False


def _extract_servings_scale(user_text: str, base_servings: float | None) -> tuple[float, str] | None:
    if not base_servings or base_servings <= 0:
        return None
    for m in _TARGET_SERVINGS_RE.finditer(user_text):
        num_start = m.start(1)
        if _FROM_PREFIX_RE.search(user_text[max(0, num_start - 16) : num_start]):
            continue
        if _is_range_or_neg_continuation(user_text, num_start):
            continue
        target = parse_kitchen_number(m.group(1))
        factor = (target / base_servings) if target and target > 0 else None
        if _valid_scale_factor(factor) and factor is not None and target is not None:
            return factor, (
                f"{format_kitchen_number(target, allow_fractions=False)} servings "
                f"({format_kitchen_number(factor, allow_fractions=False)}× from "
                f"{format_kitchen_number(base_servings, allow_fractions=False)})"
            )
    return None


def _scale_by_match_valid(m: re.Match[str], factor: float) -> bool:
    direction = (m.group("dir") or "").lower()
    if (direction == "down" and factor >= 1.0) or (direction == "up" and factor <= 1.0):
        return False
    return not (m.group("prep").lower() == "to" and factor >= 1.0 and not m.group("mult"))


def _extract_scale_by(user_text: str) -> float | None:
    if m := _SCALE_BY_RE.search(user_text):
        factor = parse_kitchen_number(m.group("factor"))
        return factor if factor is not None and _valid_scale_factor(factor) and _scale_by_match_valid(m, factor) else None
    if m := _BATCH_MULT_RE.search(user_text):
        num_idx = 1 if m.group(1) else 2
        if _is_range_or_neg_continuation(user_text, m.start(num_idx)):
            return None
        factor = parse_kitchen_number(m.group(num_idx))
        return factor if _valid_scale_factor(factor) else None
    return None


def _extract_scale_request(user_text: str, base_servings: float | None) -> tuple[float, str] | None:
    if nm := _NAMED_SCALE_RE.search(user_text):
        if nm.group("double"):
            return 2.0, "2× (doubled)"
        if nm.group("halve"):
            return 0.5, "0.5× (halved)"
        return 3.0, "3× (tripled)"
    if serv_scale := _extract_servings_scale(user_text, base_servings):
        return serv_scale
    if (factor := _extract_scale_by(user_text)) is not None:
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
    return (110.0 <= value <= 300.0) if unit == "°C" else (225.0 <= value <= 572.0)


def _format_single_temp(raw_num: str, src: str) -> str | None:
    val = parse_kitchen_number(raw_num)
    if val is None:
        return None
    res = convert_temperature(val, src, "f" if src == "c" else "c")
    if not res:
        return None
    exact_text = _format_fixed_decimal(res.value, 1)
    oven_val = int(_round_half_up(res.value / 5.0, 0)) * 5
    oven_note = f" (oven ~{oven_val}{res.to_unit})" if _is_oven_temp(res.value, res.to_unit) else ""
    return f"- {raw_num}{res.from_unit} = **{exact_text}{res.to_unit}**{oven_note}"


def _first_group(m: re.Match[str], keys: tuple[str, ...]) -> str:
    return next((m.group(k) for k in keys if m.group(k)), "").lower()


def _extract_temp_pairs(m: re.Match[str], user_text: str) -> list[tuple[str, str]]:
    u2_tok = _first_group(m, ("u2_deg", "u2_word", "u2_full", "u2_bare"))
    src2 = "c" if u2_tok.startswith("c") else "f"
    target = (m.group("u2_target") or "").lower()
    if m.group("u2_bare") and target.startswith(src2):
        return []
    u1_tok = _first_group(m, ("u1_dash", "u1_sp", "u1_deg", "u1_bare"))
    second = m.group("n2_dash") or m.group("n2_to")
    if second and not u1_tok:
        n1_start = m.start("n1")
        if _PROSE_LABEL_PREFIX_RE.search(user_text[max(0, n1_start - 16) : n1_start]):
            return [(second, src2)]
    return [(m.group("n1"), u1_tok or src2), *(([(second, src2)]) if second else [])]


def _merge_spans(spans: list[tuple[int, int]]) -> tuple[list[int], list[int]]:
    if not spans:
        return [], []
    merged: list[list[int]] = []
    for start, end in sorted(spans):
        if merged and start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    return [s for s, _ in merged], [e for _, e in merged]


def _overlaps_merged(start: int, end: int, starts: list[int], ends: list[int]) -> bool:
    idx = bisect.bisect_left(ends, start + 1)
    return idx < len(starts) and starts[idx] < end


def _collect_temp_conversion_lines(user_text: str, used_spans: list[tuple[int, int]], seen: set[str], limit: int) -> list[str]:
    out: list[str] = []
    starts, ends = _merge_spans(used_spans)
    for m in _TEMP_RANGE_OR_SINGLE_RE.finditer(user_text):
        if len(out) >= limit:
            break
        if starts and _overlaps_merged(m.start(), m.end(), starts, ends):
            continue
        for raw_num, src in _extract_temp_pairs(m, user_text):
            line = _format_single_temp(raw_num, src)
            if line and line not in seen:
                seen.add(line)
                out.append(line)
                if len(out) >= limit:
                    break
    return out


def _iter_conversion_candidates(user_text: str):
    for m in _CONVERSION_RE.finditer(user_text):
        if not _is_range_or_neg_continuation(user_text, m.start(1)):
            yield m.span(), m.group(1), m.group(2), m.group(4), m.group(3)
    for m in _REVERSED_CONVERSION_RE.finditer(user_text):
        yield m.span(), m.group(2), m.group(3), m.group(1), m.group(4)


def _collect_conversion_lines(user_text: str) -> list[str]:
    lines: list[str] = []
    seen: set[str] = set()
    used_spans: list[tuple[int, int]] = []
    for span, raw_amt, raw_from, raw_to, raw_ing in _iter_conversion_candidates(user_text):
        if len(lines) >= 8:
            break
        val = parse_kitchen_number(raw_amt)
        if val is None:
            continue
        res = convert_measurement(val, raw_from, raw_to, raw_ing)
        if not res or res.from_unit == res.to_unit:
            continue
        used_spans.append(span)
        line = _format_conversion_line(raw_amt, res)
        if line not in seen:
            seen.add(line)
            lines.append(line)
    if len(lines) < 8:
        lines.extend(_collect_temp_conversion_lines(user_text, used_spans, seen, 8 - len(lines)))
    return lines[:8]


def _clean_inline(raw: str) -> str:
    return " ".join(raw.split())


_LIVE_SCALE_EPS = 1e-4 - 1e-12
_THOUSANDS_COMMA_RE = re.compile(r"(?<![\d.,])\d{1,3}(?:,\d{3})+(?=\.\d+|(?![\d,]))")
_LEADING_DOT_RE = re.compile(r"(^|[\s\-–—]|to)\.(\d+)", re.IGNORECASE)
_INLINE_NOTE_UNITS = (
    r"milligrams?|kilograms?|kilos?|grams?|mg|kg|gr|g|"
    r"fluid[ \t]+ounces?|fl\.?[ \t]*oz|ounces?|oz|pounds?|lbs?|"
    r"millilitres?|milliliters?|ml|litres?|liters?|L|"
    r"tablespoons?|tbsps?|tbs|teaspoons?|tsps?|cups?|pints?|pts?|quarts?|qts?"
)
_INLINE_NOTE_NUM = rf"(?:\d{{1,3}}(?:,\d{{3}})+(?:\.\d+)?|{_NUM_TOKEN}|\.\d+)"
_INLINE_NOTE_RE = re.compile(
    rf"(?<![\w.,-])(?<!\d/)({_INLINE_NOTE_NUM})(?:([ \t]*(?:[-–—]|to)[ \t]*)({_INLINE_NOTE_NUM}))?([ \t]*)({_INLINE_NOTE_UNITS})\.?(?!\w)(?![-–—][a-zA-Z])",
    re.IGNORECASE,
)
_NOTE_SKIP_PREFIX_RE = re.compile(r"\b(?:per|every)\s+$", re.IGNORECASE)
_RATE_TIME_UNIT_RE = re.compile(r"^(?:[\d¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚.,\s]+)(?:sec(?:onds?)?|min(?:utes?)?|hrs?|hours?|days?)\b", re.IGNORECASE)
_NOTE_SKIP_DIRECT_SUFFIX_RE = re.compile(
    r"^\s*(?:at\s+a\s+time|each|apart)\b|"
    r"^[ \t]*/[ \t]*[a-z]|"
    r"^\s+(?:(?:loaf|cake|springform|bundt|muffin|pie|tart|roasting|baking)\s+)?(?:tin|pan|dish|pot|jug|jar|bowl|tray|mold|mould|casserole|skillet|dutch\s+oven)\b",
    re.IGNORECASE,
)
_NOTE_SKIP_RATE_SUFFIX_RE = re.compile(
    r"^\s+(?:[a-z][a-z'-]*\s+){0,4}(?:per|(?:for\s+)?every)\s+((?:[\d¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|\.\d)[^\n,;.]{0,24}|(?:servings?|portions?|person|people|guests?|loaves?|loaf|batch(?:es)?|cakes?|pans?|tins?|sheets?|pies?|trays?|fluid\s+ounces?|fl\.?\s*oz|milligrams?|kilograms?|kilos?|grams?|kg|gr|g|pounds?|lbs?|ounces?|oz|millilitres?|milliliters?|litres?|liters?|l|ml|tablespoons?|tbsps?|teaspoons?|tsps?|cups?|pints?|pts?|quarts?|qts?)\b)",
    re.IGNORECASE,
)
_NOTE_SLASH_UNIT_RE = re.compile(
    rf"([ \t]*/[ \t]*)({_INLINE_NOTE_NUM})(?:([ \t]*(?:[-–—]|to)[ \t]*)({_INLINE_NOTE_NUM}))?([ \t]*)({_INLINE_NOTE_UNITS})\.?(?!\w)(?![-–—][a-zA-Z])",
    re.IGNORECASE,
)
_NOTE_PAREN_UNIT_RE = re.compile(
    rf"([ \t]*\([ \t]*)({_INLINE_NOTE_NUM})(?:([ \t]*(?:[-–—]|to)[ \t]*)({_INLINE_NOTE_NUM}))?([ \t]*)({_INLINE_NOTE_UNITS})\.?([ \t]*\))",
    re.IGNORECASE,
)
_NOTE_DUAL_UNIT_RE = re.compile(
    rf"([ \t]*(?:[-–—]|to)[ \t]*)({_INLINE_NOTE_NUM})([ \t]*)({_INLINE_NOTE_UNITS})\.?(?!\w)(?![-–—][a-zA-Z])",
    re.IGNORECASE,
)
_SERVINGS_DIM_PREFIX_RE = re.compile(r"\d[ \t]*[x×][ \t]*$", re.IGNORECASE)
_SERVINGS_YIELD_RE = re.compile(
    rf"(?<![\w.,-])(?<!\d/)({_INLINE_NOTE_NUM})(?:([ \t]*(?:[-–—]|to)[ \t]*)({_INLINE_NOTE_NUM}))?(?!\w)(?![.,]\d)(?!%)(?:([ \t]+)(servings?|portions?)\b)?",
    re.IGNORECASE,
)
_SERVINGS_NON_YIELD_RE = re.compile(
    r"^(?:[ \t]*(?:(?:milligrams?|kilograms?|kilos?|grams?|mg|g|gr|kg|fluid[ \t]+ounces?|fl\.?[ \t]*oz|ounces?|oz|pounds?|lbs?|millilitres?|milliliters?|ml|litres?|liters?|L|cups?|tablespoons?|tbsps?|tbs|teaspoons?|tsps?|pints?|pts?|quarts?|qts?|cm|mm|in(?:ch(?:es)?)?|deg(?:rees?)?|min(?:utes?)?|hrs?|hours?)\b|°(?:[cf]\b)?|[\"”″]|[x×][ \t]*\d)|[-–—][a-zA-Z])",
    re.IGNORECASE,
)


def _format_live_factor(factor: float) -> str:
    base = format_kitchen_number(factor, allow_fractions=False)
    if abs(factor - 1.0) >= _LIVE_SCALE_EPS and base == "1":
        exact = _format_fixed_decimal(factor, 3)
        return f"{_format_fixed_decimal(factor, 4) if exact == '1' else exact}×"
    return f"{base}×"


def _normalize_scale_amount(raw: str) -> str:
    cleaned = _THOUSANDS_COMMA_RE.sub(lambda m: m.group(0).replace(",", ""), raw.strip())
    return _LEADING_DOT_RE.sub(r"\g<1>0.\2", cleaned)


def _scale_clean_amount(raw: str, factor: float, unit: str = "") -> str:
    trimmed = raw.strip()
    norm = _normalize_scale_amount(trimmed)
    scaled = scale_amount_text(norm, factor, unit)
    return trimmed if scaled == norm else scaled


def _parse_num_clean(raw: str) -> float | None:
    return parse_kitchen_number(_normalize_scale_amount(raw))


def _scale_note_unit_dim(raw_unit: str) -> str:
    u = normalize_unit(raw_unit)
    return "mass" if u in MASS_TO_GRAMS else "volume"


def _format_note_seg(
    left_amt: str, sep: str, right_amt: str | None, sp: str, raw_u: str, dot: str, factor: float
) -> str:
    a_scaled = _scale_clean_amount(left_amt, factor, raw_u)
    amt_str = (
        f"{a_scaled}{' to ' if 'to' in sep.lower() else '–'}{_scale_clean_amount(right_amt, factor, raw_u)}"
        if right_amt
        else a_scaled
    )
    return f"{amt_str}{sp}{raw_u}{dot}"


def _match_note_slash_chain(
    text: str, end: int, raw_u: str, first_blocked: bool, factor: float
) -> tuple[int, str, bool] | None:
    cursor = end
    suffix_parts: list[str] = []
    block_both = first_blocked
    matched_any = False
    for _ in range(4):
        m = _NOTE_SLASH_UNIT_RE.match(text, cursor)
        if not m:
            break
        matched_any = True
        sep, amt_a, r_sep, amt_b, sp, u2 = m.groups()
        cursor = m.end()
        if u2 in ("l", "G") or _scale_note_unit_dim(raw_u) != _scale_note_unit_dim(u2):
            block_both = True
        elif not block_both:
            dot = "." if m.group(0).endswith(".") else ""
            suffix_parts.append(f"{sep}{_format_note_seg(amt_a, r_sep or '', amt_b, sp, u2, dot, factor)}")
    if not matched_any:
        return None
    return cursor, ("" if block_both else "".join(suffix_parts)), block_both


def _match_note_pair(
    text: str, end: int, raw_u: str, has_range: bool, factor: float
) -> tuple[int, str, bool] | None:
    if slash := _match_note_slash_chain(text, end, raw_u, False, factor):
        return slash
    if paren := _NOTE_PAREN_UNIT_RE.match(text, end):
        open_p, amt_a, r_sep, amt_b, sp, u2, close_p = paren.groups()
        if u2 not in ("l", "G"):
            dot = "." if paren.group(0)[: -len(close_p)].endswith(".") else ""
            seg = _format_note_seg(amt_a, r_sep or "", amt_b, sp, u2, dot, factor)
            return paren.end(), f"{open_p}{seg}{close_p}", False
    if has_range:
        return None
    if dual := _NOTE_DUAL_UNIT_RE.match(text, end):
        sep, amt2, sp2, u2 = dual.groups()
        if u2 not in ("l", "G") and _scale_note_unit_dim(raw_u) == _scale_note_unit_dim(u2):
            dot2 = "." if dual.group(0).endswith(".") else ""
            return dual.end(), f"{sep}{_format_note_seg(amt2, '', None, sp2, u2, dot2, factor)}", False
    return None


def _note_has_skip_suffix(after: str) -> bool:
    if _NOTE_SKIP_DIRECT_SUFFIX_RE.search(after):
        return True
    if m := _NOTE_SKIP_RATE_SUFFIX_RE.search(after):
        return not _RATE_TIME_UNIT_RE.search(m.group(1))
    return False


def _drop_note_range_left(prefix: str, raw_a: str, raw_b: str) -> bool:
    if _PROSE_LABEL_PREFIX_RE.search(prefix):
        return True
    num_a, num_b = _parse_num_clean(raw_a), _parse_num_clean(raw_b)
    return num_a is not None and num_b is not None and num_b < num_a


def _resolve_note_match(text: str, m: re.Match[str]):
    m_start, end = m.span()
    raw_a, sep, raw_b, sp, raw_u = m.groups()
    prefix = text[max(0, m_start - 16) : m_start]
    drop_left = bool(raw_b and _drop_note_range_left(prefix, raw_a, raw_b))
    start = m_start + len(raw_a) + len(sep) if drop_left else m_start
    left_amt, right_amt = (raw_b, None) if drop_left else (raw_a, raw_b)
    return start, end, left_amt, right_amt, sep or "", sp, raw_u


def _scale_inline_note_measurements(text: str, factor: float) -> str:
    if not text or abs(factor - 1.0) < _LIVE_SCALE_EPS:
        return text
    out: list[str] = []
    pos = 0
    for m in _INLINE_NOTE_RE.finditer(text):
        m_start, end = m.span()
        if m_start < pos:
            continue
        if m.group(5) in ("l", "G"):
            if blocked := _match_note_slash_chain(text, end, m.group(5), True, factor):
                out.append(text[pos : blocked[0]])
                pos = blocked[0]
            continue
        start, end, left_amt, right_amt, sep, sp, raw_u = _resolve_note_match(text, m)
        pair = _match_note_pair(text, end, raw_u, right_amt is not None, factor)
        final_end = pair[0] if pair else end
        check_prefix = text[max(0, start - 16) : start]
        if (pair and pair[2]) or _NOTE_SKIP_PREFIX_RE.search(check_prefix) or _note_has_skip_suffix(text[final_end : final_end + 56]):
            out.append(text[pos:final_end])
            pos = final_end
            continue
        dot = "." if m.group(0).endswith(".") else ""
        rep = _format_note_seg(left_amt, sep, right_amt, sp, raw_u, dot, factor) + (pair[1] if pair else "")
        out.append(text[pos:start] + rep)
        pos = final_end
    out.append(text[pos:])
    return "".join(out)


def _match_word_case(source: str, target: str) -> str:
    if source.isupper():
        return target.upper()
    if source and source[0].isupper():
        return target[0].upper() + target[1:]
    return target


def _inflect_yield_word(word: str, displayed_upper: str) -> str:
    upper = _parse_num_clean(displayed_upper)
    plural = upper is None or upper == 0 or upper > 1.0 + 1e-6
    w_low = word.lower()
    base = ("servings" if plural else "serving") if w_low in ("serving", "servings") else ("portions" if plural else "portion")
    return _match_word_case(word, base)


def _is_inside_parens(text: str, index: int) -> bool:
    depth = 0
    for ch in text[:index]:
        if ch == "(":
            depth += 1
        elif ch == ")" and depth > 0:
            depth -= 1
    return depth > 0


def _fallback_single_servings(clean: str, start: int, raw_a: str, num_a: float):
    a_end = start + len(raw_a)
    if _SERVINGS_NON_YIELD_RE.search(clean[a_end : a_end + 24]):
        return None
    return (_is_inside_parens(clean, start), start, a_end, num_a, None, "", "", "")


def _build_servings_candidate(m: re.Match[str], clean: str) -> tuple[bool, int, int, float, float | None, str, str, str] | None:
    start, end = m.span()
    if _SERVINGS_DIM_PREFIX_RE.search(clean[max(0, start - 16) : start]):
        return None
    raw_a, sep, raw_b, word_sp, word = m.groups()
    num_a = _parse_num_clean(raw_a)
    if num_a is None or num_a <= 0:
        return None
    end_skip = not word and bool(_SERVINGS_NON_YIELD_RE.search(clean[end : end + 24]))
    if raw_b:
        num_b = _parse_num_clean(raw_b)
        if not end_skip and num_b is not None and num_b >= num_a:
            return (_is_inside_parens(clean, start), start, end, num_a, num_b, sep or "", word_sp or "", word or "")
        return _fallback_single_servings(clean, start, raw_a, num_a)
    if end_skip:
        return None
    return (_is_inside_parens(clean, start), start, end, num_a, None, "", word_sp or "", word or "")


def _find_primary_servings_candidate(servings: str):
    clean = _clean_inline(servings)
    if not clean or len(clean) > 500:
        return clean, None
    candidates = [c for m in _SERVINGS_YIELD_RE.finditer(clean) if (c := _build_servings_candidate(m, clean))]
    if not candidates:
        return clean, None
    return clean, next((c for c in candidates if not c[0]), candidates[0])


def _extract_primary_servings(servings: str | None) -> float | None:
    if not servings:
        return None
    _, chosen = _find_primary_servings_candidate(servings)
    return chosen[3] if chosen else None


def _scale_servings_label(servings: str, factor: float) -> str:
    clean, chosen = _find_primary_servings_candidate(servings)
    if not chosen or abs(factor - 1.0) < _LIVE_SCALE_EPS:
        return clean
    _, start, end, num_a, num_b, sep, word_sp, word = chosen
    if num_b is not None:
        hi_str = format_kitchen_number(num_b * factor, allow_fractions=False)
        scaled_amt = f"{format_kitchen_number(num_a * factor, allow_fractions=False)}{' to ' if 'to' in sep.lower() else '–'}{hi_str}"
    else:
        hi_str = format_kitchen_number(num_a * factor, allow_fractions=False)
        scaled_amt = hi_str
    rep = f"{scaled_amt}{word_sp or ' '}{_inflect_yield_word(word, hi_str)}" if word else scaled_amt
    return clean[:start] + rep + clean[end:]


def _format_scaled_ingredients(recipe_data: RecipeData, factor: float, *, scale_notes: bool = False) -> list[str]:
    lines: list[str] = []
    for ing in recipe_data.ingredients:
        scaled_amt = _clean_inline(_scale_clean_amount(ing.amount, factor, ing.unit)) if ing.amount.strip() else ""
        qty = " ".join(p for p in (scaled_amt, _clean_inline(ing.unit)) if p).strip()
        item = _clean_inline(ing.item)
        raw_notes = _clean_inline(ing.notes)
        notes = _scale_inline_note_measurements(raw_notes, factor) if (scale_notes and raw_notes) else raw_notes
        lines.append(f"- {f'{qty} ' if qty else ''}{item}" + (f" — {notes}" if notes else ""))
    return lines


def _collect_scaling_lines(user_text: str, recipe_data: RecipeData) -> list[str]:
    base_servings = _extract_primary_servings(recipe_data.servings)
    req = _extract_scale_request(user_text, base_servings)
    if not req or not recipe_data.ingredients:
        return []
    factor, label = req
    return [f"Scaled ingredients for **{label}**:", *_format_scaled_ingredients(recipe_data, factor)]


def format_live_scale_context(recipe_data: RecipeData, factor: float | None) -> str:
    """Return a system-prompt block when the user is viewing/cooking a temporary scaled view."""
    if factor is None or not _valid_scale_factor(factor) or abs(factor - 1.0) < _LIVE_SCALE_EPS:
        return ""
    factor_label = _format_live_factor(factor)
    servings_note = ""
    if recipe_data.servings and (base_clean := _clean_inline(recipe_data.servings)):
        scaled_yield = _scale_servings_label(base_clean, factor)
        if scaled_yield != base_clean:
            servings_note = f" ({scaled_yield}, scaled from {base_clean})"
    ing_lines = _format_scaled_ingredients(recipe_data, factor, scale_notes=True) if recipe_data.ingredients else []
    tail = (":\n" + "\n".join(ing_lines)) if ing_lines else "."
    return (
        "\n\n## Active Live Scale (Temporary View — Not Saved as a Version)\n"
        f"The user is currently viewing/cooking this recipe scaled to **{factor_label}**{servings_note} "
        "without creating a new version.\n"
        "Use these exact scaled ingredient amounts when answering questions (cooking times and oven "
        f"temperatures are unchanged unless you advise adjusting them for batch size){tail}"
    )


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
