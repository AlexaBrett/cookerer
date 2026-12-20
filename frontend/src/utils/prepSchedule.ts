import type { PrepTaskItem, StepItem } from '../types/recipe';
import {
  normBowlKey,
  parseStepBowlTokens,
  toBadge,
  type IngredientBowlBadge,
  type PrepBowlGroup,
} from './prepBowlThemes.ts';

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

function buildStepLookup(steps: StepItem[]) {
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
  return { stepById, stepIdxById, firstStepIdxByLetter, hasPassiveGaps };
}

function buildBowlBadgeByTaskId(hasBowls: boolean, groups: PrepBowlGroup[]): Map<string, IngredientBowlBadge> {
  const map = new Map<string, IngredientBowlBadge>();
  if (!hasBowls) return map;
  for (const grp of groups) {
    if (!grp.name) continue;
    const badge = toBadge(grp);
    for (const t of grp.tasks) if (t.bowl?.trim()) map.set(t.id, badge);
  }
  return map;
}

function tryAssignDuringStep(
  task: PrepTaskItem,
  taskMins: number,
  stepsCount: number,
  lookup: ReturnType<typeof buildStepLookup>,
  bowlBadgeByTaskId: Map<string, IngredientBowlBadge>,
  duringStepTasks: Map<string, StepInlinePrepBucket>
): boolean {
  if (task.jit_placement !== 'during_step' || !task.jit_step_id) return false;
  const targetStep = lookup.stepById.get(task.jit_step_id);
  const targetIdx = lookup.stepIdxById.get(task.jit_step_id);
  const bowlLetter = bowlBadgeByTaskId.get(task.id)?.bowlLetter ?? null;
  const firstUsedIdx = bowlLetter ? lookup.firstStepIdxByLetter.get(bowlLetter) : undefined;
  const orderOk = targetIdx !== undefined && (firstUsedIdx !== undefined ? targetIdx < firstUsedIdx : targetIdx < stepsCount - 1);
  const budget = safeDuringStepBudgetMinutes(targetStep?.timer_minutes);

  if (!orderOk || !targetStep || targetStep.timer_minutes == null || budget <= 0) return false;
  const existing = duringStepTasks.get(targetStep.id);
  if ((existing?.totalMinutes ?? 0) + taskMins > budget) return false;

  if (existing) {
    existing.tasks.push(task);
    existing.totalMinutes += taskMins;
  } else {
    duringStepTasks.set(targetStep.id, {
      stepId: targetStep.id, tasks: [task], totalMinutes: taskMins, safeBudgetMinutes: budget, timerMinutes: targetStep.timer_minutes,
    });
  }
  return true;
}

export function buildPrepAsYouGoPlanWithGroups(
  tasks: PrepTaskItem[],
  steps: StepItem[],
  hasBowls: boolean,
  groups: PrepBowlGroup[]
): PrepAsYouGoPlan {
  const bowlBadgeByTaskId = buildBowlBadgeByTaskId(hasBowls, groups);
  const upfrontBowls = new Set(
    tasks.filter((t) => normBowlKey(t.bowl) && MUST_BE_UPFRONT_RE.test(`${t.bowl ?? ''} ${t.text}`)).map((t) => normBowlKey(t.bowl))
  );
  const lookup = buildStepLookup(steps);
  const hasSchedule = tasks.some((t) => t.jit_placement === 'upfront' || t.jit_placement === 'during_step');
  const upfrontTasks: PrepTaskItem[] = [];
  let upfrontMinutes = 0;
  const duringStepTasks = new Map<string, StepInlinePrepBucket>();

  for (const task of tasks) {
    const taskMins = task.estimated_minutes != null && task.estimated_minutes >= 1 ? task.estimated_minutes : DEFAULT_PREP_TASK_MINUTES;
    const bowlKey = normBowlKey(task.bowl);
    const mustBeUpfront = (Boolean(bowlKey) && upfrontBowls.has(bowlKey)) || MUST_BE_UPFRONT_RE.test(`${task.bowl ?? ''} ${task.text}`);
    if (!mustBeUpfront && tryAssignDuringStep(task, taskMins, steps.length, lookup, bowlBadgeByTaskId, duringStepTasks)) {
      continue;
    }
    upfrontTasks.push(task);
    if (task.estimated_minutes != null && task.estimated_minutes >= 1) upfrontMinutes += task.estimated_minutes;
  }

  return { hasSchedule, hasPassiveGaps: lookup.hasPassiveGaps, upfrontTasks, upfrontMinutes, duringStepTasks, bowlBadgeByTaskId };
}
