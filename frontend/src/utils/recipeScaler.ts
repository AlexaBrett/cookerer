import type { IngredientItem, PrepTaskItem, RecipeData } from '../types/recipe';
import { formatKitchenNumber, parseKitchenNumber, scaleAmountText } from './kitchenMath.ts';

export const SCALE_PRESETS = [0.5, 1, 1.5, 2, 3] as const;
export const MIN_SCALE_FACTOR = 0.1;
export const MAX_SCALE_FACTOR = 20;

const NUM_TOKEN =
  '(?:\\d+[ \\t]+\\d+/\\d+|\\d+-\\d+/\\d+|\\d+/\\d+|\\d+[ \\t]*[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|\\d+(?:\\.\\d+)?)';

const INLINE_UNIT_PATTERN = [
  'milligrams?', 'kilograms?', 'kilos?', 'grams?', 'mg', 'kg', 'g',
  'fluid[ \\t]+ounces?', 'fl\\.?[ \\t]*oz', 'ounces?', 'oz', 'pounds?', 'lbs?', 'lb',
  'millilitres?', 'milliliters?', 'ml', 'litres?', 'liters?', 'L',
  'tablespoons?', 'tbsps?', 'tbsp', 'teaspoons?', 'tsps?', 'tsp',
  'cups?', 'pints?', 'quarts?',
].join('|');

const INLINE_MEASUREMENT_RE = new RegExp(
  `(?<![\\w./-])(${NUM_TOKEN}(?:[ \\t]*(?:[-–—]|to)[ \\t]*${NUM_TOKEN})?)([ \\t]*)(${INLINE_UNIT_PATTERN})(?!\\w)(?!-)`,
  'gi'
);

const EXPLICIT_CULINARY_UNIT_RE = new RegExp(`^(?:${INLINE_UNIT_PATTERN})\\.?$`, 'i');
const SKIP_RATE_PREFIX_RE = /\b(?:per|every)\s+$/i;
const SKIP_PER_ITEM_SUFFIX_RE = /^\s*(?:at\s+a\s+time|each|per\b|apart)\b/i;

const SINGULAR_TO_PLURAL: Readonly<Record<string, string>> = {
  milligram: 'milligrams',
  gram: 'grams',
  kilogram: 'kilograms',
  kilo: 'kilos',
  ounce: 'ounces',
  pound: 'pounds',
  millilitre: 'millilitres',
  milliliter: 'milliliters',
  litre: 'litres',
  liter: 'liters',
  teaspoon: 'teaspoons',
  tablespoon: 'tablespoons',
  cup: 'cups',
  pint: 'pints',
  quart: 'quarts',
  clove: 'cloves',
  can: 'cans',
  tin: 'tins',
  sprig: 'sprigs',
  stalk: 'stalks',
  slice: 'slices',
  sheet: 'sheets',
  head: 'heads',
  piece: 'pieces',
  bunch: 'bunches',
  leaf: 'leaves',
  serving: 'servings',
  portion: 'portions',
};

const PLURAL_TO_SINGULAR: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(SINGULAR_TO_PLURAL).map(([s, p]) => [p, s])
);

export function isScaled(factor: number): boolean {
  return Number.isFinite(factor) && factor > 0 && Math.abs(factor - 1) >= 1e-4;
}

export function clampScaleFactor(factor: number): number {
  if (!Number.isFinite(factor) || factor <= 0) return 1;
  return Math.min(MAX_SCALE_FACTOR, Math.max(MIN_SCALE_FACTOR, factor));
}

export function formatScaleFactor(factor: number): string {
  return `${formatKitchenNumber(factor, false)}×`;
}

function matchCase(source: string, target: string): string {
  if (source === source.toUpperCase()) return target.toUpperCase();
  if (source[0] === source[0].toUpperCase()) return target[0].toUpperCase() + target.slice(1);
  return target;
}

function inflectUnitWord(rawUnit: string, scaledUpperValue: number | null): string {
  if (scaledUpperValue === null) return rawUnit;
  const lower = rawUnit.toLowerCase();
  const wantPlural = scaledUpperValue > 1 + 1e-6;
  if (wantPlural && lower in SINGULAR_TO_PLURAL) return matchCase(rawUnit, SINGULAR_TO_PLURAL[lower]);
  if (!wantPlural && lower in PLURAL_TO_SINGULAR) return matchCase(rawUnit, PLURAL_TO_SINGULAR[lower]);
  return rawUnit;
}

function parseUpperBound(rawAmount: string): number | null {
  const s = rawAmount.trim();
  if (/^\d+-\d+\/\d+$/.test(s)) return parseKitchenNumber(s);
  const rangeParts = s.split(/\s*(?:[-–—]|to)\s*/i);
  if (rangeParts.length === 2) {
    const hi = parseKitchenNumber(rangeParts[1]);
    return hi !== null && hi >= 0 ? hi : null;
  }
  const single = parseKitchenNumber(s);
  return single !== null && single >= 0 ? single : null;
}

export function scaleServingsText(servings: string, factor: number): string {
  if (!servings.trim() || !isScaled(factor)) return servings;
  const rangeRe = /(\d+(?:\.\d+)?)\s*([-–—]|to)\s*(\d+(?:\.\d+)?)/i;
  const rangeMatch = servings.match(rangeRe);
  if (rangeMatch) {
    const lo = Number(rangeMatch[1]);
    const hi = Number(rangeMatch[3]);
    if (Number.isFinite(lo) && Number.isFinite(hi) && lo > 0 && hi >= lo) {
      const sep = rangeMatch[2].toLowerCase() === 'to' ? ' to ' : '–';
      const scaled = `${formatKitchenNumber(lo * factor, false)}${sep}${formatKitchenNumber(hi * factor, false)}`;
      return servings.replace(rangeRe, scaled);
    }
  }
  const singleRe = /(\d+(?:\.\d+)?)(?:(\s+)(servings?|portions?)\b)?/i;
  return servings.replace(singleRe, (full, rawNum: string, space?: string, word?: string) => {
    const num = Number(rawNum);
    if (!Number.isFinite(num) || num <= 0) return full;
    const nextVal = num * factor;
    const nextNum = formatKitchenNumber(nextVal, false);
    return word ? `${nextNum}${space ?? ' '}${inflectUnitWord(word, nextVal)}` : nextNum;
  });
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectMeasurementReplacements(text: string, factor: number): Array<{ start: number; end: number; value: string }> {
  const replacements: Array<{ start: number; end: number; value: string }> = [];
  INLINE_MEASUREMENT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_MEASUREMENT_RE.exec(text)) !== null) {
    const [full, rawAmt, space, rawUnit] = m;
    // Only allow uppercase "L" for single-letter litre to avoid false matches on lowercase "l".
    if (rawUnit === 'l') continue;
    const start = m.index;
    const prefix = text.slice(Math.max(0, start - 16), start);
    if (SKIP_RATE_PREFIX_RE.test(prefix)) continue;
    const scaledAmt = scaleAmountText(rawAmt, factor, rawUnit);
    if (scaledAmt === rawAmt) continue;
    const upper = parseUpperBound(rawAmt);
    const nextUnit = inflectUnitWord(rawUnit, upper !== null ? upper * factor : null);
    replacements.push({ start, end: start + full.length, value: `${scaledAmt}${space}${nextUnit}` });
  }
  return replacements;
}

function applyReplacements(text: string, replacements: Array<{ start: number; end: number; value: string }>): string {
  if (replacements.length === 0) return text;
  const sorted = [...replacements].sort((a, b) => a.start - b.start);
  let out = '';
  let cursor = 0;
  for (const rep of sorted) {
    if (rep.start < cursor) continue;
    out += text.slice(cursor, rep.start) + rep.value;
    cursor = rep.end;
  }
  return out + text.slice(cursor);
}

export function scaleInlineMeasurements(text: string, factor: number): string {
  if (!text || !isScaled(factor)) return text;
  return applyReplacements(text, collectMeasurementReplacements(text, factor));
}

function overlapsExisting(start: number, end: number, spans: Array<{ start: number; end: number }>): boolean {
  return spans.some((s) => start < s.end && end > s.start);
}

function findLinkedCountReplacement(
  text: string,
  ing: IngredientItem,
  factor: number,
  existing: Array<{ start: number; end: number }>
): { start: number; end: number; value: string } | null {
  const rawAmt = ing.amount.trim();
  const unit = ing.unit.trim();
  const item = ing.item.trim();
  if (!rawAmt || !item || (unit && EXPLICIT_CULINARY_UNIT_RE.test(unit))) return null;
  const upper = parseUpperBound(rawAmt);
  if (upper === null || upper <= 0) return null;

  const amtEsc = escapeRegExp(rawAmt);
  const itemEsc = escapeRegExp(item);
  const pattern = unit
    ? `(?<![\\w./-])(${amtEsc})([ \\t]+)(${escapeRegExp(unit)})([ \\t]+(?:of[ \\t]+)?${itemEsc})(?!\\w)`
    : `(?<![\\w./-])(${amtEsc})([ \\t]+)(${itemEsc})(?!\\w)`;
  const match = new RegExp(pattern, 'i').exec(text);
  if (!match) return null;

  const start = match.index;
  const end = start + match[0].length;
  if (overlapsExisting(start, end, existing)) return null;
  const prefix = text.slice(Math.max(0, start - 16), start);
  if (SKIP_RATE_PREFIX_RE.test(prefix) || SKIP_PER_ITEM_SUFFIX_RE.test(text.slice(end, end + 24))) return null;

  const scaledAmt = scaleAmountText(rawAmt, factor, unit);
  if (scaledAmt === rawAmt) return null;
  if (unit) {
    const nextUnit = inflectUnitWord(match[3], upper * factor);
    return { start, end, value: `${scaledAmt}${match[2]}${nextUnit}${match[4]}` };
  }
  return { start, end, value: `${scaledAmt}${match[2]}${match[3]}` };
}

export function scalePrepTaskText(task: PrepTaskItem, ingredients: IngredientItem[], factor: number): string {
  if (!task.text || !isScaled(factor)) return task.text;
  const replacements = collectMeasurementReplacements(task.text, factor);
  const linkedIds = new Set(task.ingredient_ids ?? []);
  const linked = linkedIds.size > 0 ? ingredients.filter((i) => linkedIds.has(i.id)) : ingredients;
  for (const ing of linked) {
    const rep = findLinkedCountReplacement(task.text, ing, factor, replacements);
    if (rep) replacements.push(rep);
  }
  return applyReplacements(task.text, replacements);
}

export function scaleIngredientItem(ing: IngredientItem, factor: number): IngredientItem {
  if (!isScaled(factor)) return ing;
  const trimmedAmt = ing.amount.trim();
  const upper = trimmedAmt ? parseUpperBound(trimmedAmt) : null;
  return {
    ...ing,
    amount: trimmedAmt ? scaleAmountText(ing.amount, factor, ing.unit) : ing.amount,
    unit: ing.unit.trim() && upper !== null ? inflectUnitWord(ing.unit.trim(), upper * factor) : ing.unit,
    notes: ing.notes ? scaleInlineMeasurements(ing.notes, factor) : ing.notes,
  };
}

export function stepTargetServings(current: number, delta: 1 | -1, min: number, max: number): number {
  const next = delta > 0
    ? (current < 1 ? 1 : Math.floor(current + 1e-6) + 1)
    : (current > 1 ? Math.ceil(current - 1e-6) - 1 : current / 2);
  return Math.min(max, Math.max(min, next));
}

export function scaleRecipeData(data: RecipeData, factor: number): RecipeData {
  if (!isScaled(factor)) return data;
  return {
    ...data,
    servings: scaleServingsText(data.servings, factor),
    ingredients: data.ingredients.map((ing) => scaleIngredientItem(ing, factor)),
    prep_tasks: data.prep_tasks.map((task) => ({ ...task, text: scalePrepTaskText(task, data.ingredients, factor) })),
    steps: data.steps.map((step) => ({ ...step, text: scaleInlineMeasurements(step.text, factor) })),
    cookbook_steps: data.cookbook_steps?.map((step) => ({ ...step, text: scaleInlineMeasurements(step.text, factor) })),
  };
}
