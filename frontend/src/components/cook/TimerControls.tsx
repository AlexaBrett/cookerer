import { BellOff, BellRing, Clock, Pause, Play, RotateCcw, X } from 'lucide-react';
import { formatSeconds, type TimerState } from '../../hooks/useKitchenTimer';
import { Button } from '../ui';

interface TimerControlsProps {
  id: string;
  label?: string;
  ariaPrefix: string;
  minutes: number;
  timer: TimerState;
  size?: 'sm' | 'lg';
  onToggle: (id: string, minutes: number) => void;
  onReset: (id: string, minutes: number) => void;
  onDismissRinging: (id: string) => void;
  onRemove?: (id: string) => void;
}

const FOCUS_CLS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-terracotta';

function resolveTone(timer: TimerState, running: boolean, large: boolean): string {
  if (timer.ringing) {
    return large
      ? 'border-emerald-400 bg-emerald-100 text-emerald-950 ring-2 ring-emerald-400/50'
      : 'animate-pulse border-emerald-400 bg-emerald-600 text-white';
  }
  if (timer.finished) return 'border-emerald-300 bg-emerald-50 text-emerald-900';
  if (running) return 'border-terracotta/40 bg-terracotta-soft text-terracotta-dark';
  return 'border-border-warm bg-cream text-ink';
}

function TimerPrimaryAction({
  id, ariaPrefix, minutes, timer, running, large, btnCls, onToggle, onDismissRinging,
}: {
  id: string; ariaPrefix: string; minutes: number; timer: TimerState; running: boolean; large: boolean; btnCls: string;
  onToggle: (id: string, minutes: number) => void;
  onDismissRinging: (id: string) => void;
}) {
  if (timer.ringing) {
    if (large) {
      return (
        <Button variant="emerald" className="h-11" onClick={() => onDismissRinging(id)} aria-label={`Silence ${ariaPrefix} timer alarm`} icon={<BellOff className="h-4 w-4" aria-hidden="true" />}>
          Stop
        </Button>
      );
    }
    return (
      <button
        type="button"
        onClick={() => onDismissRinging(id)}
        aria-label={`Silence ${ariaPrefix} timer`}
        className={`inline-flex h-9 items-center gap-1 rounded-lg bg-white/20 px-2.5 text-xs font-semibold hover:bg-white/30 ${FOCUS_CLS}`}
      >
        <BellOff className="h-3.5 w-3.5" aria-hidden="true" /> Stop
      </button>
    );
  }
  const iconCls = large ? 'h-5 w-5' : 'h-4 w-4';
  return (
    <button
      type="button"
      onClick={() => onToggle(id, minutes)}
      aria-label={running ? `Pause ${ariaPrefix} timer` : `Start ${ariaPrefix} timer`}
      className={btnCls}
    >
      {running ? <Pause className={iconCls} aria-hidden="true" /> : <Play className={iconCls} aria-hidden="true" />}
    </button>
  );
}

export function TimerControls({
  id, label, ariaPrefix, minutes, timer, size = 'sm', onToggle, onReset, onDismissRinging, onRemove,
}: TimerControlsProps) {
  const large = size === 'lg';
  const running = timer.endsAt !== null;
  const toneCls = resolveTone(timer, running, large);
  const btnCls = large
    ? `flex h-11 w-11 items-center justify-center rounded-xl bg-white shadow-sm hover:bg-sand ${FOCUS_CLS}`
    : `inline-flex h-9 w-9 items-center justify-center rounded-lg ${timer.ringing ? 'hover:bg-white/25' : 'hover:bg-black/10'} ${FOCUS_CLS}`;

  return (
    <div className={`inline-flex flex-wrap items-center rounded-xl border ${large ? 'gap-2.5 px-3.5 py-2' : 'gap-1.5 px-3 py-1 text-xs'} ${toneCls}`}>
      {large && (timer.ringing ? <BellRing className="h-4 w-4 animate-bounce text-emerald-700" aria-hidden="true" /> : <Clock className="h-4 w-4" aria-hidden="true" />)}
      {label && <span title={label} className="max-w-[140px] truncate font-medium">{label}</span>}
      <span className={`font-mono font-semibold ${large ? 'text-base' : ''}`}>
        {large && timer.finished ? 'Done!' : formatSeconds(timer.remainingSec)}
      </span>
      <TimerPrimaryAction
        id={id} ariaPrefix={ariaPrefix} minutes={minutes} timer={timer} running={running}
        large={large} btnCls={btnCls} onToggle={onToggle} onDismissRinging={onDismissRinging}
      />
      <button
        type="button"
        onClick={() => onReset(id, minutes)}
        aria-label={`Reset ${ariaPrefix} timer`}
        className={`${btnCls} ${large ? 'ml-1' : ''}`}
      >
        <RotateCcw className="h-4 w-4" aria-hidden="true" />
      </button>
      {onRemove && (
        <button
          type="button"
          onClick={() => onRemove(id)}
          aria-label={`Remove ${ariaPrefix} timer`}
          className={btnCls}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
