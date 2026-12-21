import { BellOff, Clock, Pause, Play, RotateCcw, X } from 'lucide-react';
import { formatSeconds, type CustomTimerMeta, type TimerState } from '../../hooks/useKitchenTimer';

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
          const running = state.endsAt !== null;
          const minutes = meta.minutes;
          const hoverCls = state.ringing ? 'hover:bg-white/25' : 'hover:bg-black/10';
          const pillTone = state.ringing
            ? 'animate-pulse border-emerald-400 bg-emerald-600 text-white'
            : state.finished
              ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
              : running
                ? 'border-terracotta/40 bg-terracotta-soft text-terracotta-dark'
                : 'border-border-warm bg-cream text-ink';
          return (
            <div key={meta.id} className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1 text-xs ${pillTone}`}>
              <span title={meta.label} className="max-w-[140px] truncate font-medium">{meta.label}</span>
              <span className="font-mono font-semibold">{formatSeconds(state.remainingSec)}</span>
              {state.ringing ? (
                <button
                  type="button"
                  onClick={() => onDismissRingingTimer(meta.id)}
                  aria-label={`Silence ${meta.label} timer`}
                  className="inline-flex h-9 items-center gap-1 rounded-lg bg-white/20 px-2.5 text-xs font-semibold hover:bg-white/30"
                >
                  <BellOff className="h-3.5 w-3.5" aria-hidden="true" /> Stop
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onToggleTimer(meta.id, minutes)}
                  aria-label={running ? `Pause ${meta.label} timer` : `Start ${meta.label} timer`}
                  className={`inline-flex h-9 w-9 items-center justify-center rounded-lg ${hoverCls}`}
                >
                  {running ? <Pause className="h-4 w-4" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
                </button>
              )}
              <button
                type="button"
                onClick={() => onResetTimer(meta.id, minutes)}
                aria-label={`Reset ${meta.label} timer`}
                className={`inline-flex h-9 w-9 items-center justify-center rounded-lg ${hoverCls}`}
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
              </button>
              {meta.removable && (
                <button
                  type="button"
                  onClick={() => onRemoveTimer(meta.id)}
                  aria-label={`Remove ${meta.label} timer`}
                  className={`inline-flex h-9 w-9 items-center justify-center rounded-lg ${hoverCls}`}
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
