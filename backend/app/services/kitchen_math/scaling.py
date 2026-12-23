"""Live recipe scaling, yield extraction, and inline measurement scaling for chat context."""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.schemas import RecipeData

from .conversions import (
    NUM_TOKEN,
    PROSE_LABEL_PREFIX_RE,
    clean_inline,
    format_fixed_decimal,
    format_kitchen_number,
    normalize_unit,
    parse_kitchen_number,
    scale_amount_text,
    valid_scale_factor,
)
from .densities import MASS_TO_GRAMS

LIVE_SCALE_EPS = 1e-4 - 1e-12
_THOUSANDS_COMMA_RE = re.compile(r"(?<![\d.,])\d{1,3}(?:,\d{3})+(?=\.\d+|(?![\d,]))")
_LEADING_DOT_RE = re.compile(r"(^|[\s\-–—]|to)\.(\d+)", re.IGNORECASE)
_INLINE_NOTE_UNITS = (
    r"milligrams?|kilograms?|kilos?|grams?|mg|kg|gr|g|"
    r"fluid[ \t]+ounces?|fl\.?[ \t]*oz|ounces?|oz|pounds?|lbs?|"
    r"millilitres?|milliliters?|ml|litres?|liters?|L|"
    r"tablespoons?|tbsps?|tbs|teaspoons?|tsps?|cups?|pints?|pts?|quarts?|qts?"
)
_INLINE_NOTE_NUM = rf"(?:\d{{1,3}}(?:,\d{{3}})+(?:\.\d+)?|{NUM_TOKEN}|\.\d+)"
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
    if abs(factor - 1.0) >= LIVE_SCALE_EPS and base == "1":
        exact = format_fixed_decimal(factor, 3)
        return f"{format_fixed_decimal(factor, 4) if exact == '1' else exact}×"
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


def _unit_dim(raw_unit: str) -> str:
    return "mass" if normalize_unit(raw_unit) in MASS_TO_GRAMS else "volume"


_SINGULAR_TO_PLURAL: dict[str, str] = {
    "milligram": "milligrams",
    "gram": "grams",
    "kilogram": "kilograms",
    "kilo": "kilos",
    "ounce": "ounces",
    "pound": "pounds",
    "fluid ounce": "fluid ounces",
    "millilitre": "millilitres",
    "milliliter": "milliliters",
    "litre": "litres",
    "liter": "liters",
    "teaspoon": "teaspoons",
    "tablespoon": "tablespoons",
    "cup": "cups",
    "pint": "pints",
    "quart": "quarts",
    "clove": "cloves",
    "can": "cans",
    "tin": "tins",
    "sprig": "sprigs",
    "stalk": "stalks",
    "slice": "slices",
    "sheet": "sheets",
    "head": "heads",
    "piece": "pieces",
    "bunch": "bunches",
    "leaf": "leaves",
    "serving": "servings",
    "portion": "portions",
}
_PLURAL_TO_SINGULAR: dict[str, str] = {p: s for s, p in _SINGULAR_TO_PLURAL.items()}
_RANGE_UPPER_RE = re.compile(rf"^({_INLINE_NOTE_NUM})(?:\s*[-–—]\s*|\s+to\s+)({_INLINE_NOTE_NUM})$", re.IGNORECASE)


def _parse_upper_bound(raw_amount: str) -> float | None:
    norm = _normalize_scale_amount(raw_amount)
    if re.fullmatch(r"\d+-\d+/\d+", norm):
        return parse_kitchen_number(norm)
    if m := _RANGE_UPPER_RE.fullmatch(norm):
        lo, hi = parse_kitchen_number(m.group(1)), parse_kitchen_number(m.group(2))
        return hi if lo is not None and hi is not None and lo >= 0 and hi >= lo else None
    val = parse_kitchen_number(norm)
    return val if val is not None and val >= 0 else None


def _inflect_unit_for_amount(raw_unit: str, scaled_display_amount: str) -> str:
    upper = _parse_upper_bound(scaled_display_amount)
    if upper is None or not raw_unit:
        return raw_unit
    lower = re.sub(r"\s+", " ", raw_unit.strip().lower())
    want_plural = upper == 0 or upper > 1.0 + 1e-6
    if want_plural and lower in _SINGULAR_TO_PLURAL:
        return _match_word_case(raw_unit, _SINGULAR_TO_PLURAL[lower])
    if not want_plural and lower in _PLURAL_TO_SINGULAR:
        return _match_word_case(raw_unit, _PLURAL_TO_SINGULAR[lower])
    return raw_unit


def _format_note_seg(
    left_amt: str, sep: str, right_amt: str | None, sp: str, raw_u: str, dot: str, factor: float
) -> str:
    a_scaled = _scale_clean_amount(left_amt, factor, raw_u)
    amt_str = (
        f"{a_scaled}{' to ' if 'to' in sep.lower() else '–'}{_scale_clean_amount(right_amt, factor, raw_u)}"
        if right_amt
        else a_scaled
    )
    inflected_u = _inflect_unit_for_amount(raw_u, amt_str)
    return f"{amt_str}{sp}{inflected_u}{dot}"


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
        if u2 in ("l", "G") or _unit_dim(raw_u) != _unit_dim(u2):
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
        if u2 not in ("l", "G") and _unit_dim(raw_u) == _unit_dim(u2):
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
    if PROSE_LABEL_PREFIX_RE.search(prefix):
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


def scale_inline_note_measurements(text: str, factor: float) -> str:
    if not text or abs(factor - 1.0) < LIVE_SCALE_EPS:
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


def _is_inside_parens(text: str, index: int) -> bool:
    depth = 0
    for ch in text[:index]:
        if ch == "(":
            depth += 1
        elif ch == ")" and depth > 0:
            depth -= 1
    return depth > 0


@dataclass(frozen=True)
class _ServingsMatch:
    in_parens: bool
    start: int
    end: int
    num_a: float
    num_b: float | None = None
    sep: str = ""
    word_sp: str = ""
    word: str = ""


def _fallback_single_servings(clean: str, start: int, raw_a: str, num_a: float) -> _ServingsMatch | None:
    a_end = start + len(raw_a)
    if _SERVINGS_NON_YIELD_RE.search(clean[a_end : a_end + 24]):
        return None
    return _ServingsMatch(_is_inside_parens(clean, start), start, a_end, num_a)


def _build_servings_candidate(m: re.Match[str], clean: str) -> _ServingsMatch | None:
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
            return _ServingsMatch(_is_inside_parens(clean, start), start, end, num_a, num_b, sep or "", word_sp or "", word or "")
        return _fallback_single_servings(clean, start, raw_a, num_a)
    if end_skip:
        return None
    return _ServingsMatch(_is_inside_parens(clean, start), start, end, num_a, None, "", word_sp or "", word or "")


def _find_primary_servings_candidate(servings: str) -> tuple[str, _ServingsMatch | None]:
    clean = clean_inline(servings)
    if not clean or len(clean) > 500:
        return clean, None
    candidates = [c for m in _SERVINGS_YIELD_RE.finditer(clean) if (c := _build_servings_candidate(m, clean))]
    if not candidates:
        return clean, None
    return clean, next((c for c in candidates if not c.in_parens), candidates[0])


def extract_primary_servings(servings: str | None) -> float | None:
    if not servings:
        return None
    _, chosen = _find_primary_servings_candidate(servings)
    return chosen.num_a if chosen else None


def scale_servings_label(servings: str, factor: float) -> str:
    clean, chosen = _find_primary_servings_candidate(servings)
    if not chosen or abs(factor - 1.0) < LIVE_SCALE_EPS:
        return clean
    if chosen.num_b is not None:
        hi_str = format_kitchen_number(chosen.num_b * factor, allow_fractions=False)
        scaled_amt = f"{format_kitchen_number(chosen.num_a * factor, allow_fractions=False)}{' to ' if 'to' in chosen.sep.lower() else '–'}{hi_str}"
    else:
        hi_str = format_kitchen_number(chosen.num_a * factor, allow_fractions=False)
        scaled_amt = hi_str
    rep = f"{scaled_amt}{chosen.word_sp or ' '}{_inflect_unit_for_amount(chosen.word, hi_str)}" if chosen.word else scaled_amt
    return clean[: chosen.start] + rep + clean[chosen.end :]


def format_scaled_ingredients(recipe_data: RecipeData, factor: float, *, scale_notes: bool = False) -> list[str]:
    lines: list[str] = []
    for ing in recipe_data.ingredients:
        raw_amt = clean_inline(ing.amount)
        scaled_amt = clean_inline(_scale_clean_amount(ing.amount, factor, ing.unit)) if raw_amt else ""
        unit = clean_inline(ing.unit)
        if scaled_amt and unit and scaled_amt != raw_amt:
            unit = _inflect_unit_for_amount(unit, scaled_amt)
        qty = " ".join(p for p in (scaled_amt, unit) if p).strip()
        item = clean_inline(ing.item)
        raw_notes = clean_inline(ing.notes)
        notes = scale_inline_note_measurements(raw_notes, factor) if (scale_notes and raw_notes) else raw_notes
        lines.append(f"- {f'{qty} ' if qty else ''}{item}" + (f" — {notes}" if notes else ""))
    return lines


def format_live_scale_context(recipe_data: RecipeData, factor: float | None) -> str:
    """Return a system-prompt block when the user is viewing/cooking a temporary scaled view."""
    if factor is None or not valid_scale_factor(factor) or abs(factor - 1.0) < LIVE_SCALE_EPS:
        return ""
    factor_label = _format_live_factor(factor)
    servings_note = ""
    if recipe_data.servings and (base_clean := clean_inline(recipe_data.servings)):
        scaled_yield = scale_servings_label(base_clean, factor)
        if scaled_yield != base_clean:
            servings_note = f" ({scaled_yield}, scaled from {base_clean})"
    ing_lines = format_scaled_ingredients(recipe_data, factor, scale_notes=True) if recipe_data.ingredients else []
    tail = (":\n" + "\n".join(ing_lines)) if ing_lines else "."
    return (
        "\n\n## Active Live Scale (Temporary View — Not Saved as a Version)\n"
        f"The user is currently viewing/cooking this recipe scaled to **{factor_label}**{servings_note} "
        "without creating a new version.\n"
        "Use these exact scaled ingredient amounts when answering questions (cooking times and oven "
        f"temperatures are unchanged unless you advise adjusting them for batch size){tail}"
    )
