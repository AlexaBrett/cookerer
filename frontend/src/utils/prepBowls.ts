import type { IngredientItem, PrepBowlColor, PrepTaskItem, StepItem } from '../types/recipe';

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
  terracotta: { id: 'terracotta', label: 'Terracotta', swatch: 'bg-[#C8553D]', dot: 'bg-[#C8553D]', cardBorder: 'border-[#C8553D]/30', headerBg: 'bg-[#FDF1EE]', headerText: 'text-[#8F3523]', pill: 'border-[#C8553D]/30 bg-[#FDF1EE] text-[#8F3523]', checkBorder: 'border-[#C8553D]/50', checkFill: 'border-[#C8553D] bg-[#C8553D]' },
  amber:      { id: 'amber',      label: 'Amber',      swatch: 'bg-amber-500', dot: 'bg-amber-500', cardBorder: 'border-amber-300/70', headerBg: 'bg-amber-50',   headerText: 'text-amber-900', pill: 'border-amber-300/70 bg-amber-50 text-amber-900',   checkBorder: 'border-amber-400',    checkFill: 'border-amber-700 bg-amber-700' },
  sage:       { id: 'sage',       label: 'Sage',       swatch: 'bg-[#3D6B56]', dot: 'bg-[#3D6B56]', cardBorder: 'border-[#3D6B56]/30', headerBg: 'bg-[#EFF5F2]', headerText: 'text-[#25493A]', pill: 'border-[#3D6B56]/30 bg-[#EFF5F2] text-[#25493A]', checkBorder: 'border-[#3D6B56]/50', checkFill: 'border-[#3D6B56] bg-[#3D6B56]' },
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

const normBowlKey = (raw?: string) => (raw ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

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

const toBadge = ({ key, name, bowlLetter, color, theme }: PrepBowlGroup): IngredientBowlBadge => ({
  key, name, bowlLetter, color, theme,
});

const INGREDIENT_STOP_WORDS = new Set([
  'a', 'an', 'and', 'the', 'of', 'for', 'to', 'in', 'with', 'into', 'or', 'plus', 'about',
  'fresh', 'freshly', 'small', 'medium', 'large', 'extra', 'virgin', 'fine', 'finely', 'coarse',
  'coarsely', 'chopped', 'diced', 'minced', 'sliced', 'grated', 'crushed', 'peeled', 'boneless',
  'skinless', 'organic', 'frozen', 'canned', 'tinned', 'optional', 'ripe', 'bunch', 'sprig',
  'sprigs', 'piece', 'pieces',
]);

const NON_SPACED_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

function normalizeFoodText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/\bflat[\s-]+leaf\b/g, ' ')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim();
}

function stemWord(word: string): string {
  if (/^chill?(?:i|ies|is)$/.test(word)) return 'chili';
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith('ie')) return `${word.slice(0, -2)}y`;
  if (word.length > 4 && /(?:ch|sh|x|z|ss|o)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

function inferTaskIngredientIds(task: PrepTaskItem, ingredients: IngredientItem[]): string[] {
  const taskNorm = normalizeFoodText(task.text);
  if (!taskNorm) return [];
  const paddedTask = ` ${taskNorm} `;
  const taskStems = new Set(taskNorm.split(' ').filter(Boolean).map(stemWord));
  const candidates: { id: string; stems: Set<string>; text: string; nonSpaced: boolean }[] = [];

  for (const ing of ingredients) {
    if (!ing.id) continue;
    const withoutParens = ing.item.replace(/\([^)]*\)/g, ' ').trim() || ing.item;
    const itemNorm = normalizeFoodText(withoutParens);
    if (!itemNorm) continue;

    if (NON_SPACED_SCRIPT_RE.test(itemNorm)) {
      if (taskNorm.includes(itemNorm)) {
        candidates.push({ id: ing.id, stems: new Set([itemNorm]), text: itemNorm, nonSpaced: true });
      }
      continue;
    }

    const tokens = itemNorm.split(' ').filter((t) => /\p{L}/u.test(t));
    const core = tokens.filter((t) => !INGREDIENT_STOP_WORDS.has(t));
    const target = core.length > 0 ? core : tokens;
    if (target.length === 0 || !target.some((t) => t.length >= 3)) continue;

    const targetStems = new Set(target.map(stemWord));
    if (paddedTask.includes(` ${itemNorm} `) || target.every((t) => taskStems.has(stemWord(t)))) {
      candidates.push({ id: ing.id, stems: targetStems, text: itemNorm, nonSpaced: false });
    }
  }

  // Specificity subsumption: suppress a generic ingredient (e.g. "garlic") when a more specific
  // compound ingredient (e.g. "garlic powder") also matches the same task.
  return candidates
    .filter((cand) =>
      !candidates.some((other) => {
        if (other === cand) return false;
        if (cand.nonSpaced && other.nonSpaced) return other.text.length > cand.text.length && other.text.includes(cand.text);
        if (cand.nonSpaced !== other.nonSpaced) return false;
        return other.stems.size > cand.stems.size && Array.from(cand.stems).every((s) => other.stems.has(s));
      })
    )
    .map((c) => c.id);
}

export function resolveTaskIngredientLinks(
  tasks: PrepTaskItem[],
  ingredients: IngredientItem[] = []
): {
  taskToIngredientIds: Map<string, string[]>;
  ingredientToTaskIds: Map<string, string[]>;
} {
  const validIngIds = ingredients.length > 0 ? new Set(ingredients.map((i) => i.id).filter(Boolean)) : null;
  const taskToIngredientIds = new Map<string, string[]>();
  const ingredientToTaskIds = new Map<string, string[]>();

  for (const task of tasks) {
    if (!task.id) continue;
    const rawIds = task.ingredient_ids ?? [];
    const explicit = Array.from(
      new Set(rawIds.filter((id) => Boolean(id) && (!validIngIds || validIngIds.has(id))))
    );
    const resolved = explicit.length > 0 ? explicit : ingredients.length > 0 ? inferTaskIngredientIds(task, ingredients) : [];
    const existingForTask = taskToIngredientIds.get(task.id) ?? [];
    const mergedForTask = existingForTask.length > 0 ? Array.from(new Set([...existingForTask, ...resolved])) : resolved;
    taskToIngredientIds.set(task.id, mergedForTask);
    for (const ingId of resolved) {
      const list = ingredientToTaskIds.get(ingId) ?? [];
      if (!list.includes(task.id)) {
        list.push(task.id);
        ingredientToTaskIds.set(ingId, list);
      }
    }
  }
  return { taskToIngredientIds, ingredientToTaskIds };
}

export function computeSyncedIngredientChecks(
  nextCheckedPrep: Record<string, boolean>,
  prevCheckedIngredients: Record<string, boolean>,
  changedTaskIds: string[],
  taskToIngredientIds: Map<string, string[]>,
  ingredientToTaskIds: Map<string, string[]>
): Record<string, boolean> {
  const affected = new Map<string, boolean>();
  for (const taskId of changedTaskIds) {
    const taskChecked = Boolean(nextCheckedPrep[taskId]);
    for (const ingId of taskToIngredientIds.get(taskId) ?? []) {
      affected.set(ingId, (affected.get(ingId) ?? false) || !taskChecked);
    }
  }
  if (affected.size === 0) return prevCheckedIngredients;

  let next: Record<string, boolean> | null = null;
  for (const [ingId, anyUnchecked] of affected.entries()) {
    const linkedTasks = ingredientToTaskIds.get(ingId) ?? [];
    if (linkedTasks.length === 0) continue;
    const allDone = linkedTasks.every((tid) => Boolean(nextCheckedPrep[tid]));
    const target = allDone ? true : anyUnchecked ? false : undefined;
    if (target !== undefined && Boolean(prevCheckedIngredients[ingId]) !== target) {
      if (!next) next = { ...prevCheckedIngredients };
      next[ingId] = target;
    }
  }
  return next ?? prevCheckedIngredients;
}

export function groupPrepTasksByBowl(tasks: PrepTaskItem[], ingredients: IngredientItem[] = []): {
  hasBowls: boolean;
  groups: PrepBowlGroup[];
  ingredientBowls: Map<string, IngredientBowlBadge[]>;
  bowlByLetter: Map<string, PrepBowlGroup>;
  taskToIngredientIds: Map<string, string[]>;
  ingredientToTaskIds: Map<string, string[]>;
} {
  const hasBowls = tasks.some((t) => Boolean(t.bowl?.trim()));
  const groupMap = new Map<string, { name: string; isExplicitBowl: boolean; explicitColor: ActiveBowlColor | ''; tasks: PrepTaskItem[] }>();

  for (const task of tasks) {
    const rawBowl = (task.bowl ?? '').trim().replace(/\s+/g, ' ');
    const key = rawBowl ? `bowl:${rawBowl.toLowerCase()}` : '__ungrouped__';
    const explicit = rawBowl && isActiveBowlColor(task.bowl_color) ? task.bowl_color : '';
    const existing = groupMap.get(key);
    if (existing) {
      existing.tasks.push(task);
      if (!existing.explicitColor && explicit) existing.explicitColor = explicit;
    } else {
      groupMap.set(key, { name: rawBowl || (hasBowls ? 'General Prep' : ''), isExplicitBowl: Boolean(rawBowl), explicitColor: explicit, tasks: [task] });
    }
  }

  const usedColors = new Set<ActiveBowlColor>();
  for (const entry of groupMap.values()) if (entry.explicitColor) usedColors.add(entry.explicitColor);
  let fallbackCursor = 0;
  const pickNextColor = (): ActiveBowlColor => {
    for (const c of BOWL_COLOR_ORDER) if (!usedColors.has(c)) { usedColors.add(c); return c; }
    return BOWL_COLOR_ORDER[fallbackCursor++ % BOWL_COLOR_ORDER.length];
  };

  const groups: PrepBowlGroup[] = [];
  const bowlByLetter = new Map<string, PrepBowlGroup>();
  let bowlSeq = 0;
  for (const [key, entry] of groupMap.entries()) {
    const color = entry.explicitColor || pickNextColor();
    const bowlLetter = entry.isExplicitBowl ? bowlIndexToLetter(bowlSeq++) : null;
    const grp: PrepBowlGroup = { key, name: entry.name, bowlLetter, color, theme: BOWL_THEMES[color], tasks: entry.tasks };
    groups.push(grp);
    if (bowlLetter) bowlByLetter.set(bowlLetter, grp);
  }

  const { taskToIngredientIds, ingredientToTaskIds } = resolveTaskIngredientLinks(tasks, ingredients);
  const ingredientBowls = new Map<string, IngredientBowlBadge[]>();
  if (hasBowls) {
    for (const grp of groups) {
      if (!grp.name || grp.bowlLetter === null) continue;
      const badge = toBadge(grp);
      for (const task of grp.tasks) {
        for (const ingId of taskToIngredientIds.get(task.id) ?? []) {
          const list = ingredientBowls.get(ingId) ?? [];
          if (!list.some((b) => b.key === grp.key)) {
            list.push(badge);
            ingredientBowls.set(ingId, list);
          }
        }
      }
    }
  }
  return { hasBowls, groups, ingredientBowls, bowlByLetter, taskToIngredientIds, ingredientToTaskIds };
}

export const DEFAULT_PREP_TASK_MINUTES = 3;
export const MUST_BE_UPFRONT_RE =
  /\b(?:marina(?:de[ds]?|te[ds]?|ting|tion)|brin(?:e[ds]?|ing)|soak(?:ed|ing|s)?|preheat(?:ed|ing|s)?|overnight|thaw(?:ed|ing|s)?|defrost(?:ed|ing|s)?|refrigerat(?:e[ds]?|ing|ion)|chill(?:ed|ing|s)?|proof(?:ed|ing|s)?)\b/i;

export function formatPrepMinutes(minutes: number | null | undefined): string {
  if (minutes == null || !Number.isFinite(minutes) || minutes <= 0) return '';
  const rounded = Math.round(minutes);
  if (rounded < 60) return `${rounded}m`;
  const hrs = Math.floor(rounded / 60);
  const mins = rounded % 60;
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
}

export const isAdvancePrepTask = (task: PrepTaskItem) =>
  MUST_BE_UPFRONT_RE.test(`${task.bowl ?? ''} ${task.text}`) || (task.estimated_minutes != null && task.estimated_minutes >= 30);

export const safeDuringStepBudgetMinutes = (timerMinutes: number | null | undefined) =>
  timerMinutes == null || timerMinutes < 5 ? 0 : Math.min(Math.floor(timerMinutes * 0.75), timerMinutes - 2);

export interface StepInlinePrepBucket {
  stepId: string;
  tasks: PrepTaskItem[];
  totalMinutes: number;
  safeBudgetMinutes: number;
  timerMinutes: number;
}

export interface InlinePrepGroup {
  key: string;
  bowl: IngredientBowlBadge | null;
  tasks: PrepTaskItem[];
  totalMinutes: number;
  isAdvance: boolean;
}

export function groupInlinePrepTasks(tasks: PrepTaskItem[], bowlBadgeByTaskId: Map<string, IngredientBowlBadge>): InlinePrepGroup[] {
  const byKey = new Map<string, InlinePrepGroup>();
  const ordered: InlinePrepGroup[] = [];
  tasks.forEach((task, idx) => {
    const bowl = bowlBadgeByTaskId.get(task.id) ?? null;
    const key = bowl ? bowl.key : `task:${idx}:${task.id}`;
    const mins = task.estimated_minutes != null && task.estimated_minutes >= 1 ? task.estimated_minutes : 0;
    const advance = isAdvancePrepTask(task);
    const existing = byKey.get(key);
    if (existing) {
      existing.tasks.push(task);
      existing.totalMinutes += mins;
      if (advance) existing.isAdvance = true;
    } else {
      const grp: InlinePrepGroup = { key, bowl, tasks: [task], totalMinutes: mins, isAdvance: advance };
      byKey.set(key, grp);
      ordered.push(grp);
    }
  });
  return ordered;
}

export interface PrepAsYouGoPlan {
  hasSchedule: boolean;
  hasPassiveGaps: boolean;
  upfrontTasks: PrepTaskItem[];
  upfrontMinutes: number;
  duringStepTasks: Map<string, StepInlinePrepBucket>;
  bowlBadgeByTaskId: Map<string, IngredientBowlBadge>;
}

export function buildPrepAsYouGoPlan(tasks: PrepTaskItem[], steps: StepItem[]): PrepAsYouGoPlan {
  const { hasBowls, groups } = groupPrepTasksByBowl(tasks);
  const bowlBadgeByTaskId = new Map<string, IngredientBowlBadge>();
  if (hasBowls) {
    for (const grp of groups) {
      if (!grp.name) continue;
      const badge = toBadge(grp);
      for (const t of grp.tasks) if (t.bowl?.trim()) bowlBadgeByTaskId.set(t.id, badge);
    }
  }

  const upfrontBowls = new Set(
    tasks.filter((t) => normBowlKey(t.bowl) && MUST_BE_UPFRONT_RE.test(`${t.bowl ?? ''} ${t.text}`)).map((t) => normBowlKey(t.bowl))
  );

  const stepById = new Map<string, StepItem>();
  const stepIdxById = new Map<string, number>();
  const firstStepIdxByLetter = new Map<string, number>();
  let hasPassiveGaps = false;
  steps.forEach((s, idx) => {
    stepById.set(s.id, s);
    stepIdxById.set(s.id, idx);
    if (safeDuringStepBudgetMinutes(s.timer_minutes) > 0) hasPassiveGaps = true;
    for (const tok of parseStepBowlTokens(s.text)) {
      if (tok.type === 'bowl' && !firstStepIdxByLetter.has(tok.letter)) firstStepIdxByLetter.set(tok.letter, idx);
    }
  });

  const hasSchedule = tasks.some((t) => t.jit_placement === 'upfront' || t.jit_placement === 'during_step');
  const upfrontTasks: PrepTaskItem[] = [];
  let upfrontMinutes = 0;
  const duringStepTasks = new Map<string, StepInlinePrepBucket>();

  for (const task of tasks) {
    const taskMins = task.estimated_minutes != null && task.estimated_minutes >= 1 ? task.estimated_minutes : DEFAULT_PREP_TASK_MINUTES;
    const bowlKey = normBowlKey(task.bowl);
    const mustBeUpfront = (Boolean(bowlKey) && upfrontBowls.has(bowlKey)) || MUST_BE_UPFRONT_RE.test(`${task.bowl ?? ''} ${task.text}`);

    if (!mustBeUpfront && task.jit_placement === 'during_step' && task.jit_step_id) {
      const targetStep = stepById.get(task.jit_step_id);
      const targetIdx = stepIdxById.get(task.jit_step_id);
      const bowlLetter = bowlBadgeByTaskId.get(task.id)?.bowlLetter ?? null;
      const firstUsedIdx = bowlLetter ? firstStepIdxByLetter.get(bowlLetter) : undefined;
      const orderOk = targetIdx !== undefined && (firstUsedIdx !== undefined ? targetIdx < firstUsedIdx : targetIdx < steps.length - 1);
      const budget = safeDuringStepBudgetMinutes(targetStep?.timer_minutes);

      if (orderOk && targetStep && targetStep.timer_minutes != null && budget > 0) {
        const existing = duringStepTasks.get(targetStep.id);
        if ((existing?.totalMinutes ?? 0) + taskMins <= budget) {
          if (existing) {
            existing.tasks.push(task);
            existing.totalMinutes += taskMins;
          } else {
            duringStepTasks.set(targetStep.id, {
              stepId: targetStep.id, tasks: [task], totalMinutes: taskMins, safeBudgetMinutes: budget, timerMinutes: targetStep.timer_minutes,
            });
          }
          continue;
        }
      }
    }

    upfrontTasks.push(task);
    if (task.estimated_minutes != null && task.estimated_minutes >= 1) upfrontMinutes += task.estimated_minutes;
  }

  return { hasSchedule, hasPassiveGaps, upfrontTasks, upfrontMinutes, duringStepTasks, bowlBadgeByTaskId };
}
