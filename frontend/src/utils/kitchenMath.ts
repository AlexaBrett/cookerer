export type KitchenUnit =
  | 'mg' | 'g' | 'kg' | 'oz' | 'lb'
  | 'ml' | 'l' | 'tsp' | 'tbsp' | 'fl oz' | 'cup' | 'metric cup' | 'pt' | 'uk pt' | 'qt'
  | 'c' | 'f';

export interface KitchenUnitOption {
  id: KitchenUnit;
  label: string;
  group: 'weight' | 'volume' | 'temp';
}

export const KITCHEN_UNIT_OPTIONS: readonly KitchenUnitOption[] = [
  { id: 'mg', label: 'mg', group: 'weight' },
  { id: 'g', label: 'g (grams)', group: 'weight' },
  { id: 'kg', label: 'kg', group: 'weight' },
  { id: 'oz', label: 'oz', group: 'weight' },
  { id: 'lb', label: 'lb', group: 'weight' },
  { id: 'ml', label: 'ml', group: 'volume' },
  { id: 'l', label: 'L (litres)', group: 'volume' },
  { id: 'tsp', label: 'tsp', group: 'volume' },
  { id: 'tbsp', label: 'tbsp', group: 'volume' },
  { id: 'fl oz', label: 'US fl oz', group: 'volume' },
  { id: 'cup', label: 'US cup (237 ml)', group: 'volume' },
  { id: 'metric cup', label: 'Metric cup (250 ml)', group: 'volume' },
  { id: 'pt', label: 'US pint (473 ml)', group: 'volume' },
  { id: 'uk pt', label: 'UK pint (568 ml)', group: 'volume' },
  { id: 'qt', label: 'US quart (946 ml)', group: 'volume' },
  { id: 'c', label: '°C (Celsius)', group: 'temp' },
  { id: 'f', label: '°F (Fahrenheit)', group: 'temp' },
] as const;

export interface IngredientDensityOption {
  id: string;
  label: string;
  gramsPerCup: number;
}

const US_CUP_ML = 236.5882365;
const METRIC_CUP_ML = 250.0;

// Aligned 1:1 with backend/app/services/kitchen_math/densities.py (USDA FoodData Central & King Arthur Baking).
export const INGREDIENT_DENSITIES: readonly IngredientDensityOption[] = [
  { id: 'water', label: 'Water', gramsPerCup: US_CUP_ML },
  { id: 'milk', label: 'Milk', gramsPerCup: 244 },
  { id: 'stock', label: 'Stock / Broth', gramsPerCup: 240 },
  { id: 'flour_ap', label: 'All-purpose / Plain flour', gramsPerCup: 120 },
  { id: 'flour_00', label: '00 pizza / pasta flour', gramsPerCup: 120 },
  { id: 'flour_self_raising', label: 'Self-raising flour', gramsPerCup: 120 },
  { id: 'flour_bread', label: 'Bread / Strong flour', gramsPerCup: 127 },
  { id: 'flour_whole', label: 'Whole wheat / Wholemeal flour', gramsPerCup: 120 },
  { id: 'flour_cake', label: 'Cake flour', gramsPerCup: 114 },
  { id: 'flour_almond', label: 'Almond flour / Ground almonds', gramsPerCup: 96 },
  { id: 'flour_rice', label: 'Rice flour', gramsPerCup: 158 },
  { id: 'flour_gram', label: 'Gram / Chickpea flour', gramsPerCup: 92 },
  { id: 'flour_oat', label: 'Oat flour', gramsPerCup: 92 },
  { id: 'flour_potato', label: 'Potato flour', gramsPerCup: 160 },
  { id: 'semolina', label: 'Semolina', gramsPerCup: 167 },
  { id: 'cornmeal', label: 'Cornmeal / Polenta', gramsPerCup: 150 },
  { id: 'sugar_white', label: 'Granulated / Caster sugar', gramsPerCup: 200 },
  { id: 'sugar_brown', label: 'Brown sugar (packed)', gramsPerCup: 213 },
  { id: 'sugar_icing', label: 'Icing / Powdered sugar', gramsPerCup: 120 },
  { id: 'butter', label: 'Butter', gramsPerCup: 227 },
  { id: 'ghee', label: 'Ghee', gramsPerCup: 205 },
  { id: 'oil_olive', label: 'Olive oil', gramsPerCup: 216 },
  { id: 'oil_coconut', label: 'Coconut oil', gramsPerCup: 218 },
  { id: 'oil_neutral', label: 'Vegetable / Neutral oil', gramsPerCup: 218 },
  { id: 'cream', label: 'Heavy / Double cream', gramsPerCup: 238 },
  { id: 'cream_single', label: 'Single cream', gramsPerCup: 240 },
  { id: 'cream_coconut', label: 'Coconut cream', gramsPerCup: 240 },
  { id: 'cream_whipped', label: 'Whipped cream', gramsPerCup: 120 },
  { id: 'ice_cream', label: 'Ice cream', gramsPerCup: 132 },
  { id: 'sour_cream', label: 'Sour cream / Crème fraîche', gramsPerCup: 230 },
  { id: 'cream_cheese', label: 'Cream cheese', gramsPerCup: 232 },
  { id: 'yoghurt', label: 'Yoghurt', gramsPerCup: 245 },
  { id: 'buttermilk', label: 'Buttermilk', gramsPerCup: 245 },
  { id: 'coconut_milk', label: 'Coconut milk', gramsPerCup: 240 },
  { id: 'evaporated_milk', label: 'Evaporated milk', gramsPerCup: 252 },
  { id: 'condensed_milk', label: 'Sweetened condensed milk', gramsPerCup: 306 },
  { id: 'milk_powder_whole', label: 'Whole dry milk powder', gramsPerCup: 128 },
  { id: 'milk_powder_nonfat', label: 'Nonfat dry milk powder', gramsPerCup: 120 },
  { id: 'milk_powder_instant', label: 'Instant nonfat dry milk', gramsPerCup: 68 },
  { id: 'honey', label: 'Honey', gramsPerCup: 340 },
  { id: 'maple_syrup', label: 'Maple syrup', gramsPerCup: 315 },
  { id: 'golden_syrup', label: 'Golden syrup', gramsPerCup: 336 },
  { id: 'rice', label: 'Uncooked rice (basmati/long-grain)', gramsPerCup: 185 },
  { id: 'rice_risotto', label: 'Uncooked risotto / Arborio rice', gramsPerCup: 200 },
  { id: 'rice_cooked', label: 'Cooked white rice', gramsPerCup: 158 },
  { id: 'rice_cooked_brown', label: 'Cooked brown rice', gramsPerCup: 195 },
  { id: 'oats', label: 'Rolled oats', gramsPerCup: 90 },
  { id: 'oats_steel_cut', label: 'Steel-cut oats', gramsPerCup: 156 },
  { id: 'breadcrumbs_dry', label: 'Dry breadcrumbs', gramsPerCup: 108 },
  { id: 'breadcrumbs_panko', label: 'Panko breadcrumbs', gramsPerCup: 60 },
  { id: 'breadcrumbs_fresh', label: 'Fresh soft breadcrumbs', gramsPerCup: 45 },
  { id: 'cocoa', label: 'Cocoa powder', gramsPerCup: 85 },
  { id: 'cornflour', label: 'Cornstarch / Cornflour', gramsPerCup: 128 },
  { id: 'salt_fine', label: 'Fine table / sea salt', gramsPerCup: 288 },
  { id: 'salt_kosher_dc', label: 'Kosher salt (Diamond Crystal)', gramsPerCup: 128 },
  { id: 'salt_kosher_morton', label: 'Kosher salt (Morton)', gramsPerCup: 240 },
  { id: 'salt_coarse', label: 'Coarse sea salt', gramsPerCup: 230 },
  { id: 'salt_flaky', label: 'Flaky sea salt (Maldon)', gramsPerCup: 120 },
  { id: 'baking_powder', label: 'Baking powder', gramsPerCup: 192 },
  { id: 'baking_soda', label: 'Baking soda', gramsPerCup: 220 },
  { id: 'parmesan', label: 'Grated parmesan', gramsPerCup: 100 },
  { id: 'parmesan_shredded', label: 'Shredded parmesan', gramsPerCup: 80 },
  { id: 'tomato_paste', label: 'Tomato purée / paste', gramsPerCup: 262 },
  { id: 'peanut_butter', label: 'Peanut butter', gramsPerCup: 258 },
  { id: 'almond_butter', label: 'Almond butter', gramsPerCup: 250 },
] as const;

const MASS_TO_GRAMS: Partial<Record<KitchenUnit, number>> = {
  mg: 0.001, g: 1, kg: 1000, oz: 28.349523125, lb: 453.59237,
};

const VOLUME_TO_ML: Partial<Record<KitchenUnit, number>> = {
  ml: 1,
  l: 1000,
  tsp: 4.92892159375,
  tbsp: 14.78676478125,
  'fl oz': 29.5735295625,
  cup: US_CUP_ML,
  'metric cup': METRIC_CUP_ML,
  pt: 473.176473,
  'uk pt': 568.26125,
  qt: 946.352946,
};

const UNIT_DISPLAY_LABELS: Partial<Record<KitchenUnit, string>> = {
  l: 'L',
  'fl oz': 'US fl oz',
  cup: 'US cup',
  'metric cup': 'metric cup',
  pt: 'US pt',
  'uk pt': 'UK pt',
  qt: 'US qt',
  c: '°C',
  f: '°F',
};

export function formatUnitLabel(unit: KitchenUnit): string {
  return UNIT_DISPLAY_LABELS[unit] ?? unit;
}

const UNICODE_FRACS: Record<string, number> = {
  '¼': 0.25, '½': 0.5, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3,
  '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875,
  '⅕': 0.2, '⅖': 0.4, '⅗': 0.6, '⅘': 0.8, '⅙': 1 / 6, '⅚': 5 / 6,
};

const FRAC_LABELS: readonly [number, string][] = [
  [0.125, '1/8'], [0.25, '1/4'], [1 / 3, '1/3'], [0.375, '3/8'],
  [0.5, '1/2'], [0.625, '5/8'], [2 / 3, '2/3'], [0.75, '3/4'], [0.875, '7/8'],
];

const NUM_TOKEN = '(?:\\d+[ \\t]+\\d+/\\d+|\\d+-\\d+/\\d+|\\d+/\\d+|\\d+[ \\t]*[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|[¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚]|\\d+(?:\\.\\d+)?)';
const RANGE_RE = new RegExp(`^(${NUM_TOKEN})(?:\\s*[-–—]\\s*|\\s+to\\s+)(${NUM_TOKEN})$`, 'i');

export function parseKitchenNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s || s.length > 24 || s.includes('_')) return null;
  if (s in UNICODE_FRACS) return UNICODE_FRACS[s];
  const mixedUnicode = s.match(/^(\d+)[ \t]*([¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚])$/);
  if (mixedUnicode) return Number(mixedUnicode[1]) + UNICODE_FRACS[mixedUnicode[2]];
  const mixedFrac = s.match(/^(\d+)(?:[ \t]+|-)(\d+)\/(\d+)$/);
  if (mixedFrac) {
    const d = Number(mixedFrac[3]);
    const val = d > 0 ? Number(mixedFrac[1]) + Number(mixedFrac[2]) / d : NaN;
    return Number.isFinite(val) ? val : null;
  }
  const simpleFrac = s.match(/^(\d+)\/(\d+)$/);
  if (simpleFrac) {
    const d = Number(simpleFrac[2]);
    const val = d > 0 ? Number(simpleFrac[1]) / d : NaN;
    return Number.isFinite(val) ? val : null;
  }
  if (!/^-?\d+(?:\.\d+)?$/.test(s)) return null;
  const val = Number(s);
  return Number.isFinite(val) ? val : null;
}

export function formatFixedDecimal(val: number, decimals: number): string {
  if (!Number.isFinite(val)) return '0';
  const neg = val < 0;
  const [coeff, expStr] = String(Math.abs(val)).toLowerCase().split('e');
  const exp = expStr ? Number(expStr) : 0;
  const [intPart, fracPart = ''] = coeff.split('.');
  const digits = intPart + fracPart;
  const shift = decimals - fracPart.length + exp;
  const scaled = shift >= 0 ? digits + '0'.repeat(shift) : digits;
  const cut = shift >= 0 ? scaled.length : digits.length + shift;
  const head = cut > 0 ? scaled.slice(0, cut) : '0';
  const roundUp = cut >= 0 && cut < scaled.length && Number(scaled[cut]) >= 5;
  const roundedInt = String(BigInt(head) + (roundUp ? 1n : 0n));
  const padded = decimals > 0 ? roundedInt.padStart(decimals + 1, '0') : roundedInt;
  const text = decimals > 0
    ? `${padded.slice(0, -decimals)}.${padded.slice(-decimals)}`.replace(/\.?0+$/, '')
    : padded;
  return text === '' || text === '0' ? '0' : neg ? `-${text}` : text;
}

export function formatKitchenNumber(val: number, allowFractions = true): string {
  if (!Number.isFinite(val)) return '';
  if (val === 0) return '0';
  const nearest = Number(formatFixedDecimal(val, 0));
  if (nearest !== 0 && Math.abs(val - nearest) < 0.015) return String(nearest);
  if (allowFractions && val > 0 && val < 10) {
    const whole = Math.floor(val);
    const frac = val - whole;
    let bestSym = '';
    let bestErr = Infinity;
    for (const [target, sym] of FRAC_LABELS) {
      const err = Math.abs(frac - target);
      if (err < bestErr) { bestErr = err; bestSym = sym; }
    }
    if (bestErr < Math.min(0.02, val * 0.05)) return whole > 0 ? `${whole} ${bestSym}` : bestSym;
  }
  if (Math.abs(val) < 0.1) {
    const exp = Math.floor(Math.log10(Math.abs(val)));
    const decimals = Math.max(2, Math.min(8, 2 - exp));
    return formatFixedDecimal(val, decimals);
  }
  return formatFixedDecimal(val, Math.abs(val) >= 10 ? 1 : 2);
}

export function isCrossMassVolume(from: KitchenUnit, to: KitchenUnit): boolean {
  return Boolean((from in MASS_TO_GRAMS && to in VOLUME_TO_ML) || (from in VOLUME_TO_ML && to in MASS_TO_GRAMS));
}

export interface ConvertedOutput {
  value: number;
  formatted: string;
  unitLabel: string;
  note?: string;
}

function isTempUnit(u: KitchenUnit): u is 'c' | 'f' {
  return u === 'c' || u === 'f';
}

function isValidTempRange(amount: number, unit: 'c' | 'f'): boolean {
  return unit === 'c' ? amount >= -273.15 && amount <= 2000 : amount >= -459.67 && amount <= 3632;
}

function convertTempValue(amount: number, from: KitchenUnit, to: KitchenUnit): ConvertedOutput | null {
  if (!isTempUnit(from) || !isTempUnit(to) || !isValidTempRange(amount, from)) return null;
  const val = from === to ? amount : from === 'c' ? (amount * 9) / 5 + 32 : ((amount - 32) * 5) / 9;
  const unitLabel = formatUnitLabel(to);
  const isOven = to === 'c' ? val >= 110 && val <= 300 : val >= 225 && val <= 572;
  return {
    value: val,
    formatted: formatFixedDecimal(val, 1),
    unitLabel,
    note: from !== to && isOven ? `Oven ~${Number(formatFixedDecimal(val / 5, 0)) * 5}${unitLabel}` : undefined,
  };
}

function convertDensityValue(
  amount: number,
  from: KitchenUnit,
  to: KitchenUnit,
  densityId: string,
  useFractions: boolean
): ConvertedOutput | null {
  const density = INGREDIENT_DENSITIES.find((d) => d.id === densityId);
  if (!density) return null;
  const gPerMl = density.gramsPerCup / US_CUP_ML;
  const val = from in VOLUME_TO_ML
    ? (amount * VOLUME_TO_ML[from]! * gPerMl) / MASS_TO_GRAMS[to]!
    : (amount * MASS_TO_GRAMS[from]!) / (gPerMl * VOLUME_TO_ML[to]!);
  const cupGramsLabel = formatFixedDecimal(density.gramsPerCup, 1);
  return {
    value: val,
    formatted: formatKitchenNumber(val, useFractions),
    unitLabel: formatUnitLabel(to),
    note: `${density.label} (${cupGramsLabel} g/US cup)`,
  };
}

const FRACTION_UNITS = new Set<KitchenUnit>(['cup', 'metric cup', 'tbsp', 'tsp']);

export function convertKitchenValue(
  amount: number,
  from: KitchenUnit,
  to: KitchenUnit,
  densityId = 'water'
): ConvertedOutput | null {
  if (!Number.isFinite(amount)) return null;
  if (isTempUnit(from) || isTempUnit(to)) return convertTempValue(amount, from, to);
  if (amount < 0 || amount > 1e7) return null;
  const useFractions = FRACTION_UNITS.has(to);
  const unitLabel = formatUnitLabel(to);
  if (from in MASS_TO_GRAMS && to in MASS_TO_GRAMS) {
    const val = (amount * MASS_TO_GRAMS[from]!) / MASS_TO_GRAMS[to]!;
    return { value: val, formatted: formatKitchenNumber(val, useFractions), unitLabel };
  }
  if (from in VOLUME_TO_ML && to in VOLUME_TO_ML) {
    const val = (amount * VOLUME_TO_ML[from]!) / VOLUME_TO_ML[to]!;
    return { value: val, formatted: formatKitchenNumber(val, useFractions), unitLabel };
  }
  return convertDensityValue(amount, from, to, densityId, useFractions);
}

const METRIC_UNIT_TOKENS = new Set([
  'mg', 'milligram', 'milligrams', 'g', 'gram', 'grams', 'gr', 'kg', 'kilogram', 'kilograms', 'kilo', 'kilos',
  'ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres', 'l', 'liter', 'liters', 'litre', 'litres',
]);

export function scaleAmountText(rawAmount: string, factor: number, unit = ''): string {
  const s = rawAmount.trim();
  if (!s || !Number.isFinite(factor) || factor <= 0) return rawAmount;
  const allowFractions = !METRIC_UNIT_TOKENS.has(unit.trim().toLowerCase().replace(/\.$/, ''));
  if (/^\d+-\d+\/\d+$/.test(s)) {
    const num = parseKitchenNumber(s);
    return num !== null ? formatKitchenNumber(num * factor, allowFractions) : rawAmount;
  }
  const rangeMatch = s.match(RANGE_RE);
  if (rangeMatch) {
    const lo = parseKitchenNumber(rangeMatch[1]);
    const hi = parseKitchenNumber(rangeMatch[2]);
    if (lo !== null && hi !== null && lo >= 0 && hi >= lo) {
      return `${formatKitchenNumber(lo * factor, allowFractions)}–${formatKitchenNumber(hi * factor, allowFractions)}`;
    }
  }
  const num = parseKitchenNumber(s);
  return num !== null && num >= 0 ? formatKitchenNumber(num * factor, allowFractions) : rawAmount;
}
