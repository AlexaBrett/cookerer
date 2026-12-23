import { memo, useId } from 'react';
import { Badge } from '@mantine/core';
import { Check } from 'lucide-react';
import type { TimerState } from '../../hooks/useKitchenTimer';
import type { StepItem } from '../../types/recipe';
import type { IngredientBowlBadge, PrepBowlGroup, StepInlinePrepBucket } from '../../utils/prepBowls';
import { CheckablePrepTaskList, WhileRunningPrepCard } from '../InlinePrepList';
import { StepTextWithBowls } from '../StepTextWithBowls';
import { TimerPill } from './CustomTimersBar';

interface CookStepCardProps {
  step: StepItem;
  idx: number;
  done: boolean;
  isCurrent: boolean;
  timer?: TimerState;
  miseEnPlaceEnabled: boolean;
  bowlByLetter: Map<string, PrepBowlGroup>;
  inlinePrep?: StepInlinePrepBucket;
  checkedPrep: Record<string, boolean>;
  bowlBadgeByTaskId: Map<string, IngredientBowlBadge>;
  onToggleStep: (stepId: string) => void;
  onTogglePrepTask: (taskId: string) => void;
  onToggleTimer: (stepId: string, minutes: number) => void;
  onResetTimer: (stepId: string, minutes: number) => void;
  onDismissRingingTimer: (stepId: string) => void;
}

type StepVisualState = 'done' | 'current' | 'upcoming';

const STEP_STYLES: Record<StepVisualState, { card: string; checkbox: string; label: string; focusRing: string }> = {
  done: {
    card: 'border-sage/30 bg-sage-soft/60',
    checkbox: 'border-sage bg-sage text-white group-hover:border-sage-dark group-hover:bg-sage-dark',
    label: 'text-sage-dark',
    focusRing: 'focus-visible:ring-sage-dark',
  },
  current: {
    card: 'border-terracotta/50 bg-white shadow-md ring-2 ring-terracotta/15',
    checkbox: 'border-terracotta bg-white group-hover:bg-terracotta-soft',
    label: 'text-terracotta-dark',
    focusRing: 'focus-visible:ring-terracotta-dark',
  },
  upcoming: {
    card: 'border-border-warm bg-white shadow-sm',
    checkbox: 'border-ink-muted/80 bg-white group-hover:border-terracotta group-hover:bg-terracotta-soft/50',
    label: 'text-ink-muted',
    focusRing: 'focus-visible:ring-terracotta-dark',
  },
};

export const CookStepCard = memo(function CookStepCard({
  step, idx, done, isCurrent, timer, miseEnPlaceEnabled, bowlByLetter, inlinePrep, checkedPrep,
  bowlBadgeByTaskId, onToggleStep, onTogglePrepTask, onToggleTimer, onResetTimer, onDismissRingingTimer,
}: CookStepCardProps) {
  const stepTextId = useId();
  const stepState: StepVisualState = done ? 'done' : isCurrent ? 'current' : 'upcoming';
  const activeCurrent = stepState === 'current';
  const styles = STEP_STYLES[stepState];
  const doneInlinePrep = inlinePrep ? inlinePrep.tasks.filter((t) => checkedPrep[t.id]).length : 0;
  const handleToggle = () => onToggleStep(step.id);

  return (
    <li
      aria-current={activeCurrent ? 'step' : undefined}
      className={`rounded-2xl border p-5 transition ${styles.card}`}
    >
      <div className="flex items-start gap-1.5">
        <button
          type="button"
          role="checkbox"
          aria-checked={done}
          aria-label={`Step ${idx + 1} done`}
          aria-describedby={stepTextId}
          onClick={handleToggle}
          className={`group -ml-2.5 -mt-2.5 flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl transition focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 ${styles.focusRing}`}
        >
          <span
            aria-hidden="true"
            className={`flex h-6 w-6 items-center justify-center rounded-lg border-2 transition ${styles.checkbox}`}
          >
            {done && <Check className="h-4 w-4 stroke-[2.5]" />}
          </span>
        </button>
        <div className="min-w-0 flex-1 space-y-2.5">
          <div className="flex min-h-6 flex-wrap items-center gap-2">
            <span className={`font-mono text-xs font-bold uppercase tracking-wide ${styles.label}`}>
              Step {idx + 1}
            </span>
            {activeCurrent && <Badge variant="light" color="terracotta" size="sm">Current</Badge>}
            {done && <Badge variant="light" color="sage" size="sm">Done</Badge>}
          </div>
          <p id={stepTextId} className={`text-lg leading-relaxed ${done ? 'text-ink-muted line-through' : 'text-ink'}`}>
            <StepTextWithBowls text={step.text} miseEnPlaceEnabled={miseEnPlaceEnabled} bowlByLetter={bowlByLetter} />
          </p>
          {timer && step.timer_minutes && (
            <TimerPill
              id={step.id}
              ariaPrefix={`step ${idx + 1}`}
              minutes={step.timer_minutes}
              timer={timer}
              onToggle={onToggleTimer}
              onReset={onResetTimer}
              onDismissRinging={onDismissRingingTimer}
            />
          )}
          {inlinePrep && inlinePrep.tasks.length > 0 && (
            <WhileRunningPrepCard totalMinutes={inlinePrep.totalMinutes} timerMinutes={inlinePrep.timerMinutes} countLabel={`${doneInlinePrep}/${inlinePrep.tasks.length}`}>
              <CheckablePrepTaskList tasks={inlinePrep.tasks} checkedMap={checkedPrep} bowlBadgeByTaskId={bowlBadgeByTaskId} onToggle={onTogglePrepTask} />
            </WhileRunningPrepCard>
          )}
        </div>
      </div>
    </li>
  );
});
