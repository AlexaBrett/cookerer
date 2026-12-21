import type { IngredientItem, PrepTaskItem, RecipeData } from '../types/recipe';
import { formatFixedDecimal, formatKitchenNumber, parseKitchenNumber, scaleAmountText } from './kitchenMath.ts';

export const SCALE_PRESETS = [0.5, 1, 1.5, 2, 3] as const;
export const MIN_SCALE_FACTOR = 0.1;
export const MAX_SCALE_FACTOR = 20;
const SCALE_EPS = 1e-4;
const STEP_EPS = 1e-6;

const BASE_NUM_TOKEN =
  '(?:\\d+[ \\t]+\\d+/\\d+|\\d+-\\d+/\\d+|\\d+/\\d+|\\d+[ \\t]*[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?|\\.\\d+)';

const RANGE_PARSE_RE = new RegExp(
  `^(${BASE_NUM_TOKEN})(?:\\s*[-–—]\\s*|\\s+to\\s+)(${BASE_NUM_TOKEN})$`,
  'i'
);

const INLINE_UNIT_PATTERN = [
  'milligrams?', 'kilograms?', 'kilos?', 'grams?', 'mg', 'kg', 'gr', 'g',
  'fluid[ \\t]+ounces?', 'fl\\.?[ \\t]*oz', 'ounces?', 'oz', 'pounds?', 'lbs?',
  'millilitres?', 'milliliters?', 'ml', 'litres?', 'liters?', 'L',
  'tablespoons?', 'tbsps?', 'tbs', 'teaspoons?', 'tsps?',
  'cups?', 'pints?', 'pts?', 'quarts?', 'qts?',
].join('|');

const INLINE_MEASUREMENT_RE = new RegExp(
  `(?<![\\w.,-])(?<!\\d/)(${BASE_NUM_TOKEN})(?:([ \\t]*(?:[-–—]|to)[ \\t]*)(${BASE_NUM_TOKEN}))?([ \\t]*)(${INLINE_UNIT_PATTERN})\\.?(?!\\w)(?![-–—][a-zA-Z])`,
  'gi'
);

const FOLLOW_SLASH_SEG_RE = new RegExp(
  `^([ \\t]*/[ \\t]*)(${BASE_NUM_TOKEN})(?:([ \\t]*(?:[-–—]|to)[ \\t]*)(${BASE_NUM_TOKEN}))?([ \\t]*)(${INLINE_UNIT_PATTERN})\\.?(?!\\w)(?![-–—][a-zA-Z])`,
  'i'
);

const FOLLOW_DUAL_UNIT_RE = new RegExp(
  `^([ \\t]*(?:[-–—]|to)[ \\t]*)(${BASE_NUM_TOKEN})([ \\t]*)(${INLINE_UNIT_PATTERN})\\.?(?!\\w)(?![-–—][a-zA-Z])`,
  'i'
);

const FOLLOW_PAREN_UNIT_RE = new RegExp(
  `^([ \\t]*\\([ \\t]*)(${BASE_NUM_TOKEN})(?:([ \\t]*(?:[-–—]|to)[ \\t]*)(${BASE_NUM_TOKEN}))?([ \\t]*)(${INLINE_UNIT_PATTERN})\\.?([ \\t]*\\))`,
  'i'
);

const EXPLICIT_CULINARY_UNIT_RE = new RegExp(`^(?:${INLINE_UNIT_PATTERN})\\.?$`, 'i');
const SKIP_RATE_PREFIX_RE = /\b(?:per|every)\s+$/i;
const PROSE_LABEL_PREFIX_RE = /(?:\b(?:step|part|bowl|stage|batch|tray|pan|tin|layer)[ \t]+|#)$/i;
const SKIP_PER_ITEM_SUFFIX_RE = /^\s*(?:at\s+a\s+time|each|apart)\b/i;
const RATE_TIME_UNIT_RE = /^(?:[\d¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚.,\s]+)(?:sec(?:onds?)?|min(?:utes?)?|hrs?|hours?|days?)\b/i;
const SKIP_PER_WORD_SUFFIX_RE =
  /^\s+(?:[a-z][a-z'-]*\s+){0,4}(?:per|(?:for\s+)?every)\s+((?:[\d¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|\.\d)[^\n,;.]{0,24}|(?:servings?|portions?|person|people|guests?|loaves?|loaf|batch(?:es)?|cakes?|pans?|tins?|sheets?|pies?|trays?|fluid\s+ounces?|fl\.?\s*oz|milligrams?|kilograms?|kilos?|grams?|kg|gr|g|pounds?|lbs?|ounces?|oz|millilitres?|milliliters?|litres?|liters?|l|ml|tablespoons?|tbsps?|teaspoons?|tsps?|cups?|pints?|pts?|quarts?|qts?)\b)/i;
const SKIP_SLASH_RATE_RE = /^[ \t]*\/[ \t]*[a-z]/i;
const SKIP_CONTAINER_SUFFIX_RE =
  /^\s+(?:(?:loaf|cake|springform|bundt|muffin|pie|tart|roasting|baking)\s+)?(?:tin|pan|dish|pot|jug|jar|bowl|tray|mold|mould|casserole|skillet|dutch\s+oven)\b/i;
const LINKED_PREV_RANGE_RE = /(?:\d[ \t]+|(?:[-–—]|\bto)[ \t]*)$/i;

const SERVINGS_DIM_PREFIX_RE = /\d[ \t]*[x×][ \t]*$/i;
const SERVINGS_TOKEN_RE = new RegExp(
  `(?<![\\w.,-])(?<!\\d/)(${BASE_NUM_TOKEN})(?:([ \\t]*(?:[-–—]|to)[ \\t]*)(${BASE_NUM_TOKEN}))?(?!\\w)(?![.,]\\d)(?!%)(?:([ \\t]+)(servings?|portions?)\\b)?`,
  'gi'
);
const SERVINGS_SKIP_UNIT_RE =
  /^(?:[ \t]*(?:(?:milligrams?|kilograms?|kilos?|grams?|mg|g|gr|kg|fluid[ \t]+ounces?|fl\.?[ \t]*oz|ounces?|oz|pounds?|lbs?|millilitres?|milliliters?|ml|litres?|liters?|L|cups?|tablespoons?|tbsps?|tbs|teaspoons?|tsps?|pints?|pts?|quarts?|qts?|cm|mm|in(?:ch(?:es)?)?|deg(?:rees?)?|min(?:utes?)?|hrs?|hours?)\b|°(?:[cf]\b)?|["”″]|[x×][ \t]*\d)|[-–—][a-zA-Z])/i;

const MASS_UNIT_KEYS = new Set([
  'mg', 'milligram', 'milligrams', 'g', 'gr', 'gram', 'grams', 'kg', 'kilo', 'kilos',
  'kilogram', 'kilograms', 'oz', 'ounce', 'ounces', 'lb', 'lbs', 'pound', 'pounds',
]);

const SINGULAR_TO_PLURAL: Readonly<Record<string, string>> = {
  milligram: 'milligrams',
  gram: 'grams',
  kilogram: 'kilograms',
  kilo: 'kilos',
  ounce: 'ounces',
  pound: 'pounds',
  'fluid ounce': 'fluid ounces',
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
  return Number.isFinite(factor) && factor > 0 && Math.abs(factor - 1) >= SCALE_EPS - 1e-12;
}

export function clampScaleFactor(factor: number): number {
  if (!Number.isFinite(factor) || factor <= 0) return 1;
  return Math.min(MAX_SCALE_FACTOR, Math.max(MIN_SCALE_FACTOR, factor));
}

export function formatScaleFactor(factor: number): string {
  if (!Number.isFinite(factor) || factor <= 0) return '1×';
  const base = formatKitchenNumber(factor, false);
  if (isScaled(factor) && base === '1') {
    const fixed3 = formatFixedDecimal(factor, 3);
    return `${fixed3 === '1' ? formatFixedDecimal(factor, 4) : fixed3}×`;
  }
  return `${base}×`;
}

function matchCase(source: string, target: string): string {
  if (source === source.toUpperCase()) return target.toUpperCase();
  if (source[0] === source[0].toUpperCase()) return target[0].toUpperCase() + target.slice(1);
  return target;
}

function stripThousandsCommas(raw: string): string {
  return raw.replace(/(?<![\d.,])\d{1,3}(?:,\d{3})+(?=\.\d+|(?![\d,]))/g, (m) => m.replace(/,/g, ''));
}

function normalizeNumericInput(raw: string): string {
  return stripThousandsCommas(raw.trim()).replace(/(^|[\s\-–—]|to)\.(\d+)/gi, '$10.$2');
}

export function parseScaleNumberInput(raw: string): number | null {
  return parseKitchenNumber(normalizeNumericInput(raw));
}

function parseUpperBound(rawAmount: string): number | null {
  const s = normalizeNumericInput(rawAmount);
  if (/^\d+-\d+\/\d+$/.test(s)) return parseKitchenNumber(s);
  const rm = s.match(RANGE_PARSE_RE);
  if (rm) {
    const lo = parseKitchenNumber(rm[1]);
    const hi = parseKitchenNumber(rm[2]);
    return lo !== null && hi !== null && lo >= 0 && hi >= lo ? hi : null;
  }
  const single = parseKitchenNumber(s);
  return single !== null && single >= 0 ? single : null;
}

function inflectUnitForDisplayAmount(rawUnit: string, scaledDisplayAmount: string): string {
  const upper = parseUpperBound(scaledDisplayAmount);
  if (upper === null) return rawUnit;
  const lower = rawUnit.toLowerCase().replace(/\s+/g, ' ');
  const wantPlural = upper === 0 || upper > 1 + STEP_EPS;
  if (wantPlural && lower in SINGULAR_TO_PLURAL) return matchCase(rawUnit, SINGULAR_TO_PLURAL[lower]);
  if (!wantPlural && lower in PLURAL_TO_SINGULAR) return matchCase(rawUnit, PLURAL_TO_SINGULAR[lower]);
  return rawUnit;
}

function scaleCleanAmount(raw: string, factor: number, unit: string): string {
  const trimmed = raw.trim();
  const normalized = normalizeNumericInput(trimmed);
  const scaled = scaleAmountText(normalized, factor, unit);
  return scaled === normalized ? trimmed : scaled;
}

function scaleRangeWithSep(loRaw: string, sep: string, hiRaw: string, factor: number, unit: string): string {
  const lo = scaleCleanAmount(loRaw, factor, unit);
  const hi = scaleCleanAmount(hiRaw, factor, unit);
  const outSep = /to/i.test(sep) ? ' to ' : '–';
  return `${lo}${outSep}${hi}`;
}

function isInsideParens(text: string, index: number): boolean {
  let depth = 0;
  for (let i = 0; i < index; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && depth > 0) depth--;
  }
  return depth > 0;
}

interface ServingsCandidate {
  start: number;
  end: number;
  inParens: boolean;
  numA: number;
  numB: number | null;
  sep: string;
  wordSpace: string;
  word: string;
}

function parseServingsMatch(servings: string, m: RegExpExecArray): ServingsCandidate | null {
  const start = m.index;
  const end = start + m[0].length;
  if (SERVINGS_DIM_PREFIX_RE.test(servings.slice(Math.max(0, start - 16), start))) return null;
  const [, rawA, sep = '', rawB, wordSpace = '', word = ''] = m;
  const numA = parseScaleNumberInput(rawA);
  if (numA === null || numA <= 0) return null;

  const endHasSkipUnit = !word && SERVINGS_SKIP_UNIT_RE.test(servings.slice(end, end + 24));
  if (rawB) {
    const numB = parseScaleNumberInput(rawB);
    if (!endHasSkipUnit && numB !== null && numB >= numA) {
      return { start, end, inParens: isInsideParens(servings, start), numA, numB, sep, wordSpace, word };
    }
    // Retry rawA alone when a range fused a yield with a dash-separated per-item size (e.g. "Serves 4 — 1 cup each").
    const aEnd = start + rawA.length;
    if (!SERVINGS_SKIP_UNIT_RE.test(servings.slice(aEnd, aEnd + 24))) {
      return { start, end: aEnd, inParens: isInsideParens(servings, start), numA, numB: null, sep: '', wordSpace: '', word: '' };
    }
    return null;
  }
  if (endHasSkipUnit) return null;
  return { start, end, inParens: isInsideParens(servings, start), numA, numB: null, sep: '', wordSpace, word };
}

function findPrimaryServingsCandidate(servings: string): ServingsCandidate | null {
  if (!servings.trim() || servings.length > 500) return null;
  SERVINGS_TOKEN_RE.lastIndex = 0;
  const candidates: ServingsCandidate[] = [];
  let m: RegExpExecArray | null;
  while ((m = SERVINGS_TOKEN_RE.exec(servings)) !== null) {
    const cand = parseServingsMatch(servings, m);
    if (cand) candidates.push(cand);
  }
  return candidates.find((c) => !c.inParens) ?? candidates[0] ?? null;
}

export function extractPrimaryServings(servings: string | undefined): number | null {
  if (!servings) return null;
  return findPrimaryServingsCandidate(servings)?.numA ?? null;
}

export function scaleServingsText(servings: string, factor: number): string {
  if (!servings.trim() || !isScaled(factor)) return servings;
  const chosen = findPrimaryServingsCandidate(servings);
  if (!chosen) return servings;
  const scaledAmt = chosen.numB !== null
    ? `${formatKitchenNumber(chosen.numA * factor, false)}${/to/i.test(chosen.sep) ? ' to ' : '–'}${formatKitchenNumber(chosen.numB * factor, false)}`
    : formatKitchenNumber(chosen.numA * factor, false);
  const replacement = chosen.word
    ? `${scaledAmt}${chosen.wordSpace || ' '}${inflectUnitForDisplayAmount(chosen.word, scaledAmt)}`
    : scaledAmt;
  return servings.slice(0, chosen.start) + replacement + servings.slice(chosen.end);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function unitDimension(rawUnit: string): 'mass' | 'volume' {
  const key = rawUnit.trim().toLowerCase().replace(/\.$/, '').replace(/\s+/g, ' ');
  return MASS_UNIT_KEYS.has(key) ? 'mass' : 'volume';
}

function isBlockedInlineUnit(rawUnit: string): boolean {
  return rawUnit === 'l' || rawUnit === 'G';
}

function hasRateSuffix(after: string): boolean {
  const m = SKIP_PER_WORD_SUFFIX_RE.exec(after);
  if (!m) return false;
  return !RATE_TIME_UNIT_RE.test(m[1]);
}

function shouldSkipInlineContext(text: string, start: number, end: number): boolean {
  const prefix = text.slice(Math.max(0, start - 16), start);
  if (SKIP_RATE_PREFIX_RE.test(prefix)) return true;
  const after = text.slice(end, end + 56);
  return (
    SKIP_PER_ITEM_SUFFIX_RE.test(after) ||
    hasRateSuffix(after) ||
    SKIP_SLASH_RATE_RE.test(after) ||
    SKIP_CONTAINER_SUFFIX_RE.test(after)
  );
}

interface SpanReplacement {
  start: number;
  end: number;
  value: string;
}

function formatScaledUnitSeg(
  amtA: string, sep: string | undefined, amtB: string | undefined, space: string, rawUnit: string, dot: string, factor: number
): string {
  const scaledAmt = amtB ? scaleRangeWithSep(amtA, sep ?? '-', amtB, factor, rawUnit) : scaleCleanAmount(amtA, factor, rawUnit);
  return `${scaledAmt}${space}${inflectUnitForDisplayAmount(rawUnit, scaledAmt)}${dot}`;
}

function matchSlashChain(
  text: string,
  firstEnd: number,
  firstUnit: string,
  firstBlocked: boolean,
  factor: number
): { end: number; suffix: string; blockBoth: boolean } | null {
  let cursor = firstEnd;
  let suffix = '';
  let blockBoth = firstBlocked;
  let matchedAny = false;
  for (let i = 0; i < 4; i++) {
    const m = FOLLOW_SLASH_SEG_RE.exec(text.slice(cursor, cursor + 80));
    if (!m) break;
    matchedAny = true;
    const [full, sep, amtA, rSep, amtB, sp, unit2] = m;
    cursor += full.length;
    if (isBlockedInlineUnit(unit2) || unitDimension(firstUnit) !== unitDimension(unit2)) {
      blockBoth = true;
    } else if (!blockBoth) {
      const dot = full.endsWith('.') ? '.' : '';
      suffix += `${sep}${formatScaledUnitSeg(amtA, rSep, amtB, sp, unit2, dot, factor)}`;
    }
  }
  return matchedAny ? { end: cursor, suffix: blockBoth ? '' : suffix, blockBoth } : null;
}

function tryPairedExtension(
  text: string,
  firstEnd: number,
  firstUnit: string,
  hasRangeLeft: boolean,
  factor: number
): { end: number; suffix: string; blockBoth: boolean } | null {
  const slash = matchSlashChain(text, firstEnd, firstUnit, false, factor);
  if (slash) return slash;

  const tail = text.slice(firstEnd, firstEnd + 80);
  const paren = FOLLOW_PAREN_UNIT_RE.exec(tail);
  if (paren) {
    const [full, open, amtA, rSep, amtB, sp, unit2, close] = paren;
    if (!isBlockedInlineUnit(unit2)) {
      const dot = full.slice(0, -close.length).endsWith('.') ? '.' : '';
      return {
        end: firstEnd + full.length,
        suffix: `${open}${formatScaledUnitSeg(amtA, rSep, amtB, sp, unit2, dot, factor)}${close}`,
        blockBoth: false,
      };
    }
  }

  if (hasRangeLeft) return null;
  const dual = FOLLOW_DUAL_UNIT_RE.exec(tail);
  if (dual) {
    const [full, sep, amt2, sp2, unit2] = dual;
    if (!isBlockedInlineUnit(unit2) && unitDimension(firstUnit) === unitDimension(unit2)) {
      const dot2 = full.endsWith('.') ? '.' : '';
      return { end: firstEnd + full.length, suffix: `${sep}${formatScaledUnitSeg(amt2, undefined, undefined, sp2, unit2, dot2, factor)}`, blockBoth: false };
    }
  }
  return null;
}

function shouldDropRangeLeft(prefix: string, rawA: string, rawB: string): boolean {
  if (PROSE_LABEL_PREFIX_RE.test(prefix)) return true;
  const numA = parseScaleNumberInput(rawA);
  const numB = parseScaleNumberInput(rawB);
  return numA !== null && numB !== null && numB < numA;
}

function resolveMatchBounds(text: string, m: RegExpExecArray) {
  const [full, rawA, sep, rawB, space, rawUnit] = m;
  const prefix = text.slice(Math.max(0, m.index - 16), m.index);
  const dropLeft = Boolean(rawB && shouldDropRangeLeft(prefix, rawA, rawB));
  return {
    start: dropLeft ? m.index + rawA.length + sep.length : m.index,
    end: m.index + full.length,
    leftAmt: dropLeft ? rawB : rawA,
    rightAmt: dropLeft ? undefined : rawB,
    sep: sep ?? '',
    space,
    rawUnit,
    dot: full.endsWith('.') ? '.' : '',
  };
}

function collectMeasurementReplacements(
  text: string,
  factor: number
): { replacements: SpanReplacement[]; blocked: Array<{ start: number; end: number }> } {
  const replacements: SpanReplacement[] = [];
  const blocked: Array<{ start: number; end: number }> = [];
  INLINE_MEASUREMENT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_MEASUREMENT_RE.exec(text)) !== null) {
    const b = resolveMatchBounds(text, m);
    if (isBlockedInlineUnit(b.rawUnit)) {
      const blockedSlash = matchSlashChain(text, b.end, b.rawUnit, true, factor);
      if (blockedSlash) {
        INLINE_MEASUREMENT_RE.lastIndex = blockedSlash.end;
        blocked.push({ start: b.start, end: blockedSlash.end });
      }
      continue;
    }
    const pair = tryPairedExtension(text, b.end, b.rawUnit, Boolean(b.rightAmt), factor);
    const finalEnd = pair ? pair.end : b.end;
    if (pair) INLINE_MEASUREMENT_RE.lastIndex = finalEnd;
    if (pair?.blockBoth || shouldSkipInlineContext(text, b.start, finalEnd)) {
      blocked.push({ start: b.start, end: finalEnd });
      continue;
    }
    const baseStr = formatScaledUnitSeg(b.leftAmt, b.sep, b.rightAmt, b.space, b.rawUnit, b.dot, factor);
    const value = `${baseStr}${pair ? pair.suffix : ''}`;
    if (value !== text.slice(b.start, finalEnd)) {
      replacements.push({ start: b.start, end: finalEnd, value });
    }
  }
  return { replacements, blocked };
}

function applyReplacements(text: string, replacements: SpanReplacement[]): string {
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
  return applyReplacements(text, collectMeasurementReplacements(text, factor).replacements);
}

function overlapsExisting(start: number, end: number, spans: Array<{ start: number; end: number }>): boolean {
  return spans.some((s) => start < s.end && end > s.start);
}

function isInlineHandledUnit(unit: string): boolean {
  return Boolean(unit) && EXPLICIT_CULINARY_UNIT_RE.test(unit) && !isBlockedInlineUnit(unit);
}

function collectLinkedCountReplacements(
  text: string,
  ing: IngredientItem,
  factor: number,
  occupied: Array<{ start: number; end: number }>
): SpanReplacement[] {
  const rawAmt = ing.amount.trim();
  const unit = ing.unit.trim();
  const item = ing.item.trim();
  if (!rawAmt || !item || isInlineHandledUnit(unit)) return [];
  const upper = parseUpperBound(rawAmt);
  if (upper === null || upper <= 0) return [];

  const scaledAmt = scaleCleanAmount(rawAmt, factor, unit);
  if (scaledAmt === rawAmt) return [];

  const amtEsc = escapeRegExp(rawAmt);
  const itemEsc = escapeRegExp(item);
  const pattern = unit
    ? `(?<![\\w.,\\-–—])(?<!\\d/)(${amtEsc})([ \\t]+)(${escapeRegExp(unit)})([ \\t]+(?:of[ \\t]+)?${itemEsc})(?!\\w)(?![-–—])`
    : `(?<![\\w.,\\-–—])(?<!\\d/)(${amtEsc})([ \\t]+)(${itemEsc})(?!\\w)(?![-–—])`;
  const re = new RegExp(pattern, 'gi');
  const found: SpanReplacement[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const prevSlice = text.slice(Math.max(0, start - 16), start);
    if (LINKED_PREV_RANGE_RE.test(prevSlice)) continue;
    if (overlapsExisting(start, end, occupied) || shouldSkipInlineContext(text, start, end)) continue;
    const value = unit
      ? `${scaledAmt}${match[2]}${inflectUnitForDisplayAmount(match[3], scaledAmt)}${match[4]}`
      : `${scaledAmt}${match[2]}${match[3]}`;
    found.push({ start, end, value });
    occupied.push({ start, end });
  }
  return found;
}

export function scalePrepTaskText(task: PrepTaskItem, ingredients: IngredientItem[], factor: number): string {
  if (!task.text || !isScaled(factor)) return task.text;
  const { replacements, blocked } = collectMeasurementReplacements(task.text, factor);
  const occupied = [...replacements, ...blocked];
  const linkedIds = new Set(task.ingredient_ids ?? []);
  const linked = linkedIds.size > 0 ? ingredients.filter((i) => linkedIds.has(i.id)) : ingredients;
  for (const ing of linked) {
    replacements.push(...collectLinkedCountReplacements(task.text, ing, factor, occupied));
  }
  return applyReplacements(task.text, replacements);
}

export function scaleIngredientItem(ing: IngredientItem, factor: number): IngredientItem {
  if (!isScaled(factor)) return ing;
  const trimmedAmt = ing.amount.trim();
  const scaledAmt = trimmedAmt ? scaleCleanAmount(ing.amount, factor, ing.unit) : ing.amount;
  const trimmedUnit = ing.unit.trim();
  const didScaleAmt = Boolean(trimmedAmt && scaledAmt !== trimmedAmt);
  return {
    ...ing,
    amount: scaledAmt,
    unit: trimmedUnit && didScaleAmt ? inflectUnitForDisplayAmount(trimmedUnit, scaledAmt) : ing.unit,
    notes: ing.notes ? scaleInlineMeasurements(ing.notes, factor) : ing.notes,
  };
}

export function stepTargetServings(current: number, delta: 1 | -1, min: number, max: number): number {
  if (!Number.isFinite(current) || current <= 0) return min;
  const next = delta > 0
    ? (current < 1 - STEP_EPS ? 1 : Math.floor(current + STEP_EPS) + 1)
    : (current > 1 + STEP_EPS ? Math.ceil(current - STEP_EPS) - 1 : Math.abs(current - 1) <= STEP_EPS ? 0.5 : current / 2);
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
