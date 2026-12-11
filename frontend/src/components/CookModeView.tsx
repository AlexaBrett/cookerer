import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowRight,
  BellOff,
  BellRing,
  Bot,
  Check,
  Clock,
  Flame,
  ListChecks,
  Pause,
  Play,
  RotateCcw,
  Save,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import type {
  ChatContextSummary,
  ChatMessageOut,
  IngredientItem,
  PrepTaskItem,
  RecipeData,
  StepItem,
} from '../types/recipe';
import {
  buildPrepAsYouGoPlan,
  formatPrepMinutes,
  groupPrepTasksByBowl,
  isAdvancePrepTask,
} from '../utils/prepBowls';
import { ChatPanel } from './ChatPanel';
import { StepTextWithBowls } from './StepTextWithBowls';

export type CookStage = 'prep' | 'cook';

export interface GeneratedMiseEnPlacePayload {
  prep_tasks: PrepTaskItem[];
  steps?: StepItem[] | null;
  cookbook_steps?: StepItem[] | null;
}

export interface CookModeChatProps {
  messages: ChatMessageOut[];
  contextSummary: ChatContextSummary | null;
  streamingText: string;
  isStreaming: boolean;
  error: string | null;
  onSend: (message: string) => Promise<void>;
  onClear: () => Promise<void>;
  onDraftFromChat?: (instruction?: string) => void;
  draftSuggestionTitle?: string;
  draftSuggestionActionLabel?: string;
}

interface CookModeViewProps {
  recipeTitle: string;
  versionNumber: number;
  data: RecipeData;
  stage: CookStage;
  onStageChange: (nextStage: CookStage) => void;
  miseEnPlaceEnabled: boolean;
  onToggleMiseEnPlace: (enabled: boolean) => void;
  generatingPrep?: boolean;
  onGenerateMiseEnPlace?: () => Promise<GeneratedMiseEnPlacePayload | null>;
  onSaveMiseEnPlace?: (payload: GeneratedMiseEnPlacePayload) => Promise<void>;
  chat?: CookModeChatProps;
  onClose: () => void;
}

interface TimerState {
  remainingSec: number;
  endsAt: number | null;
  finished: boolean;
  ringing: boolean;
}

interface WakeLockSentinelLike {
  release: () => Promise<void>;
  addEventListener: (event: 'release', handler: () => void) => void;
  removeEventListener: (event: 'release', handler: () => void) => void;
}

function formatSeconds(totalSec: number): string {
  const clamped = Math.max(0, totalSec);
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function CookModeView({
  recipeTitle,
  versionNumber,
  data,
  stage,
  onStageChange,
  miseEnPlaceEnabled,
  onToggleMiseEnPlace,
  generatingPrep = false,
  onGenerateMiseEnPlace,
  onSaveMiseEnPlace,
  chat,
  onClose,
}: CookModeViewProps) {
  const [localPrepTasks, setLocalPrepTasks] = useState<PrepTaskItem[]>(data.prep_tasks);
  const [localSteps, setLocalSteps] = useState<StepItem[]>(data.steps);
  const [localCookbookSteps, setLocalCookbookSteps] = useState<StepItem[]>(
    data.cookbook_steps ?? []
  );
  const [prepUnsaved, setPrepUnsaved] = useState(false);
  const [savingPrep, setSavingPrep] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);

  const [checkedPrep, setCheckedPrep] = useState<Record<string, boolean>>({});
  const [checkedIngredients, setCheckedIngredients] = useState<Record<string, boolean>>({});
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>({});
  const [showIngredientsDrawer, setShowIngredientsDrawer] = useState(false);
  const [showChatDrawer, setShowChatDrawer] = useState(false);
  const showChatDrawerRef = useRef(false);
  showChatDrawerRef.current = showChatDrawer;
  const prevShowChatDrawerRef = useRef(false);
  const chatToggleBtnRef = useRef<HTMLButtonElement | null>(null);
  const chatDrawerRef = useRef<HTMLElement | null>(null);
  const [upfrontCollapsed, setUpfrontCollapsed] = useState(false);

  // Screen Wake Lock
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);

  // Single lazily-created AudioContext unlocked on user gesture and closed on unmount
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioUnlockedRef = useRef(false);
  const activeBeepGainRef = useRef<GainNode | null>(null);
  const beepSeqRef = useRef(0);

  const stopActiveBeep = (cancelAlarm = true) => {
    if (cancelAlarm) {
      beepSeqRef.current += 1;
    }
    const gain = activeBeepGainRef.current;
    const ctx = audioCtxRef.current;
    if (gain && ctx && ctx.state !== 'closed') {
      try {
        gain.gain.cancelScheduledValues(ctx.currentTime);
        gain.gain.setValueAtTime(0.0001, ctx.currentTime);
        gain.disconnect();
      } catch {
        // ignore audio node errors
      }
    }
    activeBeepGainRef.current = null;
    if (cancelAlarm) {
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(0);
        }
      } catch {
        // ignore
      }
    }
  };

  const ensureAudioUnlocked = () => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioCtx();
        audioUnlockedRef.current = false;
      }
      const ctx = audioCtxRef.current;
      // Handle both 'suspended' and iOS Safari's 'interrupted' state
      if ((ctx.state as string) !== 'running') {
        ctx.resume().catch(() => {});
      }
      // Play a 1-sample silent buffer during the user gesture to reliably unlock iOS/Safari audio
      if (!audioUnlockedRef.current) {
        const buffer = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(ctx.destination);
        src.start(0);
        audioUnlockedRef.current = true;
      }
    } catch {
      // ignore unsupported audio environments
    }
  };

  const playTimerBeepPattern = async () => {
    const seq = ++beepSeqRef.current;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([180, 80, 180, 80, 180]);
      }
    } catch {
      // ignore unsupported vibration
    }
    try {
      ensureAudioUnlocked();
      const ctx = audioCtxRef.current;
      if (!ctx || ctx.state === 'closed') return;
      if ((ctx.state as string) !== 'running') {
        await ctx.resume();
      }
      // Abort if silenced/unmounted or superseded while awaiting resume()
      if (beepSeqRef.current !== seq || audioCtxRef.current !== ctx || ctx.state !== 'running') {
        return;
      }

      // Crisp 4-pulse kitchen timer beep pattern (C6 + soft C7 harmonic)
      stopActiveBeep(false);
      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(1, ctx.currentTime);
      masterGain.connect(ctx.destination);
      activeBeepGainRef.current = masterGain;

      const now = ctx.currentTime + 0.01;
      for (let i = 0; i < 4; i += 1) {
        const start = now + i * 0.19;
        const end = start + 0.11;

        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        const gain1 = ctx.createGain();
        const gain2 = ctx.createGain();

        osc1.type = 'triangle';
        osc1.frequency.setValueAtTime(1046.5, start);
        osc2.type = 'sine';
        osc2.frequency.setValueAtTime(2093, start);

        gain1.gain.setValueAtTime(0.0001, start);
        gain1.gain.linearRampToValueAtTime(0.28, start + 0.008);
        gain1.gain.setValueAtTime(0.28, end - 0.02);
        gain1.gain.exponentialRampToValueAtTime(0.0001, end);

        gain2.gain.setValueAtTime(0.0001, start);
        gain2.gain.linearRampToValueAtTime(0.08, start + 0.008);
        gain2.gain.setValueAtTime(0.08, end - 0.02);
        gain2.gain.exponentialRampToValueAtTime(0.0001, end);

        osc1.connect(gain1);
        osc2.connect(gain2);
        gain1.connect(masterGain);
        gain2.connect(masterGain);

        osc1.start(start);
        osc2.start(start);
        osc1.stop(end + 0.01);
        osc2.stop(end + 0.01);
      }
    } catch {
      // ignore audio errors
    }
  };

  useEffect(() => {
    return () => {
      stopActiveBeep();
      audioCtxRef.current?.close().catch(() => {});
      audioCtxRef.current = null;
      audioUnlockedRef.current = false;
    };
  }, []);

  // Step Timers using wall-clock endsAt timestamps (accurate even when backgrounded)
  const [timers, setTimers] = useState<Record<string, TimerState>>(() => {
    const init: Record<string, TimerState> = {};
    for (const s of [...data.steps, ...(data.cookbook_steps ?? [])]) {
      if (s.timer_minutes && s.timer_minutes > 0) {
        init[s.id] = {
          remainingSec: s.timer_minutes * 60,
          endsAt: null,
          finished: false,
          ringing: false,
        };
      }
    }
    return init;
  });

  useEffect(() => {
    setLocalPrepTasks(data.prep_tasks);
    setLocalSteps(data.steps);
    setLocalCookbookSteps(data.cookbook_steps ?? []);
    setPrepUnsaved(false);
  }, [data.prep_tasks, data.steps, data.cookbook_steps]);

  useEffect(() => {
    setTimers((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const s of [...localSteps, ...localCookbookSteps]) {
        if (s.timer_minutes && s.timer_minutes > 0 && !next[s.id]) {
          next[s.id] = {
            remainingSec: s.timer_minutes * 60,
            endsAt: null,
            finished: false,
            ringing: false,
          };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [localSteps, localCookbookSteps]);

  const hasRunningTimer = Object.values(timers).some((t) => t.endsAt !== null);
  const runningTimerCount = Object.values(timers).filter((t) => t.endsAt !== null).length;
  const finishedTimerCount = Object.values(timers).filter((t) => t.finished).length;
  const ringingStepIds = Object.entries(timers)
    .filter(([, t]) => t.ringing)
    .map(([k]) => k)
    .sort();
  const ringingTimerCount = ringingStepIds.length;
  const ringingKey = ringingStepIds.join(',');

  const hasRunningTimerRef = useRef(false);
  hasRunningTimerRef.current = hasRunningTimer;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const requestClose = () => {
    if (
      hasRunningTimerRef.current &&
      !window.confirm('You have an active cooking timer running. Exit Cook Mode?')
    ) {
      return;
    }
    onCloseRef.current();
  };

  const handleDraftFromCookChat = (instruction?: string) => {
    if (!chat?.onDraftFromChat) return;
    if (hasRunningTimerRef.current && prepUnsaved) {
      if (
        !window.confirm(
          'You have an active cooking timer and unsaved prep changes. Leave Cook Mode to open the Update screen?'
        )
      ) {
        return;
      }
    } else if (hasRunningTimerRef.current) {
      if (
        !window.confirm(
          'You have an active cooking timer running. Leave Cook Mode to open the Update screen?'
        )
      ) {
        return;
      }
    } else if (prepUnsaved) {
      if (
        !window.confirm(
          'You have unsaved prep changes in Cook Mode. Leave Cook Mode to open the Update screen?'
        )
      ) {
        return;
      }
    }
    chat.onDraftFromChat(instruction);
  };

  const handleBack = () => {
    if (miseEnPlaceEnabled && stage === 'cook') {
      onStageChange('prep');
    } else {
      requestClose();
    }
  };

  // Body scroll lock, focus management & Escape key to exit modal
  useEffect(() => {
    const prevFocused = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (e.repeat) return;
        if (showChatDrawerRef.current) {
          setShowChatDrawer(false);
          return;
        }
        if (
          hasRunningTimerRef.current &&
          !window.confirm('You have an active cooking timer running. Exit Cook Mode?')
        ) {
          return;
        }
        onCloseRef.current();
        return;
      }

      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (!dialogRef.current.contains(document.activeElement)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
          return;
        }
        if (e.shiftKey) {
          if (document.activeElement === first || document.activeElement === dialogRef.current) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
      prevFocused?.focus?.();
    };
  }, []);

  // Reset scroll position and keep focus trapped inside dialog when switching stages
  useEffect(() => {
    if (mainRef.current) {
      mainRef.current.scrollTop = 0;
    }
    if (dialogRef.current && !dialogRef.current.contains(document.activeElement)) {
      dialogRef.current.focus();
    }
  }, [stage]);

  // Manage focus when opening/closing the Chef Chat drawer
  useEffect(() => {
    const wasOpen = prevShowChatDrawerRef.current;
    prevShowChatDrawerRef.current = showChatDrawer;
    if (!wasOpen && showChatDrawer) {
      chatDrawerRef.current?.focus();
    } else if (wasOpen && !showChatDrawer) {
      if (!dialogRef.current?.contains(document.activeElement)) {
        chatToggleBtnRef.current?.focus();
      }
    }
  }, [showChatDrawer]);

  // Acquire & re-acquire Screen Wake Lock safely (effect-scoped in-flight guard for StrictMode)
  useEffect(() => {
    let active = true;
    let lockInFlight = false;
    const onRelease = () => {
      if (active) setWakeLockActive(false);
    };

    const requestLock = async () => {
      if (lockInFlight) return;
      const nav = navigator as unknown as {
        wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
      };
      if (!nav.wakeLock || document.visibilityState !== 'visible') return;

      lockInFlight = true;
      try {
        const lock = await nav.wakeLock.request('screen');
        if (!active) {
          await lock.release().catch(() => {});
          return;
        }
        const previous = wakeLockRef.current;
        if (previous && previous !== lock) {
          previous.removeEventListener('release', onRelease);
          previous.release().catch(() => {});
        }
        lock.addEventListener('release', onRelease);
        wakeLockRef.current = lock;
        setWakeLockActive(true);
      } catch {
        if (active) setWakeLockActive(false);
      } finally {
        lockInFlight = false;
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        requestLock();
      }
    };

    requestLock();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
      const lock = wakeLockRef.current;
      if (lock) {
        lock.removeEventListener('release', onRelease);
        lock.release().catch(() => {});
        wakeLockRef.current = null;
      }
    };
  }, []);

  // Stable interval only while at least one timer is actively running
  useEffect(() => {
    if (!hasRunningTimer) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      setTimers((prev) => {
        let changed = false;
        const next: Record<string, TimerState> = {};
        for (const [k, t] of Object.entries(prev)) {
          if (t.endsAt === null) {
            next[k] = t;
            continue;
          }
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

  // Play repeating kitchen-timer beep while any timer is ringing (auto-silences after ~65s)
  const prevRingingCountRef = useRef(0);
  useEffect(() => {
    const prevCount = prevRingingCountRef.current;
    prevRingingCountRef.current = ringingTimerCount;
    if (!ringingKey) {
      stopActiveBeep();
      return;
    }
    let cycles = 0;
    if (ringingTimerCount > prevCount) {
      cycles = 1;
      playTimerBeepPattern();
    }
    const id = window.setInterval(() => {
      cycles += 1;
      if (cycles > 30) {
        window.clearInterval(id);
        stopActiveBeep();
        setTimers((prev) => {
          let changed = false;
          const next: Record<string, TimerState> = {};
          for (const [k, t] of Object.entries(prev)) {
            if (t.ringing) {
              changed = true;
              next[k] = { ...t, ringing: false };
            } else {
              next[k] = t;
            }
          }
          return changed ? next : prev;
        });
        return;
      }
      playTimerBeepPattern();
    }, 2200);
    return () => window.clearInterval(id);
  }, [ringingKey, ringingTimerCount]);

  const effectivePrepTasks: (PrepTaskItem & { derived: boolean })[] = useMemo(() => {
    if (localPrepTasks.length > 0) {
      return localPrepTasks.map((p) => ({
        ...p,
        bowl: p.bowl ?? '',
        bowl_color: p.bowl_color ?? '',
        derived: false,
      }));
    }
    return data.ingredients
      .filter((ing) => ing.notes.trim().length > 0)
      .map((ing) => {
        const qty = [ing.amount, ing.unit].filter(Boolean).join(' ');
        return {
          id: `derived-${ing.id}`,
          text: `${ing.notes.charAt(0).toUpperCase() + ing.notes.slice(1)}: ${qty ? `${qty} ` : ''}${ing.item}`,
          ingredient_ids: [ing.id],
          bowl: '',
          bowl_color: '' as const,
          derived: true,
        };
      });
  }, [localPrepTasks, data.ingredients]);

  const {
    hasBowls,
    groups: prepBowlGroups,
    ingredientBowls,
    bowlByLetter,
  } = useMemo(() => groupPrepTasksByBowl(effectivePrepTasks), [effectivePrepTasks]);

  const prepAsYouGoPlan = useMemo(
    () => buildPrepAsYouGoPlan(effectivePrepTasks, localSteps),
    [effectivePrepTasks, localSteps]
  );
  const doneUpfrontCount = prepAsYouGoPlan.upfrontTasks.filter((t) => checkedPrep[t.id]).length;

  const toggleBowlTasks = (taskIds: string[], checked: boolean) => {
    setCheckedPrep((prev) => {
      const next = { ...prev };
      for (const tid of taskIds) {
        next[tid] = checked;
      }
      return next;
    });
  };

  const groupedIngredients = useMemo(() => {
    const map = new Map<string, IngredientItem[]>();
    for (const ing of data.ingredients) {
      const grp = ing.group.trim() || 'Ingredients';
      const arr = map.get(grp) ?? [];
      arr.push(ing);
      map.set(grp, arr);
    }
    return Array.from(map.entries());
  }, [data.ingredients]);

  const totalPrepChecklist = effectivePrepTasks.length + data.ingredients.length;
  const donePrepChecklist =
    effectivePrepTasks.filter((p) => checkedPrep[p.id]).length +
    data.ingredients.filter((i) => checkedIngredients[i.id]).length;
  const prepPercent =
    totalPrepChecklist > 0 ? Math.round((donePrepChecklist / totalPrepChecklist) * 100) : 100;

  const useCookbookProse = !miseEnPlaceEnabled && localCookbookSteps.length > 0;
  const activeSteps = useCookbookProse ? localCookbookSteps : localSteps;
  const doneStepsCount = activeSteps.filter((s) => checkedSteps[s.id]).length;

  const dismissRingingTimer = (stepId: string) => {
    stopActiveBeep();
    setTimers((prev) => {
      const cur = prev[stepId];
      if (!cur || !cur.ringing) return prev;
      return { ...prev, [stepId]: { ...cur, ringing: false } };
    });
  };

  const dismissAllRinging = () => {
    stopActiveBeep();
    setTimers((prev) => {
      let changed = false;
      const next: Record<string, TimerState> = {};
      for (const [k, t] of Object.entries(prev)) {
        if (t.ringing) {
          changed = true;
          next[k] = { ...t, ringing: false };
        } else {
          next[k] = t;
        }
      }
      return changed ? next : prev;
    });
  };

  const toggleTimer = (stepId: string, defaultMinutes: number) => {
    ensureAudioUnlocked();
    setTimers((prev) => {
      const cur = prev[stepId];
      if (!cur) return prev;
      if (cur.endsAt !== null) {
        // Pause
        const remaining = Math.max(0, Math.ceil((cur.endsAt - Date.now()) / 1000));
        return {
          ...prev,
          [stepId]: { remainingSec: remaining, endsAt: null, finished: false, ringing: false },
        };
      }
      // Start (or restart from full duration if previously finished)
      const startSec = cur.remainingSec > 0 ? cur.remainingSec : defaultMinutes * 60;
      return {
        ...prev,
        [stepId]: {
          remainingSec: startSec,
          endsAt: Date.now() + startSec * 1000,
          finished: false,
          ringing: false,
        },
      };
    });
  };

  const resetTimer = (stepId: string, minutes: number) => {
    setTimers((prev) => ({
      ...prev,
      [stepId]: { remainingSec: minutes * 60, endsAt: null, finished: false, ringing: false },
    }));
  };

  const handleGeneratePrep = async () => {
    if (!onGenerateMiseEnPlace) return;
    setPrepError(null);
    try {
      const generated = await onGenerateMiseEnPlace();
      if (generated === null) return;
      if (
        generated.prep_tasks.length > 0 ||
        (generated.cookbook_steps && generated.cookbook_steps.length > 0)
      ) {
        if (generated.prep_tasks.length > 0) {
          setLocalPrepTasks(generated.prep_tasks);
        }
        setLocalSteps(generated.steps && generated.steps.length > 0 ? generated.steps : data.steps);
        if (generated.cookbook_steps && generated.cookbook_steps.length > 0) {
          setLocalCookbookSteps(generated.cookbook_steps);
        }
        setPrepUnsaved(true);
      } else {
        setPrepError('AI did not return any prep tasks for this recipe.');
      }
    } catch (err) {
      setPrepError(err instanceof Error ? err.message : 'Failed to generate preparation tasks.');
    }
  };

  const handleSavePrep = async () => {
    if (!onSaveMiseEnPlace || (localPrepTasks.length === 0 && localCookbookSteps.length === 0)) return;
    setSavingPrep(true);
    setPrepError(null);
    try {
      await onSaveMiseEnPlace({
        prep_tasks: localPrepTasks,
        steps: localSteps !== data.steps ? localSteps : null,
        cookbook_steps:
          localCookbookSteps.length > 0 && localCookbookSteps !== data.cookbook_steps
            ? localCookbookSteps
            : null,
      });
      setPrepUnsaved(false);
    } catch (err) {
      setPrepError(err instanceof Error ? err.message : 'Failed to save prep tasks to recipe.');
    } finally {
      setSavingPrep(false);
    }
  };

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`Prepare and Cook mode for ${recipeTitle}`}
      className="fixed inset-0 z-50 m-0 flex flex-col bg-[#FAF7F2] outline-none"
    >
      {/* Live region for screen-reader timer completion */}
      <div className="sr-only" role="status" aria-live="polite">
        {finishedTimerCount > 0
          ? `${finishedTimerCount} cooking timer${finishedTimerCount === 1 ? '' : 's'} finished.`
          : ''}
      </div>

      {/* Top Bar */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5DDD2] bg-white px-4 py-2.5 sm:px-6">
        <div className="flex min-w-0 max-w-[200px] items-center gap-2.5 sm:max-w-xs lg:max-w-sm">
          <button
            type="button"
            onClick={handleBack}
            aria-label={
              miseEnPlaceEnabled && stage === 'cook' ? 'Back to Prepare' : 'Back to recipe'
            }
            title={
              miseEnPlaceEnabled && stage === 'cook' ? 'Back to Prepare' : 'Back to recipe'
            }
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#E5DDD2] bg-white text-[#1F1B18] transition hover:bg-[#F2ECE3]"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <h2 className="truncate font-display text-lg font-semibold leading-tight text-[#1F1B18]">
              {recipeTitle}
            </h2>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#6B6056]">
              <span className="font-mono">v{versionNumber}</span>
              {wakeLockActive && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-800">
                  <Sun className="h-3 w-3" /> Screen awake
                </span>
              )}
              {ringingTimerCount > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    dismissAllRinging();
                    onStageChange('cook');
                  }}
                  className="inline-flex animate-pulse items-center gap-1 rounded-full border border-emerald-400 bg-emerald-600 px-2.5 py-0.5 font-mono font-semibold text-white shadow-xs hover:bg-emerald-700"
                >
                  <BellOff className="h-3 w-3" />
                  Silence ({ringingTimerCount} done!)
                </button>
              ) : (
                (runningTimerCount > 0 || finishedTimerCount > 0) && (
                  <button
                    type="button"
                    onClick={() => onStageChange('cook')}
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono ${
                      finishedTimerCount > 0
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                        : 'border-[#C8553D]/30 bg-[#FDF1EE] text-[#C8553D]'
                    }`}
                  >
                    <Clock className="h-3 w-3" />
                    {finishedTimerCount > 0
                      ? `${finishedTimerCount} timer done!`
                      : `${runningTimerCount} running`}
                  </button>
                )
              )}
            </div>
          </div>
        </div>

        {/* Center Stage Switcher */}
        {miseEnPlaceEnabled ? (
          <div className="flex rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] p-1">
            <button
              type="button"
              aria-pressed={stage === 'prep'}
              onClick={() => onStageChange('prep')}
              className={`flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-semibold transition ${
                stage === 'prep'
                  ? 'bg-[#3D6B56] text-white shadow-sm'
                  : 'text-[#6B6056] hover:text-[#1F1B18]'
              }`}
            >
              <ListChecks className="h-4 w-4" />
              1. Prepare
              <span className="ml-1 rounded-full bg-black/15 px-1.5 py-0.5 font-mono text-[11px]">
                {donePrepChecklist}/{totalPrepChecklist}
              </span>
            </button>
            <button
              type="button"
              aria-pressed={stage === 'cook'}
              onClick={() => onStageChange('cook')}
              className={`flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-semibold transition ${
                stage === 'cook'
                  ? 'bg-[#C8553D] text-white shadow-sm'
                  : 'text-[#6B6056] hover:text-[#1F1B18]'
              }`}
            >
              <Flame className="h-4 w-4" />
              2. Cook
              <span className="ml-1 rounded-full bg-black/15 px-1.5 py-0.5 font-mono text-[11px]">
                {doneStepsCount}/{localSteps.length}
              </span>
            </button>
          </div>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-xl border border-[#C8553D]/30 bg-[#FDF1EE] px-3 py-1.5 text-xs font-semibold text-[#C8553D]">
            <Flame className="h-3.5 w-3.5" />
            {useCookbookProse ? 'Cookbook Mode' : 'Prep as You Go'}
            <span className="rounded-full bg-[#C8553D]/15 px-1.5 py-0.5 font-mono text-[11px]">
              {doneStepsCount}/{activeSteps.length}
            </span>
          </span>
        )}

        {/* Right Controls: Chef Chat + Mise en Place Toggle + Exit */}
        <div className="flex items-center gap-2">
          {chat && (
            <button
              ref={chatToggleBtnRef}
              type="button"
              aria-expanded={showChatDrawer}
              aria-label={showChatDrawer ? 'Close Chef Chat' : 'Open Chef Chat'}
              onClick={() => setShowChatDrawer((v) => !v)}
              className={`inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition ${
                showChatDrawer
                  ? 'border-[#C8553D] bg-[#FDF1EE] text-[#C8553D]'
                  : 'border-[#E5DDD2] bg-white text-[#1F1B18] hover:bg-[#F2ECE3]'
              }`}
            >
              <Bot className={`h-4 w-4 ${chat.isStreaming ? 'animate-pulse text-[#C8553D]' : ''}`} />
              <span className="hidden sm:inline">Chef Chat</span>
              {chat.messages.length > 0 && (
                <span className="rounded-full bg-[#F2ECE3] px-1.5 py-0.5 font-mono text-[10px] text-[#1F1B18]">
                  {chat.messages.length}
                </span>
              )}
            </button>
          )}

          <button
            type="button"
            role="switch"
            aria-label="Mise en Place mode"
            aria-checked={miseEnPlaceEnabled}
            onClick={() => onToggleMiseEnPlace(!miseEnPlaceEnabled)}
            title={
              miseEnPlaceEnabled
                ? 'Switch to Cookbook Mode (flowing cookbook-style steps without prep bowls)'
                : 'Switch back to Mise en Place mode (prep everything in bowls before cooking)'
            }
            className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
              miseEnPlaceEnabled
                ? 'border-[#3D6B56]/30 bg-[#EFF5F2] text-[#2E5443] hover:bg-[#E1EDE7]'
                : 'border-[#E5DDD2] bg-[#FAF7F2] text-[#6B6056] hover:bg-[#F2ECE3] hover:text-[#1F1B18]'
            }`}
          >
            <span className="whitespace-nowrap">Mise en Place</span>
            <span
              aria-hidden="true"
              className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition ${
                miseEnPlaceEnabled ? 'bg-[#3D6B56]' : 'bg-[#C8BEB0]'
              }`}
            >
              <span
                className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-2xs transition ${
                  miseEnPlaceEnabled ? 'translate-x-3.5' : 'translate-x-0.5'
                }`}
              />
            </span>
          </button>

          <button
            type="button"
            onClick={requestClose}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#E5DDD2] bg-white px-3 text-sm font-medium text-[#1F1B18] transition hover:bg-[#F2ECE3]"
            aria-label="Exit cook mode"
          >
            <X className="h-4 w-4" />
            <span className="hidden sm:inline">Exit</span>
          </button>
        </div>
      </header>

      {/* Main Content + Optional Slide-Over Chef Chat Drawer */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <main
          ref={mainRef}
          inert={Boolean(chat && showChatDrawer)}
          className="flex-1 overflow-y-auto px-4 py-6 sm:px-8"
        >
        {miseEnPlaceEnabled && stage === 'prep' ? (
          <div className="mx-auto max-w-4xl space-y-6">
            {/* Progress Banner */}
            <div className="rounded-2xl border border-[#3D6B56]/25 bg-[#EFF5F2] p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-display text-xl font-semibold text-[#1F1B18]">
                    Prepare First
                  </h3>
                  <p className="text-sm text-[#2E5443]">
                    Measure ingredients and finish chopping before turning on the heat.
                  </p>
                </div>
                <div className="text-right font-mono text-sm font-semibold text-[#2E5443]">
                  {prepPercent}% ready
                </div>
              </div>
              <div
                role="progressbar"
                aria-label="Preparation readiness"
                aria-valuenow={prepPercent}
                aria-valuemin={0}
                aria-valuemax={100}
                className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-white/80"
              >
                <div
                  className="h-full rounded-full bg-[#3D6B56] transition-all duration-300"
                  style={{ width: `${prepPercent}%` }}
                />
              </div>
            </div>

            {prepError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
                {prepError}
              </div>
            )}

            <div className="grid gap-6 lg:grid-cols-2">
              {/* Prep Tasks Column */}
              <section className="space-y-3 rounded-2xl border border-[#E5DDD2] bg-white p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="font-display text-lg font-semibold text-[#1F1B18]">Prep Tasks</h4>
                  <div className="flex items-center gap-1.5">
                    {prepUnsaved && onSaveMiseEnPlace && (
                      <button
                        type="button"
                        onClick={handleSavePrep}
                        disabled={savingPrep}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#3D6B56] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#2E5443] disabled:opacity-50"
                      >
                        <Save className="h-3.5 w-3.5" />
                        {savingPrep ? 'Saving...' : 'Save to recipe'}
                      </button>
                    )}
                    {onGenerateMiseEnPlace && localPrepTasks.length === 0 && (
                      <button
                        type="button"
                        onClick={handleGeneratePrep}
                        disabled={generatingPrep}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#3D6B56]/30 bg-[#EFF5F2] px-2.5 py-1.5 text-xs font-semibold text-[#2E5443] hover:bg-[#E1EDE7] disabled:opacity-50"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        {generatingPrep ? 'Organizing prep...' : 'Generate with AI'}
                      </button>
                    )}
                  </div>
                </div>

                {effectivePrepTasks.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-[#E5DDD2] p-4 text-sm text-[#6B6056]">
                    No separate prep tasks listed. Check off your ingredients on the right, or click{' '}
                    <strong>Generate with AI</strong> to build a color-coded prep bowl checklist.
                  </p>
                ) : hasBowls ? (
                  <div className="space-y-3">
                    {prepBowlGroups.map((grp) => {
                      const doneInBowl = grp.tasks.filter((t) => checkedPrep[t.id]).length;
                      const allDone = doneInBowl === grp.tasks.length && grp.tasks.length > 0;
                      return (
                        <div
                          key={grp.key}
                          className={`overflow-hidden rounded-xl border bg-white ${grp.theme.cardBorder}`}
                        >
                          <div
                            className={`flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 ${grp.theme.headerBg}`}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              {grp.bowlLetter != null ? (
                                <span
                                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-bold text-white ${grp.theme.checkFill}`}
                                >
                                  {grp.bowlLetter}
                                </span>
                              ) : (
                                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${grp.theme.dot}`} />
                              )}
                              <h5 className={`truncate text-sm font-semibold ${grp.theme.headerText}`}>
                                {grp.name}
                              </h5>
                              <span
                                className={`rounded-full bg-white/75 px-2 py-0.5 font-mono text-[11px] font-semibold ${grp.theme.headerText}`}
                              >
                                {doneInBowl}/{grp.tasks.length}
                              </span>
                            </div>
                            <button
                              type="button"
                              aria-pressed={allDone}
                              aria-label={
                                allDone
                                  ? `Uncheck all tasks in ${grp.name}`
                                  : `Check all tasks in ${grp.name}`
                              }
                              onClick={() =>
                                toggleBowlTasks(
                                  grp.tasks.map((t) => t.id),
                                  !allDone
                                )
                              }
                              className={`rounded-md bg-white/80 px-2 py-0.5 text-[11px] font-semibold transition hover:bg-white ${grp.theme.headerText}`}
                            >
                              {allDone ? 'Uncheck bowl' : 'Check bowl'}
                            </button>
                          </div>
                          <ul className="divide-y divide-[#F2ECE3]">
                            {grp.tasks.map((task) => {
                              const done = !!checkedPrep[task.id];
                              return (
                                <li key={task.id}>
                                  <button
                                    type="button"
                                    aria-pressed={done}
                                    onClick={() =>
                                      setCheckedPrep((prev) => ({
                                        ...prev,
                                        [task.id]: !prev[task.id],
                                      }))
                                    }
                                    className={`flex w-full items-start gap-3 px-3.5 py-3 text-left transition ${
                                      done
                                        ? 'bg-[#FAF7F2]/70 text-[#6B6056]'
                                        : 'bg-white text-[#1F1B18] hover:bg-[#FAF7F2]/50'
                                    }`}
                                  >
                                    <span
                                      className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                                        done
                                          ? `${grp.theme.checkFill} text-white`
                                          : `${grp.theme.checkBorder} bg-white`
                                      }`}
                                    >
                                      {done && <Check className="h-3.5 w-3.5" />}
                                    </span>
                                    <span
                                      className={`text-base leading-snug ${done ? 'line-through' : ''}`}
                                    >
                                      {task.text}
                                    </span>
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <ul className="space-y-2">
                    {effectivePrepTasks.map((task) => {
                      const done = !!checkedPrep[task.id];
                      return (
                        <li key={task.id}>
                          <button
                            type="button"
                            aria-pressed={done}
                            onClick={() =>
                              setCheckedPrep((prev) => ({ ...prev, [task.id]: !prev[task.id] }))
                            }
                            className={`flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition ${
                              done
                                ? 'border-[#3D6B56]/30 bg-[#EFF5F2]/70 text-[#6B6056]'
                                : 'border-[#E5DDD2] bg-white text-[#1F1B18] hover:border-[#3D6B56]/50'
                            }`}
                          >
                            <span
                              className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                                done
                                  ? 'border-[#3D6B56] bg-[#3D6B56] text-white'
                                  : 'border-[#C8BEB0] bg-white'
                              }`}
                            >
                              {done && <Check className="h-3.5 w-3.5" />}
                            </span>
                            <span className={`text-base leading-snug ${done ? 'line-through' : ''}`}>
                              {task.text}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              {/* Gather Ingredients Column */}
              <section className="space-y-4 rounded-2xl border border-[#E5DDD2] bg-white p-5">
                <h4 className="font-display text-lg font-semibold text-[#1F1B18]">
                  Gather &amp; Measure Ingredients
                </h4>
                {groupedIngredients.map(([group, items]) => (
                  <div key={group} className="space-y-2">
                    {groupedIngredients.length > 1 && (
                      <h5 className="text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
                        {group}
                      </h5>
                    )}
                    <ul className="space-y-1.5">
                      {items.map((ing) => {
                        const done = !!checkedIngredients[ing.id];
                        const qty = [ing.amount, ing.unit].filter(Boolean).join(' ');
                        const bowls = ingredientBowls.get(ing.id) ?? [];
                        return (
                          <li key={ing.id}>
                            <button
                              type="button"
                              aria-pressed={done}
                              onClick={() =>
                                setCheckedIngredients((prev) => ({
                                  ...prev,
                                  [ing.id]: !prev[ing.id],
                                }))
                              }
                              className={`flex w-full items-start gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
                                done
                                  ? 'border-[#3D6B56]/30 bg-[#EFF5F2]/60 text-[#6B6056]'
                                  : 'border-[#E5DDD2] bg-[#FAF7F2]/50 text-[#1F1B18] hover:border-[#3D6B56]/50'
                              }`}
                            >
                              <span
                                className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                                  done
                                    ? 'border-[#3D6B56] bg-[#3D6B56] text-white'
                                    : 'border-[#C8BEB0] bg-white'
                                }`}
                              >
                                {done && <Check className="h-3.5 w-3.5" />}
                              </span>
                              <span className="min-w-0 flex-1 space-y-1">
                                <span className={`block text-base ${done ? 'line-through' : ''}`}>
                                  {qty && <strong className="font-semibold">{qty} </strong>}
                                  {ing.item}
                                  {ing.notes && (
                                    <span className="text-sm text-[#6B6056]"> — {ing.notes}</span>
                                  )}
                                </span>
                                {bowls.length > 0 && (
                                  <span className="flex flex-wrap gap-1">
                                    {bowls.map((b) => (
                                      <span
                                        key={b.key}
                                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${b.theme.pill}`}
                                      >
                                        <span className={`h-1.5 w-1.5 rounded-full ${b.theme.dot}`} />
                                        {b.bowlLetter != null ? `${b.bowlLetter} · ${b.name}` : b.name}
                                      </span>
                                    ))}
                                  </span>
                                )}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </section>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => onStageChange('cook')}
                className="inline-flex items-center gap-2 rounded-2xl bg-[#C8553D] px-6 py-3.5 text-base font-semibold text-white shadow-md hover:bg-[#A9422D]"
              >
                {prepPercent === 100 ? 'All Prepped — Start Cooking' : 'Start Cooking Steps'}
                <ArrowRight className="h-5 w-5" />
              </button>
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-2xl font-semibold text-[#1F1B18]">Cooking Steps</h3>
              <button
                type="button"
                aria-expanded={showIngredientsDrawer}
                onClick={() => setShowIngredientsDrawer((v) => !v)}
                className="rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2 text-sm font-medium text-[#1F1B18] hover:bg-[#F2ECE3]"
              >
                {showIngredientsDrawer ? 'Hide Ingredients' : 'Quick Peek Ingredients'}
              </button>
            </div>

            {showIngredientsDrawer && (
              <div className="rounded-2xl border border-[#E5DDD2] bg-white p-4 shadow-sm">
                <ul className="grid gap-1.5 text-sm sm:grid-cols-2">
                  {data.ingredients.map((ing) => {
                    const qty = [ing.amount, ing.unit].filter(Boolean).join(' ');
                    const bowls = ingredientBowls.get(ing.id) ?? [];
                    return (
                      <li key={ing.id} className="flex flex-wrap items-center gap-1.5 text-[#1F1B18]">
                        <span>
                          <span className="font-semibold">{qty}</span> {ing.item}
                          {ing.notes ? <span className="text-[#6B6056]"> ({ing.notes})</span> : null}
                        </span>
                        {miseEnPlaceEnabled &&
                          bowls.map((b) => (
                            <span
                              key={b.key}
                              className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${b.theme.pill}`}
                            >
                              <span className={`h-1.5 w-1.5 rounded-full ${b.theme.dot}`} />
                              {b.bowlLetter != null ? `${b.bowlLetter} · ${b.name}` : b.name}
                            </span>
                          ))}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {prepError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
                {prepError}
              </div>
            )}

            {useCookbookProse && prepUnsaved && onSaveMiseEnPlace && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#3D6B56]/30 bg-[#EFF5F2] px-4 py-2.5 text-xs text-[#2E5443]">
                <span>Generated verified Cookbook prose and Prep Bowls.</span>
                <button
                  type="button"
                  onClick={handleSavePrep}
                  disabled={savingPrep}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#3D6B56] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#2E5443] disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingPrep ? 'Saving...' : 'Save to recipe'}
                </button>
              </div>
            )}

            {useCookbookProse && data.mode_sync_stale === 'cookbook' && !prepUnsaved && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
                This recipe was edited in Prepare mode — exit Cook Mode and click{' '}
                <strong>Sync with AI</strong> on the recipe page to refresh Cookbook steps.
              </div>
            )}

            {!miseEnPlaceEnabled &&
              !useCookbookProse &&
              (effectivePrepTasks.length > 0 || onGenerateMiseEnPlace) && (
              <section className="space-y-3 rounded-2xl border border-[#3D6B56]/30 bg-[#EFF5F2]/70 p-4 shadow-2xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <ListChecks className="h-4 w-4 text-[#3D6B56]" />
                    <h4 className="font-display text-base font-semibold text-[#1F1B18]">
                      Before You Start
                    </h4>
                    <span className="rounded-full bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-[#2E5443]">
                      {doneUpfrontCount}/{prepAsYouGoPlan.upfrontTasks.length}
                    </span>
                    {prepAsYouGoPlan.upfrontMinutes > 0 && (
                      <span className="rounded-full bg-white/80 px-2 py-0.5 font-mono text-[11px] text-[#2E5443]">
                        ~{formatPrepMinutes(prepAsYouGoPlan.upfrontMinutes)} upfront
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {prepUnsaved && onSaveMiseEnPlace && (
                      <button
                        type="button"
                        onClick={handleSavePrep}
                        disabled={savingPrep}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#3D6B56] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#2E5443] disabled:opacity-50"
                      >
                        <Save className="h-3.5 w-3.5" />
                        {savingPrep ? 'Saving...' : 'Save to recipe'}
                      </button>
                    )}
                    {onGenerateMiseEnPlace && !prepAsYouGoPlan.hasSchedule && (
                      <button
                        type="button"
                        onClick={handleGeneratePrep}
                        disabled={generatingPrep}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#3D6B56]/30 bg-white px-2.5 py-1 text-xs font-semibold text-[#2E5443] hover:bg-[#E1EDE7] disabled:opacity-50"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        {generatingPrep ? 'Planning...' : 'Plan Prep-as-You-Go with AI'}
                      </button>
                    )}
                    {prepAsYouGoPlan.upfrontTasks.length > 0 && (
                      <button
                        type="button"
                        aria-expanded={!upfrontCollapsed}
                        onClick={() => setUpfrontCollapsed((v) => !v)}
                        className="rounded-lg px-2 py-1 text-xs font-medium text-[#2E5443] hover:bg-white/70"
                      >
                        {upfrontCollapsed ? 'Show' : 'Hide'}
                      </button>
                    )}
                  </div>
                </div>

                {prepAsYouGoPlan.hasSchedule &&
                  !prepAsYouGoPlan.hasPassiveGaps &&
                  prepAsYouGoPlan.upfrontTasks.length > 0 && (
                    <p className="text-xs text-[#2E5443]">
                      Fast active cook — no safe idle timer gaps, so all prep stays upfront.
                    </p>
                  )}

                {!prepAsYouGoPlan.hasSchedule &&
                  effectivePrepTasks.length > 0 &&
                  prepAsYouGoPlan.hasPassiveGaps &&
                  onGenerateMiseEnPlace && (
                    <p className="text-xs text-[#2E5443]">
                      Click <strong>Plan Prep-as-You-Go with AI</strong> to move lighter prep into
                      safe simmering or roasting gaps automatically.
                    </p>
                  )}

                {!upfrontCollapsed &&
                  (prepAsYouGoPlan.upfrontTasks.length === 0 ? (
                    <p className="text-xs text-[#2E5443]">
                      {prepAsYouGoPlan.duringStepTasks.size > 0
                        ? 'No heavy upfront prep needed — your prep is tucked safely into cooking gaps below.'
                        : 'No prep tasks listed. Check Quick Peek Ingredients or plan with AI.'}
                    </p>
                  ) : (
                    <ul className="space-y-1.5">
                      {prepAsYouGoPlan.upfrontTasks.map((task) => {
                        const done = !!checkedPrep[task.id];
                        const bowlBadge = prepAsYouGoPlan.bowlBadgeByTaskId.get(task.id);
                        const isAdvance = isAdvancePrepTask(task);
                        const formattedDuration = formatPrepMinutes(task.estimated_minutes);
                        return (
                          <li key={task.id}>
                            <button
                              type="button"
                              aria-pressed={done}
                              onClick={() =>
                                setCheckedPrep((prev) => ({
                                  ...prev,
                                  [task.id]: !prev[task.id],
                                }))
                              }
                              className={`flex w-full items-start gap-2.5 rounded-xl border px-3 py-2 text-left text-sm transition ${
                                done
                                  ? 'border-[#3D6B56]/25 bg-white/60 text-[#6B6056]'
                                  : 'border-white bg-white text-[#1F1B18] hover:border-[#3D6B56]/40'
                              }`}
                            >
                              <span
                                className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                  done
                                    ? 'border-[#3D6B56] bg-[#3D6B56] text-white'
                                    : 'border-[#C8BEB0] bg-white'
                                }`}
                              >
                                {done && <Check className="h-3 w-3" />}
                              </span>
                              <span className="min-w-0 flex-1 space-y-1">
                                <span className={`block leading-snug ${done ? 'line-through' : ''}`}>
                                  {task.text}
                                </span>
                                {(bowlBadge || isAdvance || formattedDuration) && (
                                  <span className="flex flex-wrap items-center gap-1.5">
                                    {bowlBadge && (
                                      <span
                                        className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${bowlBadge.theme.pill}`}
                                      >
                                        <span
                                          className={`h-1.5 w-1.5 rounded-full ${bowlBadge.theme.dot}`}
                                        />
                                        {bowlBadge.name}
                                      </span>
                                    )}
                                    {isAdvance && (
                                      <span className="rounded-full border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                                        Ahead
                                      </span>
                                    )}
                                    {formattedDuration && (
                                      <span className="rounded-full bg-[#F2ECE3] px-1.5 py-0.5 font-mono text-[10px] text-[#6B6056]">
                                        ~{formattedDuration}
                                      </span>
                                    )}
                                  </span>
                                )}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ))}
              </section>
            )}

            <ol className="space-y-4">
              {activeSteps.map((step, idx) => {
                const done = !!checkedSteps[step.id];
                const timer = timers[step.id];
                const isRunning = timer?.endsAt !== null && timer?.endsAt !== undefined;
                const inlinePrep =
                  !miseEnPlaceEnabled && !useCookbookProse
                    ? prepAsYouGoPlan.duringStepTasks.get(step.id)
                    : undefined;
                const doneInlinePrep = inlinePrep
                  ? inlinePrep.tasks.filter((t) => checkedPrep[t.id]).length
                  : 0;
                return (
                  <li
                    key={step.id}
                    className={`rounded-2xl border p-5 transition ${
                      done
                        ? 'border-[#3D6B56]/30 bg-[#EFF5F2]/50 opacity-70'
                        : 'border-[#E5DDD2] bg-white shadow-sm'
                    }`}
                  >
                    <div className="flex items-start gap-4">
                      <button
                        type="button"
                        aria-pressed={done}
                        aria-label={`Mark step ${idx + 1} ${done ? 'not done' : 'done'}`}
                        onClick={() =>
                          setCheckedSteps((prev) => ({ ...prev, [step.id]: !prev[step.id] }))
                        }
                        className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 font-mono text-sm font-bold transition ${
                          done
                            ? 'border-[#3D6B56] bg-[#3D6B56] text-white'
                            : 'border-[#C8553D] text-[#C8553D] hover:bg-[#FDF1EE]'
                        }`}
                      >
                        {done ? <Check className="h-4 w-4" /> : idx + 1}
                      </button>

                      <div className="flex-1 space-y-3">
                        <p
                          onClick={() =>
                            setCheckedSteps((prev) => ({ ...prev, [step.id]: !prev[step.id] }))
                          }
                          className={`cursor-pointer text-lg leading-relaxed ${
                            done ? 'text-[#6B6056] line-through' : 'text-[#1F1B18]'
                          }`}
                        >
                          <StepTextWithBowls
                            text={step.text}
                            miseEnPlaceEnabled={miseEnPlaceEnabled}
                            bowlByLetter={bowlByLetter}
                          />
                        </p>

                        {timer && step.timer_minutes && (
                          <div
                            className={`inline-flex flex-wrap items-center gap-2.5 rounded-xl border px-3.5 py-2 ${
                              timer.ringing
                                ? 'border-emerald-400 bg-emerald-100 text-emerald-950 ring-2 ring-emerald-400/50'
                                : timer.finished
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                                : isRunning
                                ? 'border-[#C8553D]/40 bg-[#FDF1EE] text-[#C8553D]'
                                : 'border-[#E5DDD2] bg-[#FAF7F2] text-[#1F1B18]'
                            }`}
                          >
                            {timer.ringing ? (
                              <BellRing className="h-4 w-4 animate-bounce text-emerald-700" />
                            ) : (
                              <Clock className="h-4 w-4" />
                            )}
                            <span className="font-mono text-base font-semibold">
                              {timer.finished ? 'Done!' : formatSeconds(timer.remainingSec)}
                            </span>
                            {timer.ringing ? (
                              <button
                                type="button"
                                onClick={() => dismissRingingTimer(step.id)}
                                className="inline-flex h-11 items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-800"
                                aria-label={`Silence step ${idx + 1} timer alarm`}
                              >
                                <BellOff className="h-4 w-4" />
                                Stop
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => toggleTimer(step.id, step.timer_minutes!)}
                                className="flex h-11 w-11 items-center justify-center rounded-xl bg-white shadow-sm hover:bg-[#F2ECE3]"
                                aria-label={
                                  isRunning
                                    ? `Pause step ${idx + 1} timer`
                                    : `Start step ${idx + 1} timer`
                                }
                              >
                                {isRunning ? (
                                  <Pause className="h-5 w-5" />
                                ) : (
                                  <Play className="h-5 w-5" />
                                )}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => resetTimer(step.id, step.timer_minutes!)}
                              className="ml-1 flex h-11 w-11 items-center justify-center rounded-xl bg-white shadow-sm hover:bg-[#F2ECE3]"
                              aria-label={`Reset step ${idx + 1} timer`}
                            >
                              <RotateCcw className="h-4 w-4" />
                            </button>
                          </div>
                        )}

                        {inlinePrep && inlinePrep.tasks.length > 0 && (
                          <div className="space-y-2 rounded-xl border border-[#3D6B56]/30 bg-[#EFF5F2]/75 p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="inline-flex items-center gap-1.5 font-semibold text-[#2E5443]">
                                <Clock className="h-3.5 w-3.5" />
                                While this runs — prep next
                              </span>
                              <div className="flex items-center gap-1.5 font-mono text-[11px] text-[#2E5443]">
                                <span className="rounded-full bg-white/80 px-2 py-0.5">
                                  ~{formatPrepMinutes(inlinePrep.totalMinutes)} prep /{' '}
                                  {formatPrepMinutes(inlinePrep.timerMinutes)} gap
                                </span>
                                <span className="rounded-full bg-white px-2 py-0.5 font-semibold">
                                  {doneInlinePrep}/{inlinePrep.tasks.length}
                                </span>
                              </div>
                            </div>
                            <ul className="space-y-1.5">
                              {inlinePrep.tasks.map((task) => {
                                const taskDone = !!checkedPrep[task.id];
                                const bowlBadge = prepAsYouGoPlan.bowlBadgeByTaskId.get(task.id);
                                const formattedDuration = formatPrepMinutes(task.estimated_minutes);
                                return (
                                  <li key={task.id}>
                                    <button
                                      type="button"
                                      aria-pressed={taskDone}
                                      onClick={() =>
                                        setCheckedPrep((prev) => ({
                                          ...prev,
                                          [task.id]: !prev[task.id],
                                        }))
                                      }
                                      className={`flex w-full items-start gap-2.5 rounded-lg border px-2.5 py-2 text-left text-sm transition ${
                                        taskDone
                                          ? 'border-[#3D6B56]/25 bg-white/60 text-[#6B6056]'
                                          : 'border-white bg-white text-[#1F1B18] hover:border-[#3D6B56]/40'
                                      }`}
                                    >
                                      <span
                                        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                          taskDone
                                            ? 'border-[#3D6B56] bg-[#3D6B56] text-white'
                                            : 'border-[#C8BEB0] bg-white'
                                        }`}
                                      >
                                        {taskDone && <Check className="h-3 w-3" />}
                                      </span>
                                      <span className="min-w-0 flex-1 space-y-1">
                                        <span
                                          className={`block leading-snug ${
                                            taskDone ? 'line-through' : ''
                                          }`}
                                        >
                                          {task.text}
                                        </span>
                                        {(bowlBadge || formattedDuration) && (
                                          <span className="flex flex-wrap items-center gap-1.5">
                                            {bowlBadge && (
                                              <span
                                                className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${bowlBadge.theme.pill}`}
                                              >
                                                <span
                                                  className={`h-1.5 w-1.5 rounded-full ${bowlBadge.theme.dot}`}
                                                />
                                                {bowlBadge.name}
                                              </span>
                                            )}
                                            {formattedDuration && (
                                              <span className="rounded-full bg-[#F2ECE3] px-1.5 py-0.5 font-mono text-[10px] text-[#6B6056]">
                                                ~{formattedDuration}
                                              </span>
                                            )}
                                          </span>
                                        )}
                                      </span>
                                    </button>
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        )}
        </main>

        {chat && showChatDrawer && (
          <div className="absolute inset-0 z-20 flex justify-end">
            <div
              aria-hidden="true"
              onClick={() => setShowChatDrawer(false)}
              className="flex-1 bg-[#1F1B18]/25 backdrop-blur-[1px]"
            />
            <aside
              ref={chatDrawerRef}
              tabIndex={-1}
              aria-label="Chef Chat"
              className="flex h-full w-full max-w-md flex-col border-l border-[#E5DDD2] bg-white shadow-2xl outline-none"
            >
              <div className="flex items-center justify-between border-b border-[#E5DDD2] px-4 py-3">
                <div className="flex items-center gap-2">
                  <Bot className="h-4 w-4 text-[#C8553D]" />
                  <h3 className="font-display text-base font-semibold text-[#1F1B18]">Chef Chat</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowChatDrawer(false)}
                  aria-label="Close Chef Chat"
                  className="rounded-lg p-1.5 text-[#6B6056] hover:bg-[#F2ECE3] hover:text-[#1F1B18]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex min-h-0 flex-1 flex-col p-4">
                <ChatPanel
                  messages={chat.messages}
                  contextSummary={chat.contextSummary}
                  streamingText={chat.streamingText}
                  isStreaming={chat.isStreaming}
                  error={chat.error}
                  onSend={chat.onSend}
                  onClear={chat.onClear}
                  onDraftFromChat={chat.onDraftFromChat ? handleDraftFromCookChat : undefined}
                  draftSuggestionTitle={chat.draftSuggestionTitle}
                  draftSuggestionActionLabel={chat.draftSuggestionActionLabel}
                  fillHeight
                />
              </div>
            </aside>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
