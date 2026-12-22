import { useCallback, useEffect, useRef, useState } from 'react';
import type { StepItem } from '../types/recipe';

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

interface WakeLockSentinelLike {
  release: () => Promise<void>;
  addEventListener: (event: 'release', handler: () => void) => void;
  removeEventListener: (event: 'release', handler: () => void) => void;
}

export function formatSeconds(totalSec: number): string {
  const clamped = Math.max(0, totalSec);
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`;
}

/** Acquires & re-acquires Screen Wake Lock while mounted (StrictMode-safe). */
export function useScreenWakeLock(): boolean {
  const [active, setActive] = useState(false);
  const sentinelRef = useRef<WakeLockSentinelLike | null>(null);

  useEffect(() => {
    let mounted = true;
    let inFlight = false;
    const onRelease = () => { if (mounted) setActive(false); };

    const requestLock = async () => {
      if (inFlight || document.visibilityState !== 'visible') return;
      const wakeLock = (navigator as unknown as { wakeLock?: { request: (t: 'screen') => Promise<WakeLockSentinelLike> } }).wakeLock;
      if (!wakeLock) return;
      inFlight = true;
      try {
        const lock = await wakeLock.request('screen');
        if (!mounted) { await lock.release().catch(() => {}); return; }
        if (sentinelRef.current && sentinelRef.current !== lock) {
          sentinelRef.current.removeEventListener('release', onRelease);
          sentinelRef.current.release().catch(() => {});
        }
        lock.addEventListener('release', onRelease);
        sentinelRef.current = lock;
        setActive(true);
      } catch {
        if (mounted) setActive(false);
      } finally {
        inFlight = false;
      }
    };

    const onVisibility = () => { if (document.visibilityState === 'visible') void requestLock(); };
    void requestLock();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      mounted = false;
      document.removeEventListener('visibilitychange', onVisibility);
      const lock = sentinelRef.current;
      if (lock) {
        lock.removeEventListener('release', onRelease);
        lock.release().catch(() => {});
        sentinelRef.current = null;
      }
    };
  }, []);

  return active;
}

const makeIdleTimer = (minutes: number): TimerState => ({
  remainingSec: Math.max(1, Math.round(minutes * 60)), endsAt: null, finished: false, ringing: false,
});

let sharedAudioCtx: AudioContext | null = null;
let sharedAudioUnlocked = false;

/** Unlocks a shared Web Audio context synchronously inside a user click gesture (Safari/iOS autoplay safe). */
export function unlockKitchenAudio(): AudioContext | null {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtx();
      sharedAudioUnlocked = false;
    }
    const ctx = sharedAudioCtx;
    if ((ctx.state as string) !== 'running') ctx.resume().catch(() => {});
    if (!sharedAudioUnlocked) {
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, 22050);
      src.connect(ctx.destination);
      src.start(0);
      if (ctx.state === 'running') sharedAudioUnlocked = true;
    }
    return ctx;
  } catch {
    return null;
  }
}

/** Wall-clock step timers with Web Audio kitchen beep alarm + iOS Safari silent-buffer unlock. */
export function useKitchenTimers(steps: StepItem[]) {
  const activeBeepGainRef = useRef<GainNode | null>(null);
  const beepSeqRef = useRef(0);

  const stopActiveBeep = useCallback((cancelAlarm = true) => {
    if (cancelAlarm) beepSeqRef.current += 1;
    const gain = activeBeepGainRef.current;
    const ctx = sharedAudioCtx;
    if (gain && ctx && ctx.state !== 'closed') {
      try {
        gain.gain.cancelScheduledValues(ctx.currentTime);
        gain.gain.setValueAtTime(0.0001, ctx.currentTime);
        gain.disconnect();
      } catch { /* ignore */ }
    }
    activeBeepGainRef.current = null;
    if (cancelAlarm) {
      try { navigator.vibrate?.(0); } catch { /* ignore */ }
    }
  }, []);

  const playBeepPattern = useCallback(async () => {
    const seq = ++beepSeqRef.current;
    try { navigator.vibrate?.([180, 80, 180, 80, 180]); } catch { /* ignore */ }
    try {
      const ctx = unlockKitchenAudio();
      if (!ctx || ctx.state === 'closed') return;
      if ((ctx.state as string) !== 'running') await ctx.resume();
      if (beepSeqRef.current !== seq || sharedAudioCtx !== ctx || ctx.state !== 'running') return;

      stopActiveBeep(false);
      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(1, ctx.currentTime);
      masterGain.connect(ctx.destination);
      activeBeepGainRef.current = masterGain;

      const now = ctx.currentTime + 0.01;
      for (let i = 0; i < 4; i += 1) {
        const start = now + i * 0.19;
        const end = start + 0.11;
        for (const [type, freq, peak] of [['triangle', 1046.5, 0.28], ['sine', 2093, 0.08]] as const) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = type;
          osc.frequency.setValueAtTime(freq, start);
          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.linearRampToValueAtTime(peak, start + 0.008);
          gain.gain.setValueAtTime(peak, end - 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, end);
          osc.connect(gain);
          gain.connect(masterGain);
          osc.start(start);
          osc.stop(end + 0.01);
        }
      }
    } catch { /* ignore */ }
  }, [stopActiveBeep]);

  useEffect(() => () => { stopActiveBeep(); }, [stopActiveBeep]);

  const [customTimers, setCustomTimers] = useState<CustomTimerMeta[]>([]);
  const customTimersRef = useRef<CustomTimerMeta[]>([]);
  const customSeqRef = useRef(0);
  const [timers, setTimers] = useState<Record<string, TimerState>>(() =>
    Object.fromEntries(steps.filter((s) => s.timer_minutes && s.timer_minutes > 0).map((s) => [s.id, makeIdleTimer(s.timer_minutes!)]))
  );

  useEffect(() => {
    setTimers((prev) => {
      const validIds = new Set<string>([
        ...customTimersRef.current.map((t) => t.id),
        ...steps.filter((s) => s.timer_minutes && s.timer_minutes > 0).map((s) => s.id),
      ]);
      let changed = false;
      const next: Record<string, TimerState> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (validIds.has(k)) next[k] = v;
        else changed = true;
      }
      for (const s of steps) {
        if (s.timer_minutes && s.timer_minutes > 0 && !next[s.id]) {
          next[s.id] = makeIdleTimer(s.timer_minutes);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [steps]);

  const values = Object.values(timers);
  const runningTimerCount = values.filter((t) => t.endsAt !== null).length;
  const hasRunningTimer = runningTimerCount > 0;
  const finishedTimerCount = values.filter((t) => t.finished).length;
  const ringingIds = Object.entries(timers).filter(([, t]) => t.ringing).map(([k]) => k).sort();
  const ringingTimerCount = ringingIds.length;
  const ringingKey = ringingIds.join(',');

  useEffect(() => {
    if (!hasRunningTimer) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      setTimers((prev) => {
        let changed = false;
        const next: Record<string, TimerState> = {};
        for (const [k, t] of Object.entries(prev)) {
          if (t.endsAt === null) { next[k] = t; continue; }
          const remaining = Math.max(0, Math.ceil((t.endsAt - now) / 1000));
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
      });
    }, 250);
    return () => window.clearInterval(id);
  }, [hasRunningTimer]);

  const clearAllRinging = useCallback(() =>
    setTimers((prev) => {
      let changed = false;
      const next: Record<string, TimerState> = {};
      for (const [k, t] of Object.entries(prev)) {
        if (t.ringing) { changed = true; next[k] = { ...t, ringing: false }; }
        else next[k] = t;
      }
      return changed ? next : prev;
    }), []);

  // Repeating beep while ringing (auto-silences after ~65s)
  const prevRingingRef = useRef(0);
  useEffect(() => {
    const prevCount = prevRingingRef.current;
    prevRingingRef.current = ringingTimerCount;
    if (!ringingKey) { stopActiveBeep(); return; }
    let cycles = 0;
    if (ringingTimerCount > prevCount) { cycles = 1; void playBeepPattern(); }
    const id = window.setInterval(() => {
      if (++cycles > 30) { window.clearInterval(id); stopActiveBeep(); clearAllRinging(); return; }
      void playBeepPattern();
    }, 2200);
    return () => window.clearInterval(id);
  }, [ringingKey, ringingTimerCount, stopActiveBeep, playBeepPattern, clearAllRinging]);

  const dismissRingingTimer = (stepId: string) => {
    stopActiveBeep();
    setTimers((prev) => (prev[stepId]?.ringing ? { ...prev, [stepId]: { ...prev[stepId], ringing: false } } : prev));
  };

  const dismissAllRinging = () => { stopActiveBeep(); clearAllRinging(); };

  const toggleTimer = (stepId: string, defaultMinutes: number) => {
    unlockKitchenAudio();
    setTimers((prev) => {
      const cur = prev[stepId];
      if (!cur) return prev;
      if (cur.endsAt !== null) {
        return { ...prev, [stepId]: { remainingSec: Math.max(0, Math.ceil((cur.endsAt - Date.now()) / 1000)), endsAt: null, finished: false, ringing: false } };
      }
      const startSec = cur.remainingSec > 0 ? cur.remainingSec : Math.max(1, Math.round(defaultMinutes * 60));
      return { ...prev, [stepId]: { remainingSec: startSec, endsAt: Date.now() + startSec * 1000, finished: false, ringing: false } };
    });
  };

  const resetTimer = (stepId: string, minutes: number) =>
    setTimers((prev) => ({ ...prev, [stepId]: makeIdleTimer(minutes) }));

  const startCustomTimer = useCallback((seconds: number, label: string): string => {
    unlockKitchenAudio();
    const clampedSec = Math.max(15, Math.min(480 * 60, Math.round(seconds)));
    const cleanLabel = label.trim() || 'Kitchen timer';
    const existing = customTimersRef.current.find(
      (t) => t.totalSec === clampedSec && t.label.toLowerCase() === cleanLabel.toLowerCase()
    );
    const id = existing ? existing.id : `custom-timer-${++customSeqRef.current}`;
    if (!existing) {
      const created = { id, label: cleanLabel, totalSec: clampedSec };
      customTimersRef.current = [...customTimersRef.current, created];
      setCustomTimers((prev) => [...prev, created]);
    }
    setTimers((prev) => ({
      ...prev,
      [id]: { remainingSec: clampedSec, endsAt: Date.now() + clampedSec * 1000, finished: false, ringing: false },
    }));
    return id;
  }, []);

  const removeCustomTimer = (id: string) => {
    if (timers[id]?.ringing) stopActiveBeep();
    customTimersRef.current = customTimersRef.current.filter((t) => t.id !== id);
    setCustomTimers((prev) => prev.filter((t) => t.id !== id));
    setTimers((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  return {
    timers, customTimers, hasRunningTimer, runningTimerCount, finishedTimerCount, ringingTimerCount,
    dismissRingingTimer, dismissAllRinging, toggleTimer, resetTimer, startCustomTimer, removeCustomTimer,
  };
}
