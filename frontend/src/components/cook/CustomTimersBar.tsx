import { Clock } from 'lucide-react';
import type { CustomTimerMeta, TimerState } from '../../hooks/useKitchenTimer';
import { TimerControls } from './TimerControls';

export interface HiddenStepTimerMeta {
  id: string;
  label: string;
  minutes: number;
}

interface CustomTimersBarProps {
  customTimers: CustomTimerMeta[];
  hiddenStepTimers?: HiddenStepTimerMeta[];
  timers: Record<string, TimerState>;
  onToggleTimer: (id: string, minutes: number) => void;
  onResetTimer: (id: string, minutes: number) => void;
  onDismissRingingTimer: (id: string) => void;
  onRemoveTimer: (id: string) => void;
}

export function CustomTimersBar({
  customTimers, hiddenStepTimers = [], timers, onToggleTimer, onResetTimer, onDismissRingingTimer, onRemoveTimer,
}: CustomTimersBarProps) {
  const items = [
    ...customTimers.map((t) => ({ id: t.id, label: t.label, minutes: t.totalSec / 60, removable: true })),
    ...hiddenStepTimers.map((t) => ({ id: t.id, label: t.label, minutes: t.minutes, removable: false })),
  ].filter((t) => Boolean(timers[t.id]));
  if (items.length === 0) return null;

  const hasHiddenStep = items.some((t) => !t.removable);
  const heading = hasHiddenStep ? 'Active Timers' : 'Chat Timers';

  return (
    <div className="mx-auto mb-4 flex max-w-3xl flex-wrap items-center gap-2 rounded-2xl border border-border-warm bg-white px-3.5 py-2.5 shadow-2xs">
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">
        <Clock className="h-3.5 w-3.5 text-terracotta" aria-hidden="true" />
        {heading}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {items.map((meta) => {
          const state = timers[meta.id];
          if (!state) return null;
          return (
            <TimerControls
              key={meta.id}
              id={meta.id}
              label={meta.label}
              ariaPrefix={meta.label}
              minutes={meta.minutes}
              timer={state}
              size="sm"
              onToggle={onToggleTimer}
              onReset={onResetTimer}
              onDismissRinging={onDismissRingingTimer}
              onRemove={meta.removable ? onRemoveTimer : undefined}
            />
          );
        })}
      </div>
    </div>
  );
}
