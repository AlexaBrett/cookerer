import type { IngredientItem, PrepTaskItem } from '../types/recipe';

const INGREDIENT_STOP_WORDS = new Set([
  'a', 'an', 'and', 'the', 'of', 'for', 'to', 'in', 'with', 'into', 'or', 'plus', 'about',
  'fresh', 'freshly', 'small', 'medium', 'large', 'extra', 'virgin', 'fine', 'finely', 'coarse',
  'coarsely', 'chopped', 'diced', 'minced', 'sliced', 'grated', 'crushed', 'peeled', 'boneless',
  'skinless', 'organic', 'frozen', 'canned', 'tinned', 'optional', 'ripe', 'bunch', 'sprig',
  'sprigs', 'piece', 'pieces',
]);

const NON_SPACED_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

interface MatchCandidate {
  id: string;
  stems: Set<string>;
  text: string;
  nonSpaced: boolean;
}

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

function matchIngredientToTask(
  ing: IngredientItem,
  taskNorm: string,
  paddedTask: string,
  taskStems: Set<string>
): MatchCandidate | null {
  if (!ing.id) return null;
  const withoutParens = ing.item.replace(/\([^)]*\)/g, ' ').trim() || ing.item;
  const itemNorm = normalizeFoodText(withoutParens);
  if (!itemNorm) return null;

  if (NON_SPACED_SCRIPT_RE.test(itemNorm)) {
    return taskNorm.includes(itemNorm) ? { id: ing.id, stems: new Set([itemNorm]), text: itemNorm, nonSpaced: true } : null;
  }

  const tokens = itemNorm.split(' ').filter((t) => /\p{L}/u.test(t));
  const core = tokens.filter((t) => !INGREDIENT_STOP_WORDS.has(t));
  const target = core.length > 0 ? core : tokens;
  if (target.length === 0 || !target.some((t) => t.length >= 3)) return null;

  const targetStems = new Set(target.map(stemWord));
  if (paddedTask.includes(` ${itemNorm} `) || target.every((t) => taskStems.has(stemWord(t)))) {
    return { id: ing.id, stems: targetStems, text: itemNorm, nonSpaced: false };
  }
  return null;
}

function isSubsumedBy(cand: MatchCandidate, other: MatchCandidate): boolean {
  if (other === cand || cand.nonSpaced !== other.nonSpaced) return false;
  if (cand.nonSpaced) return other.text.length > cand.text.length && other.text.includes(cand.text);
  return other.stems.size > cand.stems.size && Array.from(cand.stems).every((s) => other.stems.has(s));
}

function inferTaskIngredientIds(task: PrepTaskItem, ingredients: IngredientItem[]): string[] {
  const taskNorm = normalizeFoodText(task.text);
  if (!taskNorm) return [];
  const paddedTask = ` ${taskNorm} `;
  const taskStems = new Set(taskNorm.split(' ').filter(Boolean).map(stemWord));

  const candidates: MatchCandidate[] = [];
  for (const ing of ingredients) {
    const match = matchIngredientToTask(ing, taskNorm, paddedTask, taskStems);
    if (match) candidates.push(match);
  }
  return candidates.filter((c) => !candidates.some((other) => isSubsumedBy(c, other))).map((c) => c.id);
}

function resolveSingleTaskIds(
  task: PrepTaskItem,
  ingredients: IngredientItem[],
  validIngIds: Set<string> | null
): string[] {
  const rawIds = task.ingredient_ids ?? [];
  const explicit = Array.from(new Set(rawIds.filter((id) => Boolean(id) && (!validIngIds || validIngIds.has(id)))));
  if (explicit.length > 0) return explicit;
  return ingredients.length > 0 ? inferTaskIngredientIds(task, ingredients) : [];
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
    const resolved = resolveSingleTaskIds(task, ingredients, validIngIds);
    const existing = taskToIngredientIds.get(task.id);
    taskToIngredientIds.set(task.id, existing ? Array.from(new Set([...existing, ...resolved])) : resolved);
    for (const ingId of resolved) {
      const list = ingredientToTaskIds.get(ingId) ?? [];
      if (!list.includes(task.id)) list.push(task.id);
      ingredientToTaskIds.set(ingId, list);
    }
  }
  return { taskToIngredientIds, ingredientToTaskIds };
}

function collectAffectedIngredients(
  changedTaskIds: string[],
  nextCheckedPrep: Record<string, boolean>,
  taskToIngredientIds: Map<string, string[]>
): Map<string, boolean> {
  const affected = new Map<string, boolean>();
  for (const taskId of changedTaskIds) {
    const unchecked = !nextCheckedPrep[taskId];
    for (const ingId of taskToIngredientIds.get(taskId) ?? []) {
      affected.set(ingId, (affected.get(ingId) ?? false) || unchecked);
    }
  }
  return affected;
}

export function computeSyncedIngredientChecks(
  nextCheckedPrep: Record<string, boolean>,
  prevCheckedIngredients: Record<string, boolean>,
  changedTaskIds: string[],
  taskToIngredientIds: Map<string, string[]>,
  ingredientToTaskIds: Map<string, string[]>
): Record<string, boolean> {
  const affected = collectAffectedIngredients(changedTaskIds, nextCheckedPrep, taskToIngredientIds);
  if (affected.size === 0) return prevCheckedIngredients;

  let next: Record<string, boolean> | null = null;
  for (const [ingId, anyUnchecked] of affected.entries()) {
    const linkedTasks = ingredientToTaskIds.get(ingId) ?? [];
    if (linkedTasks.length === 0) continue;
    const allDone = linkedTasks.every((tid) => Boolean(nextCheckedPrep[tid]));
    const target = allDone ? true : anyUnchecked ? false : undefined;
    if (target !== undefined && Boolean(prevCheckedIngredients[ingId]) !== target) {
      next ??= { ...prevCheckedIngredients };
      next[ingId] = target;
    }
  }
  return next ?? prevCheckedIngredients;
}
