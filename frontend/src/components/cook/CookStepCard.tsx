import { BellOff, BellRing, Check, Clock, Pause, Play, RotateCcw } from 'lucide-react';
import { formatSeconds, type TimerState } from '../../hooks/useKitchenTimer';
import type { StepItem } from '../../types/recipe';
import type { IngredientBowlBadge, PrepBowlGroup, StepInlinePrepBucket } from '../../utils/prepBowls';
import { CheckablePrepTaskList, WhileRunningPrepCard } from '../InlinePrepList';
import { StepTextWithBowls } from '../StepTextWithBowls';
import { Button } from '../ui';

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
  onToggleStep: () => void;
  onTogglePrepTask: (taskId: string) => void;
  onToggleTimer: (stepId: string, minutes: number) => void;
  onResetTimer: (stepId: string, minutes: number) => void;
  onDismissRingingTimer: (stepId: string) => void;
}

function StepTimerControls({
  stepId, idx, minutes, timer, onToggleTimer, onResetTimer, onDismissRingingTimer,
}: {
  stepId: string; idx: number; minutes: number; timer: TimerState;
  onToggleTimer: (stepId: string, minutes: number) => void;
  onResetTimer: (stepId: string, minutes: number) => void;
  onDismissRingingTimer: (stepId: string) => void;
}) {
  const isRunning = timer.endsAt != null;
  const toneCls = timer.ringing
    ? 'border-emerald-400 bg-emerald-100 text-emerald-950 ring-2 ring-emerald-400/50'
    : timer.finished ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
    : isRunning ? 'border-terracotta/40 bg-terracotta-soft text-terracotta'
    : 'border-border-warm bg-cream text-ink';

  return (
    <div className={`inline-flex flex-wrap items-center gap-2.5 rounded-xl border px-3.5 py-2 ${toneCls}`}>
      {timer.ringing ? <BellRing className="h-4 w-4 animate-bounce text-emerald-700" /> : <Clock className="h-4 w-4" />}
      <span className="font-mono text-base font-semibold">{timer.finished ? 'Done!' : formatSeconds(timer.remainingSec)}</span>
      {timer.ringing ? (
        <Button variant="emerald" className="h-11" onClick={() => onDismissRingingTimer(stepId)} aria-label={`Silence step ${idx + 1} timer alarm`} icon={<BellOff className="h-4 w-4" />}>
          Stop
        </Button>
      ) : (
        <button type="button" onClick={() => onToggleTimer(stepId, minutes)} className="flex h-11 w-11 items-center justify-center rounded-xl bg-white shadow-sm hover:bg-sand" aria-label={isRunning ? `Pause step ${idx + 1} timer` : `Start step ${idx + 1} timer`}>
          {isRunning ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}
        </button>
      )}
      <button type="button" onClick={() => onResetTimer(stepId, minutes)} className="ml-1 flex h-11 w-11 items-center justify-center rounded-xl bg-white shadow-sm hover:bg-sand" aria-label={`Reset step ${idx + 1} timer`}>
        <RotateCcw className="h-4 w-4" />
      </button>
    </div>
  );
}

export function CookStepCard({
  step, idx, done, timer, miseEnPlaceEnabled, bowlByLetter, inlinePrep, checkedPrep,
  bowlBadgeByTaskId, onToggleStep, onTogglePrepTask, onToggleTimer, onResetTimer, onDismissRingingTimer,
}: CookStepCardProps) {
  const doneInlinePrep = inlinePrep ? inlinePrep.tasks.filter((t) => checkedPrep[t.id]).length : 0;

  return (
    <li className={`rounded-2xl border p-5 transition ${done ? 'border-sage/30 bg-sage-soft/50 opacity-70' : 'border-border-warm bg-white shadow-sm'}`}>
      <div className="flex items-start gap-4">
        <button
          type="button" aria-pressed={done} aria-label={`Mark step ${idx + 1} ${done ? 'not done' : 'done'}`}
          onClick={onToggleStep}
          className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 font-mono text-sm font-bold transition ${
            done ? 'border-sage bg-sage text-white' : 'border-terracotta text-terracotta hover:bg-terracotta-soft'
          }`}
        >
          {done ? <Check className="h-4 w-4" /> : idx + 1}
        </button>
        <div className="flex-1 space-y-3">
          <p onClick={onToggleStep} className={`cursor-pointer text-lg leading-relaxed ${done ? 'text-ink-muted line-through' : 'text-ink'}`}>
            <StepTextWithBowls text={step.text} miseEnPlaceEnabled={miseEnPlaceEnabled} bowlByLetter={bowlByLetter} />
          </p>
          {timer && step.timer_minutes && (
            <StepTimerControls
              stepId={step.id} idx={idx} minutes={step.timer_minutes} timer={timer}
              onToggleTimer={onToggleTimer} onResetTimer={onResetTimer} onDismissRingingTimer={onDismissRingingTimer}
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
}
