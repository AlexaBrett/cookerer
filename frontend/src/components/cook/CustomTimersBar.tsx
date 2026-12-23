import { ActionIcon, Button } from '@mantine/core';
import { BellOff, Clock, Pause, Play, RotateCcw, X } from 'lucide-react';
import { formatSeconds, type CustomTimerMeta, type TimerState } from '../../hooks/useKitchenTimer';

export interface HiddenStepTimerMeta {
  id: string;
  label: string;
  minutes: number;
}

function getTimerVisual(timer: TimerState, iconCls: string) {
  if (timer.ringing) {
    return {
      box: 'border-emerald-400 bg-emerald-50 ring-2 ring-emerald-300/60',
      color: 'teal',
      label: 'Silence',
      icon: <BellOff className={iconCls} />,
    };
  }
  if (timer.endsAt !== null) {
    return {
      box: 'border-terracotta/40 bg-terracotta-soft',
      color: 'ink.9',
      label: 'Pause',
      icon: <Pause className={iconCls} />,
    };
  }
  return {
    box: timer.finished ? 'border-emerald-300 bg-emerald-50' : 'border-border-warm bg-cream',
    color: 'terracotta',
    label: timer.finished ? 'Restart' : 'Start',
    icon: <Play className={iconCls} />,
  };
}

export function TimerPill({
  id, label, ariaPrefix, minutes, timer, compact = false, onToggle, onReset, onDismissRinging, onRemove,
}: {
  id: string; label?: string; ariaPrefix: string; minutes: number; timer: TimerState; compact?: boolean;
  onToggle: (id: string, minutes: number) => void;
  onReset: (id: string, minutes: number) => void;
  onDismissRinging: (id: string) => void;
  onRemove?: (id: string) => void;
}) {
  const iconCls = compact ? 'h-3 w-3' : 'h-3.5 w-3.5';
  const actionSize = compact ? 'md' : 'lg';
  const vis = getTimerVisual(timer, iconCls);

  return (
    <div className={`inline-flex flex-wrap items-center gap-2 rounded-xl border ${compact ? 'px-2.5 py-1.5 text-xs' : 'px-3.5 py-2 text-sm'} ${vis.box}`}>
      {!compact && <Clock className={`h-4 w-4 ${timer.finished ? 'text-emerald-700' : 'text-terracotta'}`} />}
      {label && <span className="max-w-[160px] truncate font-medium text-ink" title={label}>{label}</span>}
      <span className={`font-mono font-semibold ${compact ? 'text-xs' : 'text-base'} ${timer.finished ? 'text-emerald-800' : 'text-ink'}`}>
        {timer.ringing ? 'DONE!' : formatSeconds(timer.remainingSec)}
      </span>
      <Button
        size={compact ? 'compact-xs' : 'xs'}
        color={vis.color}
        aria-label={`${vis.label} ${ariaPrefix} timer`}
        className={timer.ringing ? 'animate-pulse' : undefined}
        onClick={() => (timer.ringing ? onDismissRinging(id) : onToggle(id, minutes))}
        leftSection={vis.icon}
      >
        {vis.label}
      </Button>
      <ActionIcon variant="subtle" color="ink" size={actionSize} onClick={() => onReset(id, minutes)} title={`Reset ${ariaPrefix} timer`} aria-label={`Reset ${ariaPrefix} timer`}>
        <RotateCcw className={iconCls} />
      </ActionIcon>
      {onRemove && (
        <ActionIcon variant="subtle" color="red" size={actionSize} onClick={() => onRemove(id)} title={`Dismiss ${ariaPrefix} timer`} aria-label={`Dismiss ${ariaPrefix} timer`}>
          <X className="h-3 w-3" />
        </ActionIcon>
      )}
    </div>
  );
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

  const heading = items.some((t) => !t.removable) ? 'Active Timers' : 'Chat Timers';

  return (
    <div className="mx-auto mb-4 flex max-w-3xl flex-wrap items-center gap-2 rounded-2xl border border-border-warm bg-white px-3.5 py-2.5 shadow-2xs">
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">
        <Clock className="h-3.5 w-3.5 text-terracotta" aria-hidden="true" />
        {heading}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {items.map((meta) => (
          <TimerPill
            key={meta.id}
            id={meta.id}
            label={meta.label}
            ariaPrefix={meta.label}
            minutes={meta.minutes}
            timer={timers[meta.id]}
            compact
            onToggle={onToggleTimer}
            onReset={onResetTimer}
            onDismissRinging={onDismissRingingTimer}
            onRemove={meta.removable ? onRemoveTimer : undefined}
          />
        ))}
      </div>
    </div>
  );
}
