"""Core culinary number parsing, formatting, and unit/temperature conversion."""

from __future__ import annotations

import math
import re
import unicodedata
from dataclasses import dataclass
from decimal import Decimal, ROUND_HALF_UP

from .densities import (
    INCOMPATIBLE_BASE_MODS,
    INGREDIENT_GRAMS_PER_CUP,
    MASS_TO_GRAMS,
    METRIC_UNITS,
    SAFE_LEADING_MODS,
    SAFE_TRAILING_MODS,
    UNIT_ALIASES,
    US_CUP_ML,
    VOLUME_TO_ML,
)

UNICODE_FRACS: dict[str, float] = {
    "¼": 0.25, "½": 0.5, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3,
    "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875,
    "⅕": 0.2, "⅖": 0.4, "⅗": 0.6, "⅘": 0.8, "⅙": 1 / 6, "⅚": 5 / 6,
}
FRAC_LABELS: list[tuple[float, str]] = [
    (0.125, "1/8"), (0.25, "1/4"), (1 / 3, "1/3"), (0.375, "3/8"),
    (0.5, "1/2"), (0.625, "5/8"), (2 / 3, "2/3"), (0.75, "3/4"), (0.875, "7/8"),
]
NUM_TOKEN = r"(?:\d+[ \t]+\d+/\d+|\d+-\d+/\d+|\d+/\d+|\d+[ \t]*[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|\d+(?:\.\d+)?)"
PROSE_LABEL_PREFIX_RE = re.compile(r"(?:\b(?:step|part|bowl|stage|batch|tray|pan|tin|layer)[ \t]+|#)$", re.IGNORECASE)


@dataclass(frozen=True)
class ConversionResult:
    value: float
    from_unit: str
    to_unit: str
    ingredient_note: str | None = None


def clean_inline(raw: str) -> str:
    return " ".join(raw.split())


def valid_scale_factor(factor: float | None) -> bool:
    return factor is not None and (0.1 - 1e-9) <= factor <= (20.0 + 1e-9) and abs(factor - 1.0) > 1e-6


def _parse_fraction_token(s: str) -> float | None:
    if m := re.fullmatch(r"(\d+)[ \t]*([¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚])", s):
        return int(m.group(1)) + UNICODE_FRACS[m.group(2)]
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
    if s in UNICODE_FRACS:
        return UNICODE_FRACS[s]
    try:
        val = _parse_fraction_token(s)
        if val is None and re.fullmatch(r"-?\d+(?:\.\d+)?", s):
            val = float(s)
        return val if val is not None and math.isfinite(val) else None
    except (ValueError, OverflowError):
        return None


def round_half_up(val: float, decimals: int = 0) -> Decimal:
    q = Decimal(1) if decimals == 0 else Decimal(10) ** -decimals
    return Decimal(str(val)).quantize(q, rounding=ROUND_HALF_UP)


def format_fixed_decimal(val: float, decimals: int) -> str:
    text = format(round_half_up(val, decimals), "f")
    if decimals > 0:
        text = text.rstrip("0").rstrip(".")
    return "0" if text in ("", "-0") else text


def format_kitchen_number(val: float, *, allow_fractions: bool = True) -> str:
    if not math.isfinite(val):
        return ""
    if val == 0:
        return "0"
    nearest = int(round_half_up(val, 0))
    if nearest != 0 and abs(val - nearest) < 0.015:
        return str(nearest)
    if allow_fractions and 0 < val < 10:
        whole = int(math.floor(val))
        frac = val - whole
        best_sym, best_err = min(((sym, abs(frac - target)) for target, sym in FRAC_LABELS), key=lambda p: p[1])
        if best_err < min(0.02, val * 0.05):
            return f"{whole} {best_sym}" if whole > 0 else best_sym
    if abs(val) < 0.1:
        exp = math.floor(math.log10(abs(val)))
        decimals = max(2, min(8, 2 - exp))
        return format_fixed_decimal(val, decimals)
    return format_fixed_decimal(val, 1 if abs(val) >= 10 else 2)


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
    for mod in SAFE_TRAILING_MODS:
        suffix = f" {mod}"
        if norm.endswith(suffix):
            return norm[: -len(suffix)].strip(), mod
    for mod in SAFE_LEADING_MODS:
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
            blocked = INCOMPATIBLE_BASE_MODS.get(entry[0])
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
    allow_fracs = normalize_unit(unit) not in METRIC_UNITS
    if re.fullmatch(r"\d+-\d+/\d+", s):
        num = parse_kitchen_number(s)
        return format_kitchen_number(num * factor, allow_fractions=allow_fracs) if num is not None else raw_amount
    if m := re.fullmatch(rf"({NUM_TOKEN})(?:\s*[-–—]\s*|\s+to\s+)({NUM_TOKEN})", s, re.IGNORECASE):
        lo, hi = parse_kitchen_number(m.group(1)), parse_kitchen_number(m.group(2))
        if lo is not None and hi is not None and lo >= 0 and hi >= lo:
            lo_str = format_kitchen_number(lo * factor, allow_fractions=allow_fracs)
            hi_str = format_kitchen_number(hi * factor, allow_fractions=allow_fracs)
            return f"{lo_str}–{hi_str}"
    num = parse_kitchen_number(s)
    if num is not None and num >= 0:
        return format_kitchen_number(num * factor, allow_fractions=allow_fracs)
    return raw_amount
