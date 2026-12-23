import { memo } from 'react';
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

export const CookStepCard = memo(function CookStepCard({
  step, idx, done, timer, miseEnPlaceEnabled, bowlByLetter, inlinePrep, checkedPrep,
  bowlBadgeByTaskId, onToggleStep, onTogglePrepTask, onToggleTimer, onResetTimer, onDismissRingingTimer,
}: CookStepCardProps) {
  const doneInlinePrep = inlinePrep ? inlinePrep.tasks.filter((t) => checkedPrep[t.id]).length : 0;
  const handleToggle = () => onToggleStep(step.id);

  return (
    <li className={`rounded-2xl border p-5 transition ${done ? 'border-sage/30 bg-sage-soft/50' : 'border-border-warm bg-white shadow-sm'}`}>
      <div className="flex items-start gap-4">
        <button
          type="button" aria-pressed={done} aria-label={`Mark step ${idx + 1} ${done ? 'not done' : 'done'}`}
          onClick={handleToggle}
          className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 font-mono text-sm font-bold transition focus-ring ${
            done ? 'border-sage bg-sage text-white' : 'border-terracotta text-terracotta hover:bg-terracotta-soft'
          }`}
        >
          {done ? <Check className="h-4 w-4" /> : idx + 1}
        </button>
        <div className="flex-1 space-y-3">
          <p onClick={handleToggle} className={`cursor-pointer text-lg leading-relaxed ${done ? 'text-ink-muted line-through' : 'text-ink'}`}>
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
