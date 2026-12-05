import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChefHat,
  Clock,
  Flame,
  ListChecks,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import type { IngredientItem, PrepTaskItem, RecipeData } from '../types/recipe';

interface CookModeViewProps {
  recipeTitle: string;
  versionNumber: number;
  data: RecipeData;
  generatingPrep?: boolean;
  onGenerateMiseEnPlace?: () => Promise<PrepTaskItem[] | null>;
  onClose: () => void;
}

interface TimerState {
  remainingSec: number;
  running: boolean;
  finished: boolean;
}

function formatSeconds(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function playGentleChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.18);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.65);
  } catch {
    // ignore audio errors
  }
}

export function CookModeView({
  recipeTitle,
  versionNumber,
  data,
  generatingPrep = false,
  onGenerateMiseEnPlace,
  onClose,
}: CookModeViewProps) {
  // Default into Mise en Place so all prep is completed before turning on the heat
  const [stage, setStage] = useState<'prep' | 'cook'>('prep');
  const [localPrepTasks, setLocalPrepTasks] = useState<PrepTaskItem[]>(data.prep_tasks);
  const [checkedPrep, setCheckedPrep] = useState<Record<string, boolean>>({});
  const [checkedIngredients, setCheckedIngredients] = useState<Record<string, boolean>>({});
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>({});
  const [showIngredientsDrawer, setShowIngredientsDrawer] = useState(false);

  // Screen Wake Lock
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);

  // Step Timers
  const [timers, setTimers] = useState<Record<string, TimerState>>(() => {
    const init: Record<string, TimerState> = {};
    data.steps.forEach((s) => {
      if (s.timer_minutes && s.timer_minutes > 0) {
        init[s.id] = { remainingSec: s.timer_minutes * 60, running: false, finished: false };
      }
    });
    return init;
  });

  useEffect(() => {
    setLocalPrepTasks(data.prep_tasks);
  }, [data.prep_tasks]);

  // Acquire Wake Lock automatically when entering Cook Mode if browser supports it
  useEffect(() => {
    let mounted = true;
    const acquire = async () => {
      try {
        const nav = navigator as unknown as {
          wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
        };
        if (nav.wakeLock) {
          const lock = await nav.wakeLock.request('screen');
          if (mounted) {
            wakeLockRef.current = lock;
            setWakeLockActive(true);
          } else {
            await lock.release();
          }
        }
      } catch {
        // Wake Lock may be unavailable on desktop or insecure HTTP LAN origins
      }
    };
    acquire();
    return () => {
      mounted = false;
      wakeLockRef.current?.release().catch(() => {});
    };
  }, []);

  // Tick running timers every second
  useEffect(() => {
    const anyRunning = Object.values(timers).some((t) => t.running);
    if (!anyRunning) return;
    const id = window.setInterval(() => {
      setTimers((prev) => {
        const next: Record<string, TimerState> = {};
        let chime = false;
        for (const [k, t] of Object.entries(prev)) {
          if (!t.running) {
            next[k] = t;
          } else if (t.remainingSec <= 1) {
            chime = true;
            next[k] = { remainingSec: 0, running: false, finished: true };
          } else {
            next[k] = { ...t, remainingSec: t.remainingSec - 1 };
          }
        }
        if (chime) playGentleChime();
        return next;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [timers]);

  // If no explicit prep_tasks exist, derive helpful prep items from ingredient prep notes
  const effectivePrepTasks: { id: string; text: string; derived: boolean }[] = useMemo(() => {
    if (localPrepTasks.length > 0) {
      return localPrepTasks.map((p) => ({ id: p.id, text: p.text, derived: false }));
    }
    return data.ingredients
      .filter((ing) => ing.notes.trim().length > 0)
      .map((ing) => {
        const qty = [ing.amount, ing.unit].filter(Boolean).join(' ');
        return {
          id: `derived-${ing.id}`,
          text: `${ing.notes.charAt(0).toUpperCase() + ing.notes.slice(1)}: ${qty ? `${qty} ` : ''}${ing.item}`,
          derived: true,
        };
      });
  }, [localPrepTasks, data.ingredients]);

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

  const doneStepsCount = data.steps.filter((s) => checkedSteps[s.id]).length;

  const toggleTimer = (stepId: string) => {
    setTimers((prev) => {
      const cur = prev[stepId];
      if (!cur) return prev;
      return { ...prev, [stepId]: { ...cur, running: !cur.running, finished: false } };
    });
  };

  const resetTimer = (stepId: string, minutes: number) => {
    setTimers((prev) => ({
      ...prev,
      [stepId]: { remainingSec: minutes * 60, running: false, finished: false },
    }));
  };

  const handleGeneratePrep = async () => {
    if (!onGenerateMiseEnPlace) return;
    const generated = await onGenerateMiseEnPlace();
    if (generated && generated.length > 0) {
      setLocalPrepTasks(generated);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#FAF7F2]">
      {/* Top Bar */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5DDD2] bg-white px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3 min-w-0">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EFF5F2] text-[#3D6B56]">
            <ChefHat className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate font-display text-lg font-semibold text-[#1F1B18]">
              {recipeTitle}
            </h2>
            <div className="flex items-center gap-2 text-xs text-[#6B6056]">
              <span className="font-mono">v{versionNumber}</span>
              {wakeLockActive && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-amber-800 border border-amber-200">
                  <Sun className="h-3 w-3" /> Screen awake
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Two-Stage Mode Switcher */}
        <div className="flex rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] p-1">
          <button
            type="button"
            onClick={() => setStage('prep')}
            className={`flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-semibold transition ${
              stage === 'prep'
                ? 'bg-[#3D6B56] text-white shadow-sm'
                : 'text-[#6B6056] hover:text-[#1F1B18]'
            }`}
          >
            <ListChecks className="h-4 w-4" />
            1. Mise en Place
            <span className="ml-1 rounded-full bg-black/15 px-1.5 py-0.5 font-mono text-[11px]">
              {donePrepChecklist}/{totalPrepChecklist}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setStage('cook')}
            className={`flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-semibold transition ${
              stage === 'cook'
                ? 'bg-[#C8553D] text-white shadow-sm'
                : 'text-[#6B6056] hover:text-[#1F1B18]'
            }`}
          >
            <Flame className="h-4 w-4" />
            2. Cook
            <span className="ml-1 rounded-full bg-black/15 px-1.5 py-0.5 font-mono text-[11px]">
              {doneStepsCount}/{data.steps.length}
            </span>
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5DDD2] bg-white px-3 py-2 text-sm font-medium text-[#1F1B18] hover:bg-[#F2ECE3]"
        >
          <X className="h-4 w-4" /> Exit
        </button>
      </header>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
        {stage === 'prep' ? (
          <div className="mx-auto max-w-4xl space-y-6">
            {/* Progress Banner */}
            <div className="rounded-2xl border border-[#3D6B56]/25 bg-[#EFF5F2] p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-display text-xl font-semibold text-[#1F1B18]">
                    Mise en Place — Prep Everything First
                  </h3>
                  <p className="text-sm text-[#2E5443]">
                    Measure ingredients and finish chopping before turning on the heat.
                  </p>
                </div>
                <div className="text-right font-mono text-sm font-semibold text-[#2E5443]">
                  {prepPercent}% ready
                </div>
              </div>
              <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-white/80">
                <div
                  className="h-full rounded-full bg-[#3D6B56] transition-all duration-300"
                  style={{ width: `${prepPercent}%` }}
                />
              </div>
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              {/* Prep Tasks Column */}
              <section className="space-y-3 rounded-2xl border border-[#E5DDD2] bg-white p-5">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-display text-lg font-semibold text-[#1F1B18]">
                    Prep Tasks
                  </h4>
                  {onGenerateMiseEnPlace && (
                    <button
                      type="button"
                      onClick={handleGeneratePrep}
                      disabled={generatingPrep}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#3D6B56]/30 bg-[#EFF5F2] px-2.5 py-1.5 text-xs font-semibold text-[#2E5443] hover:bg-[#E1EDE7] disabled:opacity-50"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {generatingPrep
                        ? 'Organizing prep...'
                        : localPrepTasks.length > 0
                        ? 'Refresh with AI'
                        : 'Generate with AI'}
                    </button>
                  )}
                </div>

                {effectivePrepTasks.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-[#E5DDD2] p-4 text-sm text-[#6B6056]">
                    No separate prep tasks listed. Check off your ingredients on the right, or click{' '}
                    <strong>Generate with AI</strong> to build a chopping &amp; preheating checklist.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {effectivePrepTasks.map((task) => {
                      const done = !!checkedPrep[task.id];
                      return (
                        <li key={task.id}>
                          <button
                            type="button"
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
                        return (
                          <li key={ing.id}>
                            <button
                              type="button"
                              onClick={() =>
                                setCheckedIngredients((prev) => ({
                                  ...prev,
                                  [ing.id]: !prev[ing.id],
                                }))
                              }
                              className={`flex w-full items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
                                done
                                  ? 'border-[#3D6B56]/30 bg-[#EFF5F2]/60 text-[#6B6056]'
                                  : 'border-[#E5DDD2] bg-[#FAF7F2]/50 text-[#1F1B18] hover:border-[#3D6B56]/50'
                              }`}
                            >
                              <span
                                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                                  done
                                    ? 'border-[#3D6B56] bg-[#3D6B56] text-white'
                                    : 'border-[#C8BEB0] bg-white'
                                }`}
                              >
                                {done && <Check className="h-3.5 w-3.5" />}
                              </span>
                              <span className={`text-base ${done ? 'line-through' : ''}`}>
                                {qty && <strong className="font-semibold">{qty} </strong>}
                                {ing.item}
                                {ing.notes && (
                                  <span className="text-sm text-[#6B6056]"> — {ing.notes}</span>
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
                onClick={() => setStage('cook')}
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
              <h3 className="font-display text-2xl font-semibold text-[#1F1B18]">
                Cooking Steps
              </h3>
              <button
                type="button"
                onClick={() => setShowIngredientsDrawer((v) => !v)}
                className="rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2 text-sm font-medium text-[#1F1B18] hover:bg-[#F2ECE3]"
              >
                {showIngredientsDrawer ? 'Hide Ingredients' : 'Quick Peek Ingredients'}
              </button>
            </div>

            {showIngredientsDrawer && (
              <div className="rounded-2xl border border-[#E5DDD2] bg-white p-4 shadow-sm">
                <ul className="grid gap-1.5 sm:grid-cols-2 text-sm">
                  {data.ingredients.map((ing) => {
                    const qty = [ing.amount, ing.unit].filter(Boolean).join(' ');
                    return (
                      <li key={ing.id} className="text-[#1F1B18]">
                        <span className="font-semibold">{qty}</span> {ing.item}
                        {ing.notes ? <span className="text-[#6B6056]"> ({ing.notes})</span> : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            <ol className="space-y-4">
              {data.steps.map((step, idx) => {
                const done = !!checkedSteps[step.id];
                const timer = timers[step.id];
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
                        onClick={() =>
                          setCheckedSteps((prev) => ({ ...prev, [step.id]: !prev[step.id] }))
                        }
                        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 font-mono text-sm font-bold transition ${
                          done
                            ? 'border-[#3D6B56] bg-[#3D6B56] text-white'
                            : 'border-[#C8553D] text-[#C8553D] hover:bg-[#FDF1EE]'
                        }`}
                        title="Mark step done"
                      >
                        {done ? <Check className="h-4 w-4" /> : idx + 1}
                      </button>

                      <div className="flex-1 space-y-3">
                        <p
                          onClick={() =>
                            setCheckedSteps((prev) => ({ ...prev, [step.id]: !prev[step.id] }))
                          }
                          className={`cursor-pointer text-lg leading-relaxed text-[#1F1B18] ${
                            done ? 'line-through text-[#6B6056]' : ''
                          }`}
                        >
                          {step.text}
                        </p>

                        {timer && step.timer_minutes && (
                          <div
                            className={`inline-flex items-center gap-2.5 rounded-xl border px-3.5 py-2 ${
                              timer.finished
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                                : timer.running
                                ? 'border-[#C8553D]/40 bg-[#FDF1EE] text-[#C8553D]'
                                : 'border-[#E5DDD2] bg-[#FAF7F2] text-[#1F1B18]'
                            }`}
                          >
                            <Clock className="h-4 w-4" />
                            <span className="font-mono text-base font-semibold">
                              {timer.finished ? 'Done!' : formatSeconds(timer.remainingSec)}
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleTimer(step.id)}
                              className="rounded-lg bg-white p-1.5 shadow-sm hover:bg-[#F2ECE3]"
                              title={timer.running ? 'Pause timer' : 'Start timer'}
                            >
                              {timer.running ? (
                                <Pause className="h-4 w-4" />
                              ) : (
                                <Play className="h-4 w-4" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => resetTimer(step.id, step.timer_minutes!)}
                              className="rounded-lg bg-white p-1.5 shadow-sm hover:bg-[#F2ECE3]"
                              title="Reset timer"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </button>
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
    </div>
  );
}
