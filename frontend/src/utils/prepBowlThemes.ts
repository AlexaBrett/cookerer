import type { PrepBowlColor, PrepTaskItem, StepItem } from '../types/recipe';

export type ActiveBowlColor = Exclude<PrepBowlColor, ''>;

export interface BowlColorTheme {
  id: ActiveBowlColor;
  label: string;
  swatch: string;
  dot: string;
  cardBorder: string;
  headerBg: string;
  headerText: string;
  pill: string;
  checkBorder: string;
  checkFill: string;
}

export const BOWL_COLOR_ORDER: ActiveBowlColor[] = [
  'terracotta', 'amber', 'sage', 'teal', 'sky', 'indigo', 'plum', 'rose',
];

// Full static Tailwind class strings (required for Tailwind v4 static scanning)
export const BOWL_THEMES: Record<ActiveBowlColor, BowlColorTheme> = {
  terracotta: { id: 'terracotta', label: 'Terracotta', swatch: 'bg-terracotta', dot: 'bg-terracotta', cardBorder: 'border-terracotta/30', headerBg: 'bg-terracotta-soft', headerText: 'text-terracotta-deep', pill: 'border-terracotta/30 bg-terracotta-soft text-terracotta-deep', checkBorder: 'border-terracotta/50', checkFill: 'border-terracotta bg-terracotta' },
  amber:      { id: 'amber',      label: 'Amber',      swatch: 'bg-amber-500', dot: 'bg-amber-500', cardBorder: 'border-amber-300/70', headerBg: 'bg-amber-50',   headerText: 'text-amber-900', pill: 'border-amber-300/70 bg-amber-50 text-amber-900',   checkBorder: 'border-amber-400',    checkFill: 'border-amber-700 bg-amber-700' },
  sage:       { id: 'sage',       label: 'Sage',       swatch: 'bg-sage', dot: 'bg-sage', cardBorder: 'border-sage/30', headerBg: 'bg-sage-soft', headerText: 'text-sage-deep', pill: 'border-sage/30 bg-sage-soft text-sage-deep', checkBorder: 'border-sage/50', checkFill: 'border-sage bg-sage' },
  teal:       { id: 'teal',       label: 'Teal',       swatch: 'bg-teal-600',  dot: 'bg-teal-600',  cardBorder: 'border-teal-300/70',  headerBg: 'bg-teal-50',    headerText: 'text-teal-900',  pill: 'border-teal-300/70 bg-teal-50 text-teal-900',      checkBorder: 'border-teal-400',     checkFill: 'border-teal-700 bg-teal-700' },
  sky:        { id: 'sky',        label: 'Sky',        swatch: 'bg-sky-600',   dot: 'bg-sky-600',   cardBorder: 'border-sky-300/70',   headerBg: 'bg-sky-50',     headerText: 'text-sky-900',   pill: 'border-sky-300/70 bg-sky-50 text-sky-900',         checkBorder: 'border-sky-400',      checkFill: 'border-sky-700 bg-sky-700' },
  indigo:     { id: 'indigo',     label: 'Indigo',     swatch: 'bg-indigo-600',dot: 'bg-indigo-600',cardBorder: 'border-indigo-300/70',headerBg: 'bg-indigo-50',  headerText: 'text-indigo-900',pill: 'border-indigo-300/70 bg-indigo-50 text-indigo-900',checkBorder: 'border-indigo-400',   checkFill: 'border-indigo-600 bg-indigo-600' },
  plum:       { id: 'plum',       label: 'Plum',       swatch: 'bg-purple-600',dot: 'bg-purple-600',cardBorder: 'border-purple-300/70',headerBg: 'bg-purple-50',  headerText: 'text-purple-900',pill: 'border-purple-300/70 bg-purple-50 text-purple-900',checkBorder: 'border-purple-400',   checkFill: 'border-purple-600 bg-purple-600' },
  rose:       { id: 'rose',       label: 'Rose',       swatch: 'bg-rose-500',  dot: 'bg-rose-500',  cardBorder: 'border-rose-300/70',  headerBg: 'bg-rose-50',    headerText: 'text-rose-900',  pill: 'border-rose-300/70 bg-rose-50 text-rose-900',      checkBorder: 'border-rose-400',     checkFill: 'border-rose-600 bg-rose-600' },
};

export const SUGGESTED_BOWL_NAMES = [
  'Marinade Bowl', 'Whole Spices', 'Onion & Carrot', 'Garlic & Ginger', 'Ground Spices', 'Sauce Jug', 'Garnish',
];

export interface IngredientBowlBadge {
  key: string;
  name: string;
  bowlLetter: string | null;
  color: ActiveBowlColor;
  theme: BowlColorTheme;
}

export interface PrepBowlGroup extends IngredientBowlBadge {
  tasks: PrepTaskItem[];
}

export function bowlIndexToLetter(index: number): string {
  if (!Number.isInteger(index) || index < 0) return '';
  let n = index;
  const chars: string[] = [];
  while (true) {
    chars.push(String.fromCharCode(65 + (n % 26)));
    n = Math.floor(n / 26) - 1;
    if (n < 0) break;
  }
  return chars.reverse().join('');
}

const STEP_BOWL_REF_PATTERN = '[\\(\\[]\\s*bowl\\s+([A-Za-z]{1,2})\\s*[\\)\\]]';
const STEP_BOWL_REF_TEST_RE = new RegExp(STEP_BOWL_REF_PATTERN, 'i');

export type StepBowlToken = { type: 'text'; value: string } | { type: 'bowl'; letter: string; raw: string };

export function parseStepBowlTokens(text: string): StepBowlToken[] {
  const tokens: StepBowlToken[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(new RegExp(STEP_BOWL_REF_PATTERN, 'gi'))) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) tokens.push({ type: 'text', value: text.slice(lastIndex, idx) });
    tokens.push({ type: 'bowl', letter: match[1].toUpperCase(), raw: match[0] });
    lastIndex = idx + match[0].length;
  }
  if (lastIndex < text.length) tokens.push({ type: 'text', value: text.slice(lastIndex) });
  return tokens;
}

export function stripStepBowlRefs(text: string): string {
  if (!STEP_BOWL_REF_TEST_RE.test(text)) return text;
  return text.replace(new RegExp(STEP_BOWL_REF_PATTERN, 'gi'), '').replace(/[ \t]{2,}/g, ' ').replace(/\s+([,.;:!?])/g, '$1').trim();
}

export const hasStepBowlRefs = (steps: StepItem[]) => steps.some((s) => STEP_BOWL_REF_TEST_RE.test(s.text));

export const isActiveBowlColor = (val: string | undefined): val is ActiveBowlColor =>
  Boolean(val && Object.prototype.hasOwnProperty.call(BOWL_THEMES, val));

export const normBowlKey = (raw?: string) => (raw ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

export function hashBowlName(name: string): number {
  const normalized = normBowlKey(name);
  let hash = 0;
  for (let i = 0; i < normalized.length; i += 1) hash = (hash * 31 + normalized.charCodeAt(i)) | 0;
  return Math.abs(hash);
}

export function getBowlTheme(color: PrepBowlColor | undefined, fallbackIdx = 0): BowlColorTheme {
  return isActiveBowlColor(color)
    ? BOWL_THEMES[color]
    : BOWL_THEMES[BOWL_COLOR_ORDER[Math.abs(fallbackIdx) % BOWL_COLOR_ORDER.length]];
}

export const toBadge = ({ key, name, bowlLetter, color, theme }: PrepBowlGroup): IngredientBowlBadge => ({
  key, name, bowlLetter, color, theme,
});
