import { useCallback, useEffect, useRef, useState } from 'react';
import type { TaskResult } from '../../hooks/useAbortableTask';
import type { TimerState } from '../../hooks/useKitchenTimer';
import { useLatestRef } from '../../hooks/useLatestRef';
import { useMountedRef } from '../../hooks/useMountedRef';
import type { IngredientItem, PrepTaskItem, RecipeData, StepItem } from '../../types/recipe';
import { computeSyncedIngredientChecks } from '../../utils/prepBowls';
import { errMsg, extractParityWarnings, type GeneratedPrepPayload } from '../../utils/recipeHelpers';
import { confirmAction } from '../ui';
import type { HiddenStepTimerMeta } from './CustomTimersBar';

export interface PendingKitchenTimer {
  id: number;
  seconds: number;
  label: string;
}

export function derivePrepTasks(
  localPrepTasks: PrepTaskItem[],
  ingredients: IngredientItem[]
): (PrepTaskItem & { derived: boolean })[] {
  if (localPrepTasks.length > 0) {
    return localPrepTasks.map((p) => ({ ...p, bowl: p.bowl ?? '', bowl_color: p.bowl_color ?? '', derived: false }));
  }
  return ingredients
    .filter((ing) => ing.notes.trim().length > 0)
    .map((ing) => {
      const qty = [ing.amount, ing.unit].filter(Boolean).join(' ');
      return {
        id: `derived-${ing.id}`,
        text: `${ing.notes.charAt(0).toUpperCase() + ing.notes.slice(1)}: ${qty ? `${qty} ` : ''}${ing.item}`,
        ingredient_ids: [ing.id], bowl: '', bowl_color: '' as const, derived: true,
      };
    });
}

function getLeaveCookConfirmMsg(
  hasRunningTimer: boolean,
  prepUnsaved: boolean,
  question = 'Leave Cook Mode to open the Update screen?'
): string | null {
  if (hasRunningTimer && prepUnsaved) return `You have an active cooking timer and unsaved prep changes. ${question}`;
  if (hasRunningTimer) return `You have an active cooking timer running. ${question}`;
  if (prepUnsaved) return `You have unsaved prep changes in Cook Mode. ${question}`;
  return null;
}

export function collectHiddenActiveStepTimers(
  localSteps: StepItem[],
  localCookbookSteps: StepItem[],
  visibleStepIds: ReadonlySet<string>,
  timers: Record<string, TimerState>
): HiddenStepTimerMeta[] {
  const seen = new Set<string>();
  const hidden: HiddenStepTimerMeta[] = [];
  const inspect = (list: StepItem[], prefix: string) => {
    list.forEach((step, idx) => {
      const minutes = step.timer_minutes ?? 0;
      if (minutes <= 0 || visibleStepIds.has(step.id) || seen.has(step.id)) return;
      const state = timers[step.id];
      if (!state) return;
      const defaultSec = Math.max(1, Math.round(minutes * 60));
      if (state.endsAt === null && !state.finished && !state.ringing && state.remainingSec === defaultSec) return;
      seen.add(step.id);
      hidden.push({ id: step.id, label: `${prefix} ${idx + 1}`, minutes });
    });
  };
  inspect(localSteps, 'Step');
  inspect(localCookbookSteps, 'Cookbook Step');
  return hidden;
}

export function useConsumePendingTimer(
  initialTimer: PendingKitchenTimer | null | undefined,
  startCustomTimer: (seconds: number, label: string) => string,
  onConsumeInitialTimer?: () => void
) {
  const consumedTimerIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (!initialTimer || consumedTimerIdRef.current === initialTimer.id) return;
    consumedTimerIdRef.current = initialTimer.id;
    startCustomTimer(initialTimer.seconds, initialTimer.label);
    onConsumeInitialTimer?.();
  }, [initialTimer, startCustomTimer, onConsumeInitialTimer]);
}

export function useCookLeaveConfirm(hasRunningTimer: boolean, prepUnsaved: boolean, onClose: () => void) {
  const mountedRef = useMountedRef();

  const confirmLeave = useCallback(async (action: () => void, confirmLabel: string, question?: string) => {
    const msg = getLeaveCookConfirmMsg(hasRunningTimer, prepUnsaved, question);
    if (!msg) { action(); return; }
    if ((await confirmAction({ title: 'Leave Cook Mode?', message: msg, confirmLabel })) && mountedRef.current) action();
  }, [hasRunningTimer, prepUnsaved]);

  const requestClose = useCallback(() => confirmLeave(onClose, 'Exit Cook Mode', 'Exit Cook Mode?'), [confirmLeave, onClose]);
  const wrapLeave = useCallback(
    <A extends unknown[]>(fn?: (...args: A) => void) =>
      fn ? (...args: A) => { void confirmLeave(() => fn(...args), 'Leave & Update'); } : undefined,
    [confirmLeave]
  );

  return { requestClose, wrapLeave };
}

export function useCookPrepState(
  data: RecipeData,
  versionKey: string,
  onGenerateMiseEnPlace?: () => Promise<TaskResult<GeneratedPrepPayload>>,
  onSaveMiseEnPlace?: (payload: GeneratedPrepPayload) => Promise<void>
) {
  const [localPrepTasks, setLocalPrepTasks] = useState<PrepTaskItem[]>(data.prep_tasks);
  const [localSteps, setLocalSteps] = useState<StepItem[]>(data.steps);
  const [localCookbookSteps, setLocalCookbookSteps] = useState<StepItem[]>(data.cookbook_steps ?? []);
  const [prepUnsaved, setPrepUnsaved] = useState(false);
  const [savingPrep, setSavingPrep] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);
  const [prepParityWarning, setPrepParityWarning] = useState<string[] | null>(null);
  const prevVersionKeyRef = useRef(versionKey);
  const savedFromKeyRef = useRef<string | null>(null);
  const savingPrepRef = useRef(false);
  const generatingPrepRef = useRef(false);
  const prepUnsavedRef = useLatestRef(prepUnsaved);

  useEffect(() => {
    const versionChanged = prevVersionKeyRef.current !== versionKey;
    prevVersionKeyRef.current = versionKey;
    if (!versionChanged && (prepUnsavedRef.current || savedFromKeyRef.current === versionKey)) return;
    const fromOwnSave = versionChanged && savedFromKeyRef.current !== null && savedFromKeyRef.current !== versionKey;
    if (versionChanged) savedFromKeyRef.current = null;
    setLocalPrepTasks(data.prep_tasks);
    setLocalSteps(data.steps);
    setLocalCookbookSteps(data.cookbook_steps ?? []);
    setPrepUnsaved(false);
    if (!fromOwnSave) setPrepParityWarning(null);
  }, [versionKey, data.prep_tasks, data.steps, data.cookbook_steps, prepUnsavedRef]);

  const handleGeneratePrep = async (): Promise<boolean> => {
    if (!onGenerateMiseEnPlace || savingPrepRef.current || generatingPrepRef.current) return false;
    generatingPrepRef.current = true;
    savedFromKeyRef.current = null;
    setPrepError(null);
    setPrepParityWarning(null);
    try {
      const res = await onGenerateMiseEnPlace();
      if (res.aborted) return false;
      if (!res.ok) {
        setPrepError(errMsg(res.error, 'Failed to generate preparation tasks.'));
        return false;
      }
      const generated = res.value;
      if (generated.prep_tasks.length > 0 || generated.cookbook_steps?.length) {
        if (generated.prep_tasks.length > 0) setLocalPrepTasks(generated.prep_tasks);
        setLocalSteps(generated.steps?.length ? generated.steps : data.steps);
        if (generated.cookbook_steps?.length) setLocalCookbookSteps(generated.cookbook_steps);
        setPrepUnsaved(true);
        setPrepParityWarning(extractParityWarnings(generated));
        return generated.prep_tasks.length > 0;
      }
      setPrepError('AI did not return any prep tasks for this recipe.');
    } finally {
      generatingPrepRef.current = false;
    }
    return false;
  };

  const handleSavePrep = async () => {
    if (savingPrepRef.current || generatingPrepRef.current || !onSaveMiseEnPlace || (localPrepTasks.length === 0 && localCookbookSteps.length === 0)) return;
    const startKey = versionKey;
    savingPrepRef.current = true;
    savedFromKeyRef.current = startKey;
    setSavingPrep(true);
    setPrepError(null);
    try {
      await onSaveMiseEnPlace({
        prep_tasks: localPrepTasks,
        steps: localSteps !== data.steps ? localSteps : null,
        cookbook_steps: localCookbookSteps.length > 0 && localCookbookSteps !== data.cookbook_steps ? localCookbookSteps : null,
      });
      setPrepUnsaved(false);
    } catch (err) {
      if (savedFromKeyRef.current === startKey) savedFromKeyRef.current = null;
      setPrepError(errMsg(err, 'Failed to save prep tasks to recipe.'));
    } finally {
      savingPrepRef.current = false;
      setSavingPrep(false);
    }
  };

  return {
    localPrepTasks, localSteps, localCookbookSteps, prepUnsaved, savingPrep, prepError,
    prepParityWarning, dismissParityWarning: () => setPrepParityWarning(null), handleGeneratePrep, handleSavePrep,
  };
}

export function useCookChecklist(
  effectivePrepTasks: PrepTaskItem[],
  ingredients: IngredientItem[],
  taskToIngredientIds: Map<string, string[]>,
  ingredientToTaskIds: Map<string, string[]>
) {
  const [checklist, setChecklist] = useState<{ prep: Record<string, boolean>; ingredients: Record<string, boolean> }>({ prep: {}, ingredients: {} });

  const togglePrepTask = useCallback((taskId: string) =>
    setChecklist((prev) => {
      const nextPrep = { ...prev.prep, [taskId]: !prev.prep[taskId] };
      return { prep: nextPrep, ingredients: computeSyncedIngredientChecks(nextPrep, prev.ingredients, [taskId], taskToIngredientIds, ingredientToTaskIds) };
    }), [taskToIngredientIds, ingredientToTaskIds]);

  const toggleBowlTasks = useCallback((taskIds: string[], checked: boolean) => {
    setChecklist((prev) => {
      const changedIds = taskIds.filter((id) => Boolean(prev.prep[id]) !== checked);
      if (changedIds.length === 0) return prev;
      const nextPrep = { ...prev.prep, ...Object.fromEntries(changedIds.map((id) => [id, checked])) };
      return { prep: nextPrep, ingredients: computeSyncedIngredientChecks(nextPrep, prev.ingredients, changedIds, taskToIngredientIds, ingredientToTaskIds) };
    });
  }, [taskToIngredientIds, ingredientToTaskIds]);

  const toggleIngredient = useCallback((ingId: string) =>
    setChecklist((prev) => ({ ...prev, ingredients: { ...prev.ingredients, [ingId]: !prev.ingredients[ingId] } })), []);

  const resetPrepChecks = useCallback(() => setChecklist((prev) => ({ ...prev, prep: {} })), []);

  const donePrepTasksCount = effectivePrepTasks.filter((p) => checklist.prep[p.id]).length;
  const totalPrepChecklist = effectivePrepTasks.length + ingredients.length;
  const donePrepChecklist = donePrepTasksCount + ingredients.filter((i) => checklist.ingredients[i.id]).length;
  const prepPercent = totalPrepChecklist > 0 ? Math.round((donePrepChecklist / totalPrepChecklist) * 100) : 100;

  return {
    checklist, togglePrepTask, toggleBowlTasks, toggleIngredient, resetPrepChecks,
    donePrepTasksCount, totalPrepChecklist, donePrepChecklist, prepPercent,
  };
}
