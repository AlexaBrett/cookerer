export type KitchenUnit = 'g' | 'kg' | 'oz' | 'lb' | 'ml' | 'l' | 'tsp' | 'tbsp' | 'fl oz' | 'cup' | 'c' | 'f';

export interface KitchenUnitOption {
  id: KitchenUnit;
  label: string;
  group: 'weight' | 'volume' | 'temp';
}

export const KITCHEN_UNIT_OPTIONS: readonly KitchenUnitOption[] = [
  { id: 'g', label: 'g (grams)', group: 'weight' },
  { id: 'kg', label: 'kg', group: 'weight' },
  { id: 'oz', label: 'oz', group: 'weight' },
  { id: 'lb', label: 'lb', group: 'weight' },
  { id: 'ml', label: 'ml', group: 'volume' },
  { id: 'l', label: 'L (litres)', group: 'volume' },
  { id: 'tsp', label: 'tsp', group: 'volume' },
  { id: 'tbsp', label: 'tbsp', group: 'volume' },
  { id: 'fl oz', label: 'fl oz', group: 'volume' },
  { id: 'cup', label: 'US cup', group: 'volume' },
  { id: 'c', label: '°C (Celsius)', group: 'temp' },
  { id: 'f', label: '°F (Fahrenheit)', group: 'temp' },
] as const;

export interface IngredientDensityOption {
  id: string;
  label: string;
  gramsPerCup: number;
}

export const US_CUP_ML = 236.5882365;

export const INGREDIENT_DENSITIES: readonly IngredientDensityOption[] = [
  { id: 'water', label: 'Water / Stock / Milk', gramsPerCup: 240 },
  { id: 'flour_ap', label: 'All-purpose / Plain flour', gramsPerCup: 120 },
  { id: 'flour_bread', label: 'Bread / Strong flour', gramsPerCup: 127 },
  { id: 'flour_whole', label: 'Whole wheat / Wholemeal flour', gramsPerCup: 128 },
  { id: 'flour_almond', label: 'Almond flour / Ground almonds', gramsPerCup: 96 },
  { id: 'sugar_white', label: 'Granulated / Caster sugar', gramsPerCup: 200 },
  { id: 'sugar_brown', label: 'Brown sugar (packed)', gramsPerCup: 213 },
  { id: 'sugar_icing', label: 'Icing / Powdered sugar', gramsPerCup: 120 },
  { id: 'butter', label: 'Butter', gramsPerCup: 227 },
  { id: 'oil', label: 'Olive / Neutral oil', gramsPerCup: 218 },
  { id: 'cream', label: 'Heavy / Double cream', gramsPerCup: 238 },
  { id: 'yoghurt', label: 'Yoghurt / Sour cream', gramsPerCup: 245 },
  { id: 'honey', label: 'Honey / Golden syrup', gramsPerCup: 340 },
  { id: 'rice', label: 'Uncooked rice', gramsPerCup: 185 },
  { id: 'oats', label: 'Rolled oats', gramsPerCup: 90 },
  { id: 'cocoa', label: 'Cocoa powder', gramsPerCup: 85 },
  { id: 'cornflour', label: 'Cornstarch / Cornflour', gramsPerCup: 128 },
  { id: 'salt_fine', label: 'Fine table salt', gramsPerCup: 288 },
  { id: 'salt_kosher', label: 'Kosher salt', gramsPerCup: 144 },
  { id: 'parmesan', label: 'Grated parmesan', gramsPerCup: 100 },
  { id: 'tomato_paste', label: 'Tomato purée / paste', gramsPerCup: 262 },
] as const;

const MASS_TO_GRAMS: Partial<Record<KitchenUnit, number>> = {
  g: 1, kg: 1000, oz: 28.349523125, lb: 453.59237,
};

const VOLUME_TO_ML: Partial<Record<KitchenUnit, number>> = {
  ml: 1, l: 1000, tsp: 4.92892159375, tbsp: 14.78676478125, 'fl oz': 29.5735295625, cup: US_CUP_ML,
};

const UNICODE_FRACS: Record<string, number> = {
  '¼': 0.25, '½': 0.5, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3,
  '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875,
};

const FRAC_LABELS: readonly [number, string][] = [
  [0.125, '1/8'], [0.25, '1/4'], [1 / 3, '1/3'], [0.375, '3/8'],
  [0.5, '1/2'], [0.625, '5/8'], [2 / 3, '2/3'], [0.75, '3/4'], [0.875, '7/8'],
];

const NUM_TOKEN = '(?:\\d+\\s+\\d+/\\d+|\\d+/\\d+|\\d+\\s*[¼½¾⅓⅔⅛⅜⅝⅞]|[¼½¾⅓⅔⅛⅜⅝⅞]|\\d+(?:\\.\\d+)?)';
const RANGE_RE = new RegExp(`^(${NUM_TOKEN})\\s*[-–—]\\s*(${NUM_TOKEN})$`);

export function parseKitchenNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (s in UNICODE_FRACS) return UNICODE_FRACS[s];
  const mixedUnicode = s.match(/^(\d+)\s*([¼½¾⅓⅔⅛⅜⅝⅞])$/);
  if (mixedUnicode) return Number(mixedUnicode[1]) + UNICODE_FRACS[mixedUnicode[2]];
  const mixedFrac = s.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (mixedFrac) {
    const d = Number(mixedFrac[3]);
    return d > 0 ? Number(mixedFrac[1]) + Number(mixedFrac[2]) / d : null;
  }
  const simpleFrac = s.match(/^(\d+)\/(\d+)$/);
  if (simpleFrac) {
    const d = Number(simpleFrac[2]);
    return d > 0 ? Number(simpleFrac[1]) / d : null;
  }
  const val = Number(s);
  return Number.isFinite(val) ? val : null;
}

export function formatKitchenNumber(val: number, allowFractions = true): string {
  if (!Number.isFinite(val)) return '';
  if (val === 0) return '0';
  const nearest = Math.round(val);
  if (nearest !== 0 && Math.abs(val - nearest) < 0.015) return String(nearest);
  if (allowFractions && val > 0 && val < 10) {
    const whole = Math.floor(val);
    const frac = val - whole;
    for (const [target, sym] of FRAC_LABELS) {
      if (Math.abs(frac - target) < 0.03) return whole > 0 ? `${whole} ${sym}` : sym;
    }
  }
  if (Math.abs(val) < 0.1) return String(Number(val.toPrecision(3)));
  const decimals = Math.abs(val) >= 10 ? 1 : 2;
  return String(Number(val.toFixed(decimals)));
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

function convertTempValue(amount: number, from: KitchenUnit, to: KitchenUnit): ConvertedOutput | null {
  if ((from !== 'c' && from !== 'f') || (to !== 'c' && to !== 'f')) return null;
  const val = from === to ? amount : from === 'c' ? (amount * 9) / 5 + 32 : ((amount - 32) * 5) / 9;
  const unitLabel = to === 'c' ? '°C' : '°F';
  const ovenRounded = Math.round(val / 5) * 5;
  return {
    value: val,
    formatted: formatKitchenNumber(val, false),
    unitLabel,
    note: from !== to ? `Oven ~${ovenRounded}${unitLabel}` : undefined,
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
  return {
    value: val,
    formatted: formatKitchenNumber(val, useFractions),
    unitLabel: to,
    note: `${density.label} (${density.gramsPerCup} g/cup)`,
  };
}

export function convertKitchenValue(
  amount: number,
  from: KitchenUnit,
  to: KitchenUnit,
  densityId = 'water'
): ConvertedOutput | null {
  if (!Number.isFinite(amount)) return null;
  if (from === 'c' || from === 'f' || to === 'c' || to === 'f') {
    return convertTempValue(amount, from, to);
  }
  if (amount < 0) return null;
  const useFractions = to === 'cup' || to === 'tbsp' || to === 'tsp';
  if (from in MASS_TO_GRAMS && to in MASS_TO_GRAMS) {
    const val = (amount * MASS_TO_GRAMS[from]!) / MASS_TO_GRAMS[to]!;
    return { value: val, formatted: formatKitchenNumber(val, useFractions), unitLabel: to };
  }
  if (from in VOLUME_TO_ML && to in VOLUME_TO_ML) {
    const val = (amount * VOLUME_TO_ML[from]!) / VOLUME_TO_ML[to]!;
    return { value: val, formatted: formatKitchenNumber(val, useFractions), unitLabel: to };
  }
  return convertDensityValue(amount, from, to, densityId, useFractions);
}

export function scaleAmountText(rawAmount: string, factor: number): string {
  const s = rawAmount.trim();
  if (!s || !Number.isFinite(factor) || factor <= 0) return rawAmount;
  const rangeMatch = s.match(RANGE_RE);
  if (rangeMatch) {
    const lo = parseKitchenNumber(rangeMatch[1]);
    const hi = parseKitchenNumber(rangeMatch[2]);
    if (lo !== null && hi !== null) {
      return `${formatKitchenNumber(lo * factor)}–${formatKitchenNumber(hi * factor)}`;
    }
  }
  const num = parseKitchenNumber(s);
  return num !== null ? formatKitchenNumber(num * factor) : rawAmount;
}

export function parseBaseServings(servings: string | undefined): number | null {
  if (!servings) return null;
  const m = servings.match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) && val > 0 ? val : null;
}
