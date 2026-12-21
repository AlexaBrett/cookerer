from __future__ import annotations

from app.schemas import RecipeData
from app.services.prep_planner import get_bowl_letter_map, sanitize_step_bowl_refs

# Shared culinary prompt building blocks used across ingest, version drafting,
# Mise en Place generation, and dual-mode parity sync.

PREP_BOWL_RULES = (
    "- **1 `bowl` = 1 literal physical bowl, ramekin, jug, or container** whose contents sit "
    "**together in the exact same vessel** and enter the pan at the **exact same moment**.\n"
    "- **NEVER bundle separate containers into one broad category** (no vague buckets like "
    "'Vegetables & Aromatics', 'Spice Mix & Sauce Base', or 'Creamy Base' saying 'keep in separate containers'). "
    "Split every separate addition into its own concrete bowl (e.g. 'Chicken Marinade', 'Whole Spices', "
    "'Onion & Carrot', 'Garlic & Ginger', 'Ground Spices', 'Yoghurt', 'Coconut Cream', 'Garnish').\n"
    "- **Keep each `text` crisp and scannable** — 1 short ingredient/prep action per bullet inside its bowl "
    "(no filler like 'place in a small bowl' or 'into separate containers' because the bowl card IS the bowl).\n"
    "- Order tasks grouped by `bowl` strictly in the sequence the cook grabs them during cooking "
    "(1st distinct bowl = Bowl A, 2nd = Bowl B, 3rd = Bowl C, etc.).\n"
    "- Assign each distinct `bowl` a consistent `bowl_color` from: `terracotta`, `amber`, `sage`, `teal`, "
    "`sky`, `indigo`, `plum`, `rose` (rotate through unused colors before repeating; every task in the same "
    "`bowl` must share the exact same `bowl_color`)."
)

JIT_PREP_RULES = (
    "- Set realistic `estimated_minutes` (integer minutes, including marinating/soaking durations) and "
    "`jit_placement` (`'upfront'` or `'during_step'`).\n"
    "- **NON-MISE-EN-PLACE COMPLETENESS CHECK:** Mandatory ahead-of-time work (marinating, brining, soaking, "
    "chilling/refrigerating, dough proofing, thawing, preheating oven) MUST ALWAYS be `jit_placement: 'upfront'` "
    "with `jit_step_id: ''` so it is never skipped.\n"
    "- Use `'during_step'` ONLY for prep needed in a **STRICTLY LATER** step that comfortably fits during an "
    "earlier PASSIVE timed step (simmering, boiling, roasting, baking, resting — never active searing or stirring) "
    "AND only when combined `estimated_minutes` safely fits within ~75% of that step's `timer_minutes` (never in "
    "a <5 min gap; leave at least 2 min buffer). Everything needed immediately or too long for a safe passive gap "
    "must be `jit_placement: 'upfront'` with `jit_step_id: ''`."
)

COOKBOOK_PROSE_RULES = (
    "- Write flowing, traditional **cookbook-style numbered prose** (`cookbook_steps`) used when Mise en Place is OFF.\n"
    "- Preserve 100% of ingredients, split quantities, cooking temperatures, timers, resting times, and garnishes.\n"
    "- NEVER omit mandatory advance prep (marinating, brining, soaking, chilling/refrigerating, proofing, thawing, "
    "preheating) — give those clear early numbered step(s) with exact durations and temperatures.\n"
    "- Weave remaining prep naturally into the chronology: heavy prep before heating the pan; light prep "
    "(mincing garlic, measuring cream, chopping garnish) may be woven into an earlier PASSIVE timed step, "
    "NEVER cramming heavy prep into a short or actively stirred step.\n"
    "- NEVER include `(Bowl A)`, `(Bowl B)`, or any prep-bowl letters/jargon in `cookbook_steps`.\n"
    "- Set `timer_minutes` (integer) on timed steps."
)

BOWL_STEP_REF_RULE = (
    "Whenever a step adds or uses a prep bowl's contents, insert its letter in brackets right after the "
    "ingredient(s) — e.g. `(Bowl A)`, `(Bowl B)` — matching the sequential order of distinct bowls in `prep_tasks` "
    "(use separate brackets like `(Bowl D)` and `(Bowl E)` if two bowls are added in one step)."
)


def sanitize_recipe_step_bowls(data: RecipeData) -> RecipeData:
    """Normalize valid (Bowl X) markers and strip stale/invalid bowl refs from Mise en Place steps."""
    if not data.steps:
        return data
    valid_letters = set(get_bowl_letter_map(data.prep_tasks).values())
    return data.model_copy(
        update={
            "steps": [
                s.model_copy(update={"text": sanitize_step_bowl_refs(s.text, valid_letters) or s.text})
                for s in data.steps
            ]
        }
    )
