"""Natural-language conversion, temperature, and scaling prompt injection for Chef Chat."""

from __future__ import annotations

import bisect
import re

from app.schemas import RecipeData

from .conversions import (
    NUM_TOKEN,
    PROSE_LABEL_PREFIX_RE,
    ConversionResult,
    convert_measurement,
    convert_temperature,
    format_fixed_decimal,
    format_kitchen_number,
    parse_kitchen_number,
    round_half_up,
    valid_scale_factor,
)
from .densities import UNIT_ALIASES, UNIT_DISPLAY_LABELS
from .scaling import LIVE_SCALE_EPS, extract_primary_servings, format_live_factor, format_scaled_ingredients

_NON_TEMP_ALIASES = sorted(
    (k for k, v in UNIT_ALIASES.items() if v not in ("c", "f")),
    key=len,
    reverse=True,
)
_UNIT_PATTERN = "|".join(re.escape(k).replace(r"\ ", r"[ \t]+") + r"\.?" for k in _NON_TEMP_ALIASES)

_ING_WORD = (
    r"(?:00|10x|2%|(?!(?:and|or|to|in|into|as|convert|how|make|add|mix|use|with|from|instead|then|but|if|for)\b)"
    r"[a-z][a-z\-'’éèêîïàâç]*)"
)
_ING_TOKEN = rf"{_ING_WORD}(?:(?:,[ \t]+|[ \t]+){_ING_WORD}){{0,5}}"
_CONVERSION_RE = re.compile(
    rf"(?<![/\w\-–—.])({NUM_TOKEN})[ \t]*({_UNIT_PATTERN})(?!\w)(?!-)"
    rf"(?:[ \t]+(?:of[ \t]+)?({_ING_TOKEN}))??"
    rf"[ \t]+(?:to|in|into|as)[ \t]+({_UNIT_PATTERN})(?!\w)(?!-)",
    re.IGNORECASE,
)
_REVERSED_CONVERSION_RE = re.compile(
    rf"\bhow[ \t]+many[ \t]+({_UNIT_PATTERN})(?!\w)(?!-)[ \t]+(?:(?:are[ \t]+)?(?:in|make)|is)[ \t]+"
    rf"({NUM_TOKEN})[ \t]*({_UNIT_PATTERN})(?!\w)(?!-)"
    rf"(?:[ \t]+(?:of[ \t]+)?({_ING_TOKEN}))?(?=[?.!;\n]|$|(?:,[ \t]+|[ \t]+)(?:and|or)[ \t]+how\b)",
    re.IGNORECASE,
)
_TEMP_RANGE_OR_SINGLE_RE = re.compile(
    r"(?<![\w°.])(?<!\d/)(?P<n1>-?\d{1,5}(?:\.\d{1,4})?)"
    r"(?:[ \t]{0,4}(?:°[ \t]{0,4})?(?:(?P<u1_dash>[cf])[ \t]{0,4})?[-–—][ \t]{0,4}(?P<n2_dash>-?\d{1,5}(?:\.\d{1,4})?)"
    r"|(?:[ \t]{1,4}(?:°[ \t]{0,4})?(?:(?P<u1_sp>[cf])[ \t]{1,4})?|°[ \t]{0,4}(?:(?P<u1_deg>[cf])[ \t]{1,4})?|(?P<u1_bare>[cf])[ \t]{1,4})to[ \t]{1,4}(?P<n2_to>-?\d{1,5}(?:\.\d{1,4})?))?"
    r"(?:[ \t]{0,4}°[ \t]{0,4}(?P<u2_deg>c|f)|[ \t]{0,4}(?:degrees?|deg\.?)[ \t]{0,4}(?P<u2_word>c|f|celsius|fahrenheit|centigrade)|"
    r"[ \t]{1,4}(?P<u2_full>celsius|fahrenheit|centigrade)|"
    r"[ \t]{0,4}(?P<u2_bare>c|f)(?=[ \t]{1,4}(?:to|in|into)[ \t]{1,4}(?:°[ \t]{0,4})?(?P<u2_target>c|f|celsius|fahrenheit)\b))\b",
    re.IGNORECASE,
)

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

_MIXED_NEG_CONT_RE = re.compile(r"[-–—][ \t]*\d+[ \t]+$")
_RANGE_LEFT_NUM = r"(?:\d+(?:\.\d+|/\d+)?|\d*[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚])"
_SPACED_RANGE_CONT_RE = re.compile(
    rf"(?:(?P<prev>[a-z]+)[ \t]+)?(?<![\w/]){_RANGE_LEFT_NUM}[ \t]+(?P<sep>[-–—]|to)[ \t]+$",
    re.IGNORECASE,
)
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
        if valid_scale_factor(factor) and factor is not None and target is not None:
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
        return factor if factor is not None and valid_scale_factor(factor) and _scale_by_match_valid(m, factor) else None
    if m := _BATCH_MULT_RE.search(user_text):
        num_idx = 1 if m.group(1) else 2
        if _is_range_or_neg_continuation(user_text, m.start(num_idx)):
            return None
        factor = parse_kitchen_number(m.group(num_idx))
        return factor if valid_scale_factor(factor) else None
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
    exact_text = format_fixed_decimal(res.value, 1)
    oven_val = int(round_half_up(res.value / 5.0, 0)) * 5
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
        if PROSE_LABEL_PREFIX_RE.search(user_text[max(0, n1_start - 16) : n1_start]):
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


def _collect_scaling_lines(
    user_text: str, recipe_data: RecipeData, *, active_scale_factor: float | None = None
) -> list[str]:
    base_servings = extract_primary_servings(recipe_data.servings)
    req = _extract_scale_request(user_text, base_servings)
    if not req or not recipe_data.ingredients:
        return []
    factor, label = req
    header = f"Scaled ingredients for **{label}**:"
    if (
        active_scale_factor is not None
        and valid_scale_factor(active_scale_factor)
        and abs(active_scale_factor - 1.0) >= LIVE_SCALE_EPS
        and abs(active_scale_factor - factor) >= LIVE_SCALE_EPS
        and (active_lbl := format_live_factor(active_scale_factor)) != "1×"
    ):
        header = (
            f"Scaled ingredients from the **1× base recipe** for **{label}** "
            f"(note: user's live view is currently at **{active_lbl}**; clarify if they meant scaling relative to their live view):"
        )
    return [header, *format_scaled_ingredients(recipe_data, factor, scale_notes=True)]


def compute_verified_kitchen_math(
    user_text: str,
    recipe_data: RecipeData | None = None,
    *,
    active_scale_factor: float | None = None,
) -> str:
    """Return an exact math prompt block if the user's message asks for conversions or scaling."""
    if not user_text.strip():
        return ""
    sections: list[str] = []
    if conv_lines := _collect_conversion_lines(user_text):
        sections.append("\n".join(conv_lines))
    if recipe_data is not None and (
        scale_lines := _collect_scaling_lines(user_text, recipe_data, active_scale_factor=active_scale_factor)
    ):
        sections.append("\n".join(scale_lines))
    if not sections:
        return ""
    body = "\n\n".join(sections)
    return (
        "\n\n## Verified Kitchen Math (Exact — use these numbers, do not recalculate)\n"
        "Cookerer pre-computed the exact arithmetic below for the user's question:\n"
        f"{body}"
    )
