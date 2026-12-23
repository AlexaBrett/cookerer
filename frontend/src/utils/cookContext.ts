import type { CustomTimerMeta, TimerState } from '../hooks/useKitchenTimer';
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
  timers: Record<string, TimerState>,
  customTimers: CustomTimerMeta[] = []
): ActiveTimerContext[] {
  const out: ActiveTimerContext[] = [];
  const seenIds = new Set<string>();

  const pushTimer = (id: string, rawTotalSec: number, resolveLabel: () => string) => {
    if (seenIds.has(id)) return;
    seenIds.add(id);
    if (rawTotalSec <= 0) return;
    const state = timers[id];
    const status = state ? getTimerStatus(state, rawTotalSec) : null;
    if (!status) return;
    out.push({
      label: resolveLabel(),
      remaining_seconds: Math.max(0, Math.min(86400, Math.round(state.remainingSec))),
      total_seconds: Math.min(86400, rawTotalSec),
      status,
    });
  };

  let otherIdx = 0;
  activeSteps.forEach((step, idx) => {
    const rawTotal = step.timer_minutes && step.timer_minutes > 0 ? Math.max(1, Math.round(step.timer_minutes * 60)) : 0;
    pushTimer(step.id, rawTotal, () => `Step ${idx + 1}`);
  });
  allTimerSteps.forEach((step) => {
    const rawTotal = step.timer_minutes && step.timer_minutes > 0 ? Math.max(1, Math.round(step.timer_minutes * 60)) : 0;
    pushTimer(step.id, rawTotal, () => `Other view timer ${++otherIdx}`);
  });
  customTimers.forEach((meta) => {
    pushTimer(meta.id, Math.max(1, Math.round(meta.totalSec)), () => meta.label.slice(0, 120));
  });
  return out.slice(0, 20);
}

export function computeCookStepProgress(
  activeSteps: StepItem[],
  checkedSteps: Record<string, boolean>
): { doneStepsCount: number; currentStepIdx: number; currentStepNumber: number | null } {
  const doneStepsCount = activeSteps.filter((s) => checkedSteps[s.id]).length;
  const currentStepIdx = activeSteps.findIndex((s) => !checkedSteps[s.id]);
  return { doneStepsCount, currentStepIdx, currentStepNumber: currentStepIdx >= 0 ? currentStepIdx + 1 : null };
}

export function buildCookChatStatusNote(
  context: Pick<CookModeContext, 'stage' | 'done_prep_count' | 'total_prep_count' | 'current_step_number' | 'total_steps_count'>,
  counts: { runningTimerCount: number; finishedTimerCount: number; ringingTimerCount: number }
): string {
  const parts: string[] = [];
  if (context.stage === 'prep') {
    parts.push(`Prepare ${context.done_prep_count}/${context.total_prep_count}`);
  } else if (context.current_step_number !== null) {
    parts.push(`Step ${context.current_step_number}/${context.total_steps_count}`);
  } else if (context.total_steps_count > 0) {
    parts.push('All steps done');
  }

  if (counts.ringingTimerCount > 0) {
    parts.push(`${counts.ringingTimerCount} ${counts.ringingTimerCount === 1 ? 'timer' : 'timers'} ringing!`);
  } else if (counts.finishedTimerCount > 0) {
    parts.push(`${counts.finishedTimerCount} ${counts.finishedTimerCount === 1 ? 'timer' : 'timers'} done`);
  } else if (counts.runningTimerCount > 0) {
    parts.push(`${counts.runningTimerCount} ${counts.runningTimerCount === 1 ? 'timer' : 'timers'} running`);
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
  customTimers?: CustomTimerMeta[];
  checkedSteps: Record<string, boolean>;
  timers: Record<string, TimerState>;
}): CookModeContext {
  const effectiveStage: 'prep' | 'cook' = opts.miseEnPlaceEnabled ? opts.stage : 'cook';
  const mode: CookModeContext['mode'] = opts.miseEnPlaceEnabled
    ? 'prepare_first'
    : opts.useCookbookProse
      ? 'cookbook_prose'
      : 'prep_as_you_go';

  const { doneStepsCount, currentStepIdx, currentStepNumber } = computeCookStepProgress(opts.activeSteps, opts.checkedSteps);
  const rawStepText = currentStepIdx >= 0 ? opts.activeSteps[currentStepIdx].text.trim() : null;
  const currentStepText = rawStepText && rawStepText.length > 500 ? `${rawStepText.slice(0, 499).trimEnd()}…` : rawStepText;

  const [donePrepCount, totalPrepCount] =
    mode === 'prepare_first'
      ? [opts.donePrepChecklist, opts.totalPrepChecklist]
      : mode === 'prep_as_you_go'
        ? [opts.donePrepTasks, opts.totalPrepTasks]
        : [0, 0];

  return {
    stage: effectiveStage,
    mode,
    done_prep_count: donePrepCount,
    total_prep_count: totalPrepCount,
    done_steps_count: doneStepsCount,
    total_steps_count: opts.activeSteps.length,
    current_step_number: effectiveStage === 'cook' ? currentStepNumber : null,
    current_step_text: effectiveStage === 'cook' ? currentStepText : null,
    active_timers: collectActiveTimerContexts(opts.activeSteps, opts.allTimerSteps, opts.timers, opts.customTimers),
  };
}
