"""Culinary unit conversions, density tables, live recipe scaling, and Verified Kitchen Math."""

from __future__ import annotations

from .chat_math import compute_verified_kitchen_math
from .conversions import (
    ConversionResult,
    convert_measurement,
    convert_temperature,
    format_kitchen_number,
    lookup_ingredient_density,
    normalize_unit,
    parse_kitchen_number,
    scale_amount_text,
)
from .densities import (
    INGREDIENT_GRAMS_PER_CUP,
    MASS_TO_GRAMS,
    METRIC_CUP_ML,
    UNIT_ALIASES,
    UNIT_DISPLAY_LABELS,
    US_CUP_ML,
    VOLUME_TO_ML,
)
from .scaling import (
    extract_primary_servings,
    format_live_scale_context,
    format_scaled_ingredients,
    scale_inline_note_measurements,
    scale_servings_label,
)

__all__ = [
    "US_CUP_ML",
    "METRIC_CUP_ML",
    "MASS_TO_GRAMS",
    "VOLUME_TO_ML",
    "UNIT_DISPLAY_LABELS",
    "UNIT_ALIASES",
    "INGREDIENT_GRAMS_PER_CUP",
    "ConversionResult",
    "parse_kitchen_number",
    "format_kitchen_number",
    "normalize_unit",
    "lookup_ingredient_density",
    "convert_temperature",
    "convert_measurement",
    "scale_amount_text",
    "extract_primary_servings",
    "scale_servings_label",
    "scale_inline_note_measurements",
    "format_scaled_ingredients",
    "format_live_scale_context",
    "compute_verified_kitchen_math",
]
