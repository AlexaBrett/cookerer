import type { TimerState } from '../hooks/useKitchenTimer';
import type { ActiveTimerContext, CookModeContext, StepItem } from '../types/recipe';

export function getTimerStatus(state: TimerState, rawTotalSec: number): ActiveTimerContext['status'] | null {
  if (state.ringing) return 'ringing';
  if (state.finished) return 'finished';
  if (state.endsAt !== null) return 'running';
  if (state.remainingSec > 0 && state.remainingSec < rawTotalSec) return 'paused';
  return null;
}

export function collectActiveTimerContexts(
  activeSteps: StepItem[],
  allTimerSteps: StepItem[],
  timers: Record<string, TimerState>
): ActiveTimerContext[] {
  const out: ActiveTimerContext[] = [];
  const seenIds = new Set<string>();

  const pushStepTimer = (step: StepItem, label: string) => {
    if (seenIds.has(step.id) || !step.timer_minutes || step.timer_minutes <= 0) return;
    seenIds.add(step.id);
    const state = timers[step.id];
    const rawTotalSec = Math.max(1, Math.round(step.timer_minutes * 60));
    const status = state ? getTimerStatus(state, rawTotalSec) : null;
    if (!status) return;
    out.push({
      label,
      remaining_seconds: Math.max(0, Math.min(86400, Math.round(state.remainingSec))),
      total_seconds: Math.min(86400, rawTotalSec),
      status,
    });
  };

  activeSteps.forEach((step, idx) => pushStepTimer(step, `Step ${idx + 1}`));
  allTimerSteps.forEach((step, idx) => pushStepTimer(step, `Timer ${idx + 1}`));
  return out.slice(0, 20);
}

export function buildCookChatStatusNote(opts: {
  stage: 'prep' | 'cook';
  miseEnPlaceEnabled: boolean;
  donePrep: number;
  totalPrep: number;
  currentStepNumber: number | null;
  totalSteps: number;
  runningTimerCount: number;
  finishedTimerCount: number;
  ringingTimerCount: number;
}): string {
  const parts: string[] = [];
  if (opts.miseEnPlaceEnabled && opts.stage === 'prep') {
    parts.push(`Prepare ${opts.donePrep}/${opts.totalPrep}`);
  } else if (opts.currentStepNumber !== null) {
    parts.push(`Step ${opts.currentStepNumber}/${opts.totalSteps}`);
  } else if (opts.totalSteps > 0) {
    parts.push('All steps done');
  }

  if (opts.ringingTimerCount > 0) {
    parts.push(`${opts.ringingTimerCount} ${opts.ringingTimerCount === 1 ? 'timer' : 'timers'} ringing!`);
  } else if (opts.finishedTimerCount > 0) {
    parts.push(`${opts.finishedTimerCount} ${opts.finishedTimerCount === 1 ? 'timer' : 'timers'} done`);
  } else if (opts.runningTimerCount > 0) {
    parts.push(`${opts.runningTimerCount} ${opts.runningTimerCount === 1 ? 'timer' : 'timers'} running`);
  }
  return parts.join(' · ') || 'Live Cook Mode';
}

export function buildLiveCookContext(opts: {
  stage: 'prep' | 'cook';
  miseEnPlaceEnabled: boolean;
  useCookbookProse: boolean;
  donePrepChecklist: number;
  totalPrepChecklist: number;
  donePrepTasks: number;
  totalPrepTasks: number;
  activeSteps: StepItem[];
  allTimerSteps: StepItem[];
  checkedSteps: Record<string, boolean>;
  timers: Record<string, TimerState>;
}): { context: CookModeContext; doneStepsCount: number; currentStepNumber: number | null } {
  const effectiveStage: 'prep' | 'cook' = opts.miseEnPlaceEnabled ? opts.stage : 'cook';
  const mode: CookModeContext['mode'] = opts.miseEnPlaceEnabled
    ? 'prepare_first'
    : opts.useCookbookProse
      ? 'cookbook_prose'
      : 'prep_as_you_go';

  const doneStepsCount = opts.activeSteps.filter((s) => opts.checkedSteps[s.id]).length;
  const currentStepIdx = opts.activeSteps.findIndex((s) => !opts.checkedSteps[s.id]);
  const currentStepNumber = currentStepIdx >= 0 ? currentStepIdx + 1 : null;
  const rawStepText = currentStepIdx >= 0 ? opts.activeSteps[currentStepIdx].text.trim() : null;
  const currentStepText = rawStepText && rawStepText.length > 500 ? `${rawStepText.slice(0, 499).trimEnd()}…` : rawStepText;

  const [donePrepCount, totalPrepCount] =
    mode === 'prepare_first'
      ? [opts.donePrepChecklist, opts.totalPrepChecklist]
      : mode === 'prep_as_you_go'
        ? [opts.donePrepTasks, opts.totalPrepTasks]
        : [0, 0];

  return {
    doneStepsCount,
    currentStepNumber,
    context: {
      stage: effectiveStage,
      mode,
      done_prep_count: donePrepCount,
      total_prep_count: totalPrepCount,
      done_steps_count: doneStepsCount,
      total_steps_count: opts.activeSteps.length,
      current_step_number: effectiveStage === 'cook' ? currentStepNumber : null,
      current_step_text: effectiveStage === 'cook' ? currentStepText : null,
      active_timers: collectActiveTimerContexts(opts.activeSteps, opts.allTimerSteps, opts.timers),
    },
  };
}
