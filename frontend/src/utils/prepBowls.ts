import type { IngredientItem, PrepTaskItem, StepItem } from '../types/recipe';
import {
  BOWL_COLOR_ORDER,
  BOWL_THEMES,
  bowlIndexToLetter,
  isActiveBowlColor,
  toBadge,
  type ActiveBowlColor,
  type IngredientBowlBadge,
  type PrepBowlGroup,
} from './prepBowlThemes.ts';
import { resolveTaskIngredientLinks } from './prepIngredientMatch.ts';
import { buildPrepAsYouGoPlanWithGroups, type PrepAsYouGoPlan } from './prepSchedule.ts';

export * from './prepBowlThemes.ts';
export * from './prepIngredientMatch.ts';
export * from './prepSchedule.ts';

interface RawBowlEntry {
  name: string;
  isExplicitBowl: boolean;
  explicitColor: ActiveBowlColor | '';
  tasks: PrepTaskItem[];
}

function collectRawBowlGroups(tasks: PrepTaskItem[], hasBowls: boolean): Map<string, RawBowlEntry> {
  const groupMap = new Map<string, RawBowlEntry>();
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
  return groupMap;
}

function mapIngredientBowls(
  groups: PrepBowlGroup[],
  hasBowls: boolean,
  taskToIngredientIds: Map<string, string[]>
): Map<string, IngredientBowlBadge[]> {
  const ingredientBowls = new Map<string, IngredientBowlBadge[]>();
  if (!hasBowls) return ingredientBowls;
  for (const grp of groups) {
    if (!grp.name || grp.bowlLetter === null) continue;
    const badge = toBadge(grp);
    for (const task of grp.tasks) {
      for (const ingId of taskToIngredientIds.get(task.id) ?? []) {
        const list = ingredientBowls.get(ingId) ?? [];
        if (!list.some((b) => b.key === grp.key)) list.push(badge);
        ingredientBowls.set(ingId, list);
      }
    }
  }
  return ingredientBowls;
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
  const groupMap = collectRawBowlGroups(tasks, hasBowls);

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
  const ingredientBowls = mapIngredientBowls(groups, hasBowls, taskToIngredientIds);
  return { hasBowls, groups, ingredientBowls, bowlByLetter, taskToIngredientIds, ingredientToTaskIds };
}

export function buildPrepAsYouGoPlan(tasks: PrepTaskItem[], steps: StepItem[]): PrepAsYouGoPlan {
  const { hasBowls, groups } = groupPrepTasksByBowl(tasks);
  return buildPrepAsYouGoPlanWithGroups(tasks, steps, hasBowls, groups);
}
