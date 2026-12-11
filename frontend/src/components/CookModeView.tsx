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
import { formatSeconds, useKitchenTimers, useScreenWakeLock } from '../hooks/useKitchenTimer';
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
} from '../utils/prepBowls';
import { ChatPanel } from './ChatPanel';
import { CheckablePrepTaskList } from './InlinePrepList';
import { PrepBowlGrid } from './PrepBowlGrid';
import { StepTextWithBowls } from './StepTextWithBowls';
import { Alert, Badge, BowlPill, Button, Card, MiseEnPlaceToggle } from './ui';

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
  const [localCookbookSteps, setLocalCookbookSteps] = useState<StepItem[]>(data.cookbook_steps ?? []);
  const [prepUnsaved, setPrepUnsaved] = useState(false);
  const [savingPrep, setSavingPrep] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);

  const [checkedPrep, setCheckedPrep] = useState<Record<string, boolean>>({});
  const [checkedIngredients, setCheckedIngredients] = useState<Record<string, boolean>>({});
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>({});
  const [showIngredientsDrawer, setShowIngredientsDrawer] = useState(false);
  const [showChatDrawer, setShowChatDrawer] = useState(false);
  const [upfrontCollapsed, setUpfrontCollapsed] = useState(false);

  const showChatDrawerRef = useRef(false);
  showChatDrawerRef.current = showChatDrawer;
  const prevShowChatDrawerRef = useRef(false);
  const chatToggleBtnRef = useRef<HTMLButtonElement | null>(null);
  const chatDrawerRef = useRef<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setLocalPrepTasks(data.prep_tasks);
    setLocalSteps(data.steps);
    setLocalCookbookSteps(data.cookbook_steps ?? []);
    setPrepUnsaved(false);
  }, [data.prep_tasks, data.steps, data.cookbook_steps]);

  const allTimerSteps = useMemo(() => [...localSteps, ...localCookbookSteps], [localSteps, localCookbookSteps]);
  const wakeLockActive = useScreenWakeLock();
  const {
    timers,
    hasRunningTimer,
    runningTimerCount,
    finishedTimerCount,
    ringingTimerCount,
    dismissRingingTimer,
    dismissAllRinging,
    toggleTimer,
    resetTimer,
  } = useKitchenTimers(allTimerSteps);

  const hasRunningTimerRef = useRef(false);
  hasRunningTimerRef.current = hasRunningTimer;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const requestClose = () => {
    if (hasRunningTimerRef.current && !window.confirm('You have an active cooking timer running. Exit Cook Mode?')) {
      return;
    }
    onCloseRef.current();
  };

  const handleDraftFromCookChat = (instruction?: string) => {
    if (!chat?.onDraftFromChat) return;
    const msg =
      hasRunningTimerRef.current && prepUnsaved
        ? 'You have an active cooking timer and unsaved prep changes. Leave Cook Mode to open the Update screen?'
        : hasRunningTimerRef.current
        ? 'You have an active cooking timer running. Leave Cook Mode to open the Update screen?'
        : prepUnsaved
        ? 'You have unsaved prep changes in Cook Mode. Leave Cook Mode to open the Update screen?'
        : null;
    if (msg && !window.confirm(msg)) return;
    chat.onDraftFromChat(instruction);
  };

  // Body scroll lock, Escape handling, and focus trap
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
        requestClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length === 0) return;
        const [first, last] = [focusables[0], focusables[focusables.length - 1]];
        if (!dialogRef.current.contains(document.activeElement)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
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

  useEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0;
    if (dialogRef.current && !dialogRef.current.contains(document.activeElement)) {
      dialogRef.current.focus();
    }
  }, [stage]);

  useEffect(() => {
    const wasOpen = prevShowChatDrawerRef.current;
    prevShowChatDrawerRef.current = showChatDrawer;
    if (!wasOpen && showChatDrawer) {
      chatDrawerRef.current?.focus();
    } else if (wasOpen && !showChatDrawer && !dialogRef.current?.contains(document.activeElement)) {
      chatToggleBtnRef.current?.focus();
    }
  }, [showChatDrawer]);

  const effectivePrepTasks: (PrepTaskItem & { derived: boolean })[] = useMemo(() => {
    if (localPrepTasks.length > 0) {
      return localPrepTasks.map((p) => ({ ...p, bowl: p.bowl ?? '', bowl_color: p.bowl_color ?? '', derived: false }));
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

  const { hasBowls, groups: prepBowlGroups, ingredientBowls, bowlByLetter } = useMemo(
    () => groupPrepTasksByBowl(effectivePrepTasks),
    [effectivePrepTasks]
  );
  const prepAsYouGoPlan = useMemo(
    () => buildPrepAsYouGoPlan(effectivePrepTasks, localSteps),
    [effectivePrepTasks, localSteps]
  );

  const groupedIngredients = useMemo(() => {
    const map = new Map<string, IngredientItem[]>();
    for (const ing of data.ingredients) {
      const grp = ing.group.trim() || 'Ingredients';
      map.set(grp, [...(map.get(grp) ?? []), ing]);
    }
    return Array.from(map.entries());
  }, [data.ingredients]);

  const togglePrepTask = (taskId: string) =>
    setCheckedPrep((prev) => ({ ...prev, [taskId]: !prev[taskId] }));

  const toggleBowlTasks = (taskIds: string[], checked: boolean) =>
    setCheckedPrep((prev) => {
      const next = { ...prev };
      for (const tid of taskIds) next[tid] = checked;
      return next;
    });

  const totalPrepChecklist = effectivePrepTasks.length + data.ingredients.length;
  const donePrepChecklist =
    effectivePrepTasks.filter((p) => checkedPrep[p.id]).length +
    data.ingredients.filter((i) => checkedIngredients[i.id]).length;
  const prepPercent = totalPrepChecklist > 0 ? Math.round((donePrepChecklist / totalPrepChecklist) * 100) : 100;

  const useCookbookProse = !miseEnPlaceEnabled && localCookbookSteps.length > 0;
  const activeSteps = useCookbookProse ? localCookbookSteps : localSteps;
  const doneStepsCount = activeSteps.filter((s) => checkedSteps[s.id]).length;
  const doneUpfrontCount = prepAsYouGoPlan.upfrontTasks.filter((t) => checkedPrep[t.id]).length;

  const handleGeneratePrep = async () => {
    if (!onGenerateMiseEnPlace) return;
    setPrepError(null);
    try {
      const generated = await onGenerateMiseEnPlace();
      if (generated === null) return;
      if (generated.prep_tasks.length > 0 || generated.cookbook_steps?.length) {
        if (generated.prep_tasks.length > 0) setLocalPrepTasks(generated.prep_tasks);
        setLocalSteps(generated.steps?.length ? generated.steps : data.steps);
        if (generated.cookbook_steps?.length) setLocalCookbookSteps(generated.cookbook_steps);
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
      <div className="sr-only" role="status" aria-live="polite">
        {finishedTimerCount > 0 ? `${finishedTimerCount} cooking timer${finishedTimerCount === 1 ? '' : 's'} finished.` : ''}
      </div>

      {/* Top Bar */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5DDD2] bg-white px-4 py-2.5 sm:px-6">
        <div className="flex min-w-0 max-w-[200px] items-center gap-2.5 sm:max-w-xs lg:max-w-sm">
          <Button
            variant="secondary"
            size="icon"
            onClick={() => (miseEnPlaceEnabled && stage === 'cook' ? onStageChange('prep') : requestClose())}
            aria-label={miseEnPlaceEnabled && stage === 'cook' ? 'Back to Prepare' : 'Back to recipe'}
            title={miseEnPlaceEnabled && stage === 'cook' ? 'Back to Prepare' : 'Back to recipe'}
            icon={<ArrowLeft className="h-4 w-4" />}
          />
          <div className="min-w-0">
            <h2 className="truncate font-display text-lg font-semibold leading-tight text-[#1F1B18]">
              {recipeTitle}
            </h2>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#6B6056]">
              <span className="font-mono">v{versionNumber}</span>
              {wakeLockActive && (
                <Badge tone="amber">
                  <Sun className="h-3 w-3" /> Screen awake
                </Badge>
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
                  <BellOff className="h-3 w-3" /> Silence ({ringingTimerCount} done!)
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
                    {finishedTimerCount > 0 ? `${finishedTimerCount} timer done!` : `${runningTimerCount} running`}
                  </button>
                )
              )}
            </div>
          </div>
        </div>

        {/* Center Stage Switcher */}
        {miseEnPlaceEnabled ? (
          <div className="flex rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] p-1">
            {[
              { id: 'prep' as const, label: '1. Prepare', icon: ListChecks, activeCls: 'bg-[#3D6B56] text-white shadow-sm', count: `${donePrepChecklist}/${totalPrepChecklist}` },
              { id: 'cook' as const, label: '2. Cook', icon: Flame, activeCls: 'bg-[#C8553D] text-white shadow-sm', count: `${doneStepsCount}/${localSteps.length}` },
            ].map((item) => {
              const Icon = item.icon;
              const active = stage === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onStageChange(item.id)}
                  className={`flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-semibold transition ${
                    active ? item.activeCls : 'text-[#6B6056] hover:text-[#1F1B18]'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                  <span className="ml-1 rounded-full bg-black/15 px-1.5 py-0.5 font-mono text-[11px]">
                    {item.count}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <Badge tone="terracotta" className="rounded-xl px-3 py-1.5 text-xs">
            <Flame className="h-3.5 w-3.5" />
            {useCookbookProse ? 'Cookbook Mode' : 'Prep as You Go'}
            <span className="rounded-full bg-[#C8553D]/15 px-1.5 py-0.5 font-mono text-[11px]">
              {doneStepsCount}/{activeSteps.length}
            </span>
          </Badge>
        )}

        {/* Right Controls */}
        <div className="flex items-center gap-2">
          {chat && (
            <Button
              ref={chatToggleBtnRef}
              variant={showChatDrawer ? 'softTerracotta' : 'secondary'}
              size="sm"
              className="h-9"
              aria-expanded={showChatDrawer}
              aria-label={showChatDrawer ? 'Close Chef Chat' : 'Open Chef Chat'}
              onClick={() => setShowChatDrawer((v) => !v)}
              icon={<Bot className={`h-4 w-4 ${chat.isStreaming ? 'animate-pulse text-[#C8553D]' : ''}`} />}
            >
              <span className="hidden sm:inline">Chef Chat</span>
              {chat.messages.length > 0 && (
                <span className="rounded-full bg-[#F2ECE3] px-1.5 py-0.5 font-mono text-[10px] text-[#1F1B18]">
                  {chat.messages.length}
                </span>
              )}
            </Button>
          )}

          <MiseEnPlaceToggle enabled={miseEnPlaceEnabled} onChange={onToggleMiseEnPlace} surface="cream" />

          <Button variant="secondary" size="sm" className="h-9 text-sm" onClick={requestClose} aria-label="Exit cook mode" icon={<X className="h-4 w-4" />}>
            <span className="hidden sm:inline">Exit</span>
          </Button>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <main ref={mainRef} inert={Boolean(chat && showChatDrawer)} className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
          {miseEnPlaceEnabled && stage === 'prep' ? (
            <div className="mx-auto max-w-4xl space-y-6">
              <Card tone="sage" className="bg-[#EFF5F2]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-display text-xl font-semibold text-[#1F1B18]">Prepare First</h3>
                    <p className="text-sm text-[#2E5443]">
                      Measure ingredients and finish chopping before turning on the heat.
                    </p>
                  </div>
                  <div className="text-right font-mono text-sm font-semibold text-[#2E5443]">{prepPercent}% ready</div>
                </div>
                <div
                  role="progressbar"
                  aria-label="Preparation readiness"
                  aria-valuenow={prepPercent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-white/80"
                >
                  <div className="h-full rounded-full bg-[#3D6B56] transition-all duration-300" style={{ width: `${prepPercent}%` }} />
                </div>
              </Card>

              {prepError && <Alert tone="error">{prepError}</Alert>}

              <div className="grid gap-6 lg:grid-cols-2">
                <Card as="section" className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="font-display text-lg font-semibold text-[#1F1B18]">Prep Tasks</h4>
                    <div className="flex items-center gap-1.5">
                      {prepUnsaved && onSaveMiseEnPlace && (
                        <Button variant="sage" size="xs" onClick={() => void handleSavePrep()} disabled={savingPrep} icon={<Save className="h-3.5 w-3.5" />}>
                          {savingPrep ? 'Saving...' : 'Save to recipe'}
                        </Button>
                      )}
                      {onGenerateMiseEnPlace && localPrepTasks.length === 0 && (
                        <Button variant="softSage" size="xs" onClick={() => void handleGeneratePrep()} disabled={generatingPrep} icon={<Sparkles className="h-3.5 w-3.5" />}>
                          {generatingPrep ? 'Organizing prep...' : 'Generate with AI'}
                        </Button>
                      )}
                    </div>
                  </div>

                  {effectivePrepTasks.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-[#E5DDD2] p-4 text-sm text-[#6B6056]">
                      No separate prep tasks listed. Check off your ingredients on the right, or click{' '}
                      <strong>Generate with AI</strong> to build a color-coded prep bowl checklist.
                    </p>
                  ) : (
                    <PrepBowlGrid
                      groups={prepBowlGroups}
                      hasBowls={hasBowls}
                      tasks={effectivePrepTasks}
                      checkedMap={checkedPrep}
                      onToggleTask={togglePrepTask}
                      onToggleBowl={toggleBowlTasks}
                    />
                  )}
                </Card>

                <Card as="section" className="space-y-4">
                  <h4 className="font-display text-lg font-semibold text-[#1F1B18]">Gather &amp; Measure Ingredients</h4>
                  {groupedIngredients.map(([group, items]) => (
                    <div key={group} className="space-y-2">
                      {groupedIngredients.length > 1 && (
                        <h5 className="text-xs font-semibold uppercase tracking-wider text-[#6B6056]">{group}</h5>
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
                                onClick={() => setCheckedIngredients((prev) => ({ ...prev, [ing.id]: !prev[ing.id] }))}
                                className={`flex w-full items-start gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
                                  done
                                    ? 'border-[#3D6B56]/30 bg-[#EFF5F2]/60 text-[#6B6056]'
                                    : 'border-[#E5DDD2] bg-[#FAF7F2]/50 text-[#1F1B18] hover:border-[#3D6B56]/50'
                                }`}
                              >
                                <span
                                  className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                                    done ? 'border-[#3D6B56] bg-[#3D6B56] text-white' : 'border-[#C8BEB0] bg-white'
                                  }`}
                                >
                                  {done && <Check className="h-3.5 w-3.5" />}
                                </span>
                                <span className="min-w-0 flex-1 space-y-1">
                                  <span className={`block text-base ${done ? 'line-through' : ''}`}>
                                    {qty && <strong className="font-semibold">{qty} </strong>}
                                    {ing.item}
                                    {ing.notes && <span className="text-sm text-[#6B6056]"> — {ing.notes}</span>}
                                  </span>
                                  {bowls.length > 0 && (
                                    <span className="flex flex-wrap gap-1">
                                      {bowls.map((b) => (
                                        <BowlPill key={b.key} name={b.name} bowlLetter={b.bowlLetter} theme={b.theme} />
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
                </Card>
              </div>

              <div className="flex justify-end pt-2">
                <Button variant="primary" size="lg" onClick={() => onStageChange('cook')}>
                  {prepPercent === 100 ? 'All Prepped — Start Cooking' : 'Start Cooking Steps'}
                  <ArrowRight className="h-5 w-5" />
                </Button>
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl space-y-5">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-2xl font-semibold text-[#1F1B18]">Cooking Steps</h3>
                <Button
                  variant="secondary"
                  aria-expanded={showIngredientsDrawer}
                  onClick={() => setShowIngredientsDrawer((v) => !v)}
                >
                  {showIngredientsDrawer ? 'Hide Ingredients' : 'Quick Peek Ingredients'}
                </Button>
              </div>

              {showIngredientsDrawer && (
                <Card padding="sm" className="shadow-sm">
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
                              <BowlPill key={b.key} name={b.name} bowlLetter={b.bowlLetter} theme={b.theme} compact />
                            ))}
                        </li>
                      );
                    })}
                  </ul>
                </Card>
              )}

              {prepError && <Alert tone="error">{prepError}</Alert>}

              {useCookbookProse && prepUnsaved && onSaveMiseEnPlace && (
                <Alert
                  tone="sage"
                  className="text-xs"
                  action={
                    <Button variant="sage" size="xs" onClick={() => void handleSavePrep()} disabled={savingPrep} icon={<Save className="h-3.5 w-3.5" />}>
                      {savingPrep ? 'Saving...' : 'Save to recipe'}
                    </Button>
                  }
                >
                  Generated verified Cookbook prose and Prep Bowls.
                </Alert>
              )}

              {useCookbookProse && data.mode_sync_stale === 'cookbook' && !prepUnsaved && (
                <Alert tone="warning" className="text-xs">
                  This recipe was edited in Prepare mode — exit Cook Mode and click <strong>Sync with AI</strong> on the recipe page to refresh Cookbook steps.
                </Alert>
              )}

              {!miseEnPlaceEnabled && !useCookbookProse && (effectivePrepTasks.length > 0 || onGenerateMiseEnPlace) && (
                <Card as="section" tone="sage" padding="sm" className="space-y-3 bg-[#EFF5F2]/70">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <ListChecks className="h-4 w-4 text-[#3D6B56]" />
                      <h4 className="font-display text-base font-semibold text-[#1F1B18]">Before You Start</h4>
                      <Badge tone="sage" mono>
                        {doneUpfrontCount}/{prepAsYouGoPlan.upfrontTasks.length}
                      </Badge>
                      {prepAsYouGoPlan.upfrontMinutes > 0 && (
                        <Badge tone="sage" mono>
                          ~{formatPrepMinutes(prepAsYouGoPlan.upfrontMinutes)} upfront
                        </Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {prepUnsaved && onSaveMiseEnPlace && (
                        <Button variant="sage" size="xs" onClick={() => void handleSavePrep()} disabled={savingPrep} icon={<Save className="h-3.5 w-3.5" />}>
                          {savingPrep ? 'Saving...' : 'Save to recipe'}
                        </Button>
                      )}
                      {onGenerateMiseEnPlace && !prepAsYouGoPlan.hasSchedule && (
                        <Button variant="softSage" size="xs" onClick={() => void handleGeneratePrep()} disabled={generatingPrep} icon={<Sparkles className="h-3.5 w-3.5" />}>
                          {generatingPrep ? 'Planning...' : 'Plan Prep-as-You-Go with AI'}
                        </Button>
                      )}
                      {prepAsYouGoPlan.upfrontTasks.length > 0 && (
                        <Button variant="ghost" size="xs" aria-expanded={!upfrontCollapsed} onClick={() => setUpfrontCollapsed((v) => !v)}>
                          {upfrontCollapsed ? 'Show' : 'Hide'}
                        </Button>
                      )}
                    </div>
                  </div>

                  {prepAsYouGoPlan.hasSchedule && !prepAsYouGoPlan.hasPassiveGaps && prepAsYouGoPlan.upfrontTasks.length > 0 && (
                    <p className="text-xs text-[#2E5443]">
                      Fast active cook — no safe idle timer gaps, so all prep stays upfront.
                    </p>
                  )}
                  {!prepAsYouGoPlan.hasSchedule && effectivePrepTasks.length > 0 && prepAsYouGoPlan.hasPassiveGaps && onGenerateMiseEnPlace && (
                    <p className="text-xs text-[#2E5443]">
                      Click <strong>Plan Prep-as-You-Go with AI</strong> to move lighter prep into safe simmering or roasting gaps automatically.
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
                      <CheckablePrepTaskList
                        tasks={prepAsYouGoPlan.upfrontTasks}
                        checkedMap={checkedPrep}
                        bowlBadgeByTaskId={prepAsYouGoPlan.bowlBadgeByTaskId}
                        onToggle={togglePrepTask}
                        showAdvanceBadge
                      />
                    ))}
                </Card>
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
                  const doneInlinePrep = inlinePrep ? inlinePrep.tasks.filter((t) => checkedPrep[t.id]).length : 0;

                  return (
                    <li
                      key={step.id}
                      className={`rounded-2xl border p-5 transition ${
                        done ? 'border-[#3D6B56]/30 bg-[#EFF5F2]/50 opacity-70' : 'border-[#E5DDD2] bg-white shadow-sm'
                      }`}
                    >
                      <div className="flex items-start gap-4">
                        <button
                          type="button"
                          aria-pressed={done}
                          aria-label={`Mark step ${idx + 1} ${done ? 'not done' : 'done'}`}
                          onClick={() => setCheckedSteps((prev) => ({ ...prev, [step.id]: !prev[step.id] }))}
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
                            onClick={() => setCheckedSteps((prev) => ({ ...prev, [step.id]: !prev[step.id] }))}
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
                                <Button
                                  variant="emerald"
                                  className="h-11"
                                  onClick={() => dismissRingingTimer(step.id)}
                                  aria-label={`Silence step ${idx + 1} timer alarm`}
                                  icon={<BellOff className="h-4 w-4" />}
                                >
                                  Stop
                                </Button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => toggleTimer(step.id, step.timer_minutes!)}
                                  className="flex h-11 w-11 items-center justify-center rounded-xl bg-white shadow-sm hover:bg-[#F2ECE3]"
                                  aria-label={isRunning ? `Pause step ${idx + 1} timer` : `Start step ${idx + 1} timer`}
                                >
                                  {isRunning ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}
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
                                  <Clock className="h-3.5 w-3.5" /> While this runs — prep next
                                </span>
                                <div className="flex items-center gap-1.5 font-mono text-[11px] text-[#2E5443]">
                                  <Badge tone="sage" mono>
                                    ~{formatPrepMinutes(inlinePrep.totalMinutes)} prep / {formatPrepMinutes(inlinePrep.timerMinutes)} gap
                                  </Badge>
                                  <Badge tone="sage" mono>
                                    {doneInlinePrep}/{inlinePrep.tasks.length}
                                  </Badge>
                                </div>
                              </div>
                              <CheckablePrepTaskList
                                tasks={inlinePrep.tasks}
                                checkedMap={checkedPrep}
                                bowlBadgeByTaskId={prepAsYouGoPlan.bowlBadgeByTaskId}
                                onToggle={togglePrepTask}
                              />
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
            <div aria-hidden="true" onClick={() => setShowChatDrawer(false)} className="flex-1 bg-[#1F1B18]/25 backdrop-blur-[1px]" />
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
                <Button variant="ghost" size="icon" onClick={() => setShowChatDrawer(false)} aria-label="Close Chef Chat" icon={<X className="h-4 w-4" />} />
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
