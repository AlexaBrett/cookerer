export interface TimerState {
  remainingSec: number;
  endsAt: number | null;
  finished: boolean;
  ringing: boolean;
}

export interface CustomTimerMeta {
  id: string;
  label: string;
  totalSec: number;
}

export function formatSeconds(totalSec: number): string {
  const clamped = Math.max(0, totalSec);
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`;
}

export function makeIdleTimer(minutes: number): TimerState {
  return {
    remainingSec: Math.max(1, Math.round(minutes * 60)),
    endsAt: null,
    finished: false,
    ringing: false,
  };
}

export function clampCustomTimerSeconds(seconds: number): number {
  return Math.max(15, Math.min(480 * 60, Math.round(seconds)));
}

export function tickTimers(prev: Record<string, TimerState>, nowMs: number): Record<string, TimerState> {
  let changed = false;
  const next: Record<string, TimerState> = {};
  for (const [k, t] of Object.entries(prev)) {
    if (t.endsAt === null) {
      next[k] = t;
      continue;
    }
    const remaining = Math.max(0, Math.ceil((t.endsAt - nowMs) / 1000));
    if (remaining <= 0) {
      changed = true;
      next[k] = { remainingSec: 0, endsAt: null, finished: true, ringing: true };
    } else if (remaining !== t.remainingSec) {
      changed = true;
      next[k] = { ...t, remainingSec: remaining };
    } else {
      next[k] = t;
    }
  }
  return changed ? next : prev;
}

export function toggleTimerState(cur: TimerState, defaultMinutes: number, nowMs: number): TimerState {
  if (cur.endsAt !== null) {
    return {
      remainingSec: Math.max(0, Math.ceil((cur.endsAt - nowMs) / 1000)),
      endsAt: null,
      finished: false,
      ringing: false,
    };
  }
  const startSec = cur.remainingSec > 0 ? cur.remainingSec : Math.max(1, Math.round(defaultMinutes * 60));
  return {
    remainingSec: startSec,
    endsAt: nowMs + startSec * 1000,
    finished: false,
    ringing: false,
  };
}
