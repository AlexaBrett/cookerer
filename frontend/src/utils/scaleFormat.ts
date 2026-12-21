import { formatFixedDecimal, formatKitchenNumber, parseKitchenNumber, scaleAmountText } from './kitchenMath.ts';

export const SCALE_PRESETS = [0.5, 1, 1.5, 2, 3] as const;
export const MIN_SCALE_FACTOR = 0.1;
export const MAX_SCALE_FACTOR = 20;
const SCALE_EPS = 1e-4;
const STEP_EPS = 1e-6;

export const BASE_NUM_TOKEN =
  '(?:\\d+[ \\t]+\\d+/\\d+|\\d+-\\d+/\\d+|\\d+/\\d+|\\d+[ \\t]*[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?|\\.\\d+)';

const RANGE_PARSE_RE = new RegExp(
  `^(${BASE_NUM_TOKEN})(?:\\s*[-–—]\\s*|\\s+to\\s+)(${BASE_NUM_TOKEN})$`,
  'i'
);

const SERVINGS_DIM_PREFIX_RE = /\d[ \t]*[x×][ \t]*$/i;
const SERVINGS_TOKEN_RE = new RegExp(
  `(?<![\\w.,-])(?<!\\d/)(${BASE_NUM_TOKEN})(?:([ \\t]*(?:[-–—]|to)[ \\t]*)(${BASE_NUM_TOKEN}))?(?!\\w)(?![.,]\\d)(?!%)(?:([ \\t]+)(servings?|portions?)\\b)?`,
  'gi'
);
const SERVINGS_SKIP_UNIT_RE =
  /^(?:[ \t]*(?:(?:milligrams?|kilograms?|kilos?|grams?|mg|g|gr|kg|fluid[ \t]+ounces?|fl\.?[ \t]*oz|ounces?|oz|pounds?|lbs?|millilitres?|milliliters?|ml|litres?|liters?|L|cups?|tablespoons?|tbsps?|tbs|teaspoons?|tsps?|pints?|pts?|quarts?|qts?|cm|mm|in(?:ch(?:es)?)?|deg(?:rees?)?|min(?:utes?)?|hrs?|hours?)\b|°(?:[cf]\b)?|["”″]|[x×][ \t]*\d)|[-–—][a-zA-Z])/i;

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

export function parseUpperBound(rawAmount: string): number | null {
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

export function inflectUnitForDisplayAmount(rawUnit: string, scaledDisplayAmount: string): string {
  const upper = parseUpperBound(scaledDisplayAmount);
  if (upper === null) return rawUnit;
  const lower = rawUnit.toLowerCase().replace(/\s+/g, ' ');
  const wantPlural = upper === 0 || upper > 1 + STEP_EPS;
  if (wantPlural && lower in SINGULAR_TO_PLURAL) return matchCase(rawUnit, SINGULAR_TO_PLURAL[lower]);
  if (!wantPlural && lower in PLURAL_TO_SINGULAR) return matchCase(rawUnit, PLURAL_TO_SINGULAR[lower]);
  return rawUnit;
}

export function scaleCleanAmount(raw: string, factor: number, unit: string): string {
  const trimmed = raw.trim();
  const normalized = normalizeNumericInput(trimmed);
  const scaled = scaleAmountText(normalized, factor, unit);
  return scaled === normalized ? trimmed : scaled;
}

export function scaleRangeWithSep(loRaw: string, sep: string, hiRaw: string, factor: number, unit: string): string {
  const lo = scaleCleanAmount(loRaw, factor, unit);
  const hi = scaleCleanAmount(hiRaw, factor, unit);
  const outSep = /to/i.test(sep) ? ' to ' : '–';
  return `${lo}${outSep}${hi}`;
}

export function stepTargetServings(current: number, delta: 1 | -1, min: number, max: number): number {
  if (!Number.isFinite(current) || current <= 0) return min;
  const next = delta > 0
    ? (current < 1 - STEP_EPS ? 1 : Math.floor(current + STEP_EPS) + 1)
    : (current > 1 + STEP_EPS ? Math.ceil(current - STEP_EPS) - 1 : Math.abs(current - 1) <= STEP_EPS ? 0.5 : current / 2);
  return Math.min(max, Math.max(min, next));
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
