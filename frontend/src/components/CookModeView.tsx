import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bot, Save, X } from 'lucide-react';
import { useKitchenTimers, useScreenWakeLock, type TimerState } from '../hooks/useKitchenTimer';
import type {
  ActiveTimerContext, ChatContextSummary, ChatMessageOut, CookModeContext,
  IngredientItem, PrepTaskItem, RecipeData, StepItem,
} from '../types/recipe';
import { buildPrepAsYouGoPlan, computeSyncedIngredientChecks, groupPrepTasksByBowl } from '../utils/prepBowls';
import { errMsg, groupIngredients, type GeneratedPrepPayload } from '../utils/recipeHelpers';
import { ChatPanel } from './ChatPanel';
import { CookModeHeader } from './cook/CookModeHeader';
import { CookPrepStage } from './cook/CookPrepStage';
import { CookStepsStage } from './cook/CookStepsStage';
import { Button } from './ui';

export type CookStage = 'prep' | 'cook';
export type GeneratedMiseEnPlacePayload = GeneratedPrepPayload;

export interface CookModeChatProps {
  messages: ChatMessageOut[];
  contextSummary: ChatContextSummary | null;
  streamingText: string;
  isStreaming: boolean;
  error: string | null;
  onSend: (message: string, cookContext?: CookModeContext) => Promise<void>;
  onClear: () => Promise<void>;
  onDraftFromChat?: (instruction?: string) => void;
  draftSuggestionTitle?: string;
  draftSuggestionActionLabel?: string;
  activeVersionId?: string;
  latestVersionCreatedAt?: string | null;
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
  onGenerateMiseEnPlace?: () => Promise<GeneratedPrepPayload | null>;
  onSaveMiseEnPlace?: (payload: GeneratedPrepPayload) => Promise<void>;
  chat?: CookModeChatProps;
  onClose: () => void;
}

const FOCUSABLE_SEL =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function derivePrepTasks(localPrepTasks: PrepTaskItem[], ingredients: IngredientItem[]): (PrepTaskItem & { derived: boolean })[] {
  if (localPrepTasks.length > 0) {
    return localPrepTasks.map((p) => ({ ...p, bowl: p.bowl ?? '', bowl_color: p.bowl_color ?? '', derived: false }));
  }
  return ingredients
    .filter((ing) => ing.notes.trim().length > 0)
    .map((ing) => {
      const qty = [ing.amount, ing.unit].filter(Boolean).join(' ');
      return {
        id: `derived-${ing.id}`,
        text: `${ing.notes.charAt(0).toUpperCase() + ing.notes.slice(1)}: ${qty ? `${qty} ` : ''}${ing.item}`,
        ingredient_ids: [ing.id], bowl: '', bowl_color: '' as const, derived: true,
      };
    });
}

function trapTabKey(e: KeyboardEvent, dialog: HTMLElement) {
  const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SEL)).filter((el) => !el.closest('[inert]'));
  if (focusables.length === 0) return;
  const [first, last] = [focusables[0], focusables[focusables.length - 1]];
  if (!dialog.contains(document.activeElement)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  } else if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

function getLeaveCookConfirmMsg(hasRunningTimer: boolean, prepUnsaved: boolean): string | null {
  if (hasRunningTimer && prepUnsaved) return 'You have an active cooking timer and unsaved prep changes. Leave Cook Mode to open the Update screen?';
  if (hasRunningTimer) return 'You have an active cooking timer running. Leave Cook Mode to open the Update screen?';
  if (prepUnsaved) return 'You have unsaved prep changes in Cook Mode. Leave Cook Mode to open the Update screen?';
  return null;
}

function getTimerStatus(state: TimerState, totalSec: number): ActiveTimerContext['status'] | null {
  if (state.ringing) return 'ringing';
  if (state.finished) return 'finished';
  if (state.endsAt !== null) return 'running';
  if (state.remainingSec > 0 && state.remainingSec < totalSec) return 'paused';
  return null;
}

function collectActiveTimerContexts(activeSteps: StepItem[], timers: Record<string, TimerState>): ActiveTimerContext[] {
  const out: ActiveTimerContext[] = [];
  for (let i = 0; i < activeSteps.length; i += 1) {
    const step = activeSteps[i];
    if (!step.timer_minutes || step.timer_minutes <= 0) continue;
    const state = timers[step.id];
    const totalSec = Math.max(1, Math.min(86400, Math.round(step.timer_minutes * 60)));
    const status = state ? getTimerStatus(state, totalSec) : null;
    if (status) {
      out.push({
        label: `Step ${i + 1}`,
        remaining_seconds: Math.max(0, Math.min(86400, Math.round(state.remainingSec))),
        total_seconds: totalSec,
        status,
      });
    }
  }
  return out.slice(0, 20);
}

function buildCookChatStatusNote(
  stage: CookStage,
  miseEnPlaceEnabled: boolean,
  donePrep: number,
  totalPrep: number,
  currentStepNum: number | null,
  totalSteps: number,
  runningTimers: number
): string {
  const parts: string[] = [];
  if (miseEnPlaceEnabled && stage === 'prep') {
    parts.push(`Prepare ${donePrep}/${totalPrep}`);
  } else if (currentStepNum !== null) {
    parts.push(`Step ${currentStepNum}/${totalSteps}`);
  } else if (totalSteps > 0) {
    parts.push('All steps done');
  }
  if (runningTimers > 0) parts.push(`${runningTimers} ${runningTimers === 1 ? 'timer' : 'timers'} running`);
  return parts.join(' · ') || 'Live Cook Mode';
}

function buildLiveCookContext(opts: {
  stage: CookStage;
  miseEnPlaceEnabled: boolean;
  useCookbookProse: boolean;
  donePrepCount: number;
  totalPrepCount: number;
  activeSteps: StepItem[];
  checkedSteps: Record<string, boolean>;
  timers: Record<string, TimerState>;
}): { context: CookModeContext; doneStepsCount: number; currentStepNumber: number | null } {
  const doneStepsCount = opts.activeSteps.filter((s) => opts.checkedSteps[s.id]).length;
  const currentStepIdx = opts.activeSteps.findIndex((s) => !opts.checkedSteps[s.id]);
  const currentStepNumber = currentStepIdx >= 0 ? currentStepIdx + 1 : null;
  const rawStepText = currentStepIdx >= 0 ? opts.activeSteps[currentStepIdx].text.trim() : null;
  const currentStepText = rawStepText && rawStepText.length > 500 ? `${rawStepText.slice(0, 499).trimEnd()}…` : rawStepText;
  return {
    doneStepsCount,
    currentStepNumber,
    context: {
      stage: opts.miseEnPlaceEnabled ? opts.stage : 'cook',
      mode: opts.miseEnPlaceEnabled ? 'prepare_first' : opts.useCookbookProse ? 'cookbook_prose' : 'prep_as_you_go',
      done_prep_count: opts.donePrepCount,
      total_prep_count: opts.totalPrepCount,
      done_steps_count: doneStepsCount,
      total_steps_count: opts.activeSteps.length,
      current_step_number: currentStepNumber,
      current_step_text: currentStepText,
      active_timers: collectActiveTimerContexts(opts.activeSteps, opts.timers),
    },
  };
}

function CookChatDrawer({
  chat, drawerRef, contextStatusNote, onSend, onClose, onDraftFromChat,
}: {
  chat: CookModeChatProps;
  drawerRef: React.RefObject<HTMLElement | null>;
  contextStatusNote: string;
  onSend: (message: string) => Promise<void>;
  onClose: () => void;
  onDraftFromChat?: (instruction?: string) => void;
}) {
  return (
    <div className="absolute inset-0 z-20 flex justify-end">
      <div aria-hidden="true" onClick={onClose} className="flex-1 bg-ink/25 backdrop-blur-[1px]" />
      <aside ref={drawerRef} tabIndex={-1} aria-label="Chef Chat" className="flex h-full w-full max-w-md flex-col border-l border-border-warm bg-white shadow-2xl outline-none">
        <div className="flex items-center justify-between border-b border-border-warm px-4 py-3">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-terracotta" />
            <h3 className="font-display text-base font-semibold text-ink">Chef Chat</h3>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close Chef Chat" icon={<X className="h-4 w-4" />} />
        </div>
        <div className="flex min-h-0 flex-1 flex-col p-4">
          <ChatPanel {...chat} onSend={onSend} onDraftFromChat={onDraftFromChat} contextStatusNote={contextStatusNote} fillHeight />
        </div>
      </aside>
    </div>
  );
}

function formatFinishedTimerAnnouncement(count: number): string {
  if (count <= 0) return '';
  return `${count} cooking timer${count === 1 ? '' : 's'} finished.`;
}

function renderSavePrepButton(visible: boolean, saving: boolean, onSave: () => void) {
  if (!visible) return null;
  return (
    <Button variant="sage" size="xs" onClick={onSave} disabled={saving} icon={<Save className="h-3.5 w-3.5" />}>
      {saving ? 'Saving...' : 'Save to recipe'}
    </Button>
  );
}

export function CookModeView({
  recipeTitle, versionNumber, data, stage, onStageChange, miseEnPlaceEnabled, onToggleMiseEnPlace,
  generatingPrep = false, onGenerateMiseEnPlace, onSaveMiseEnPlace, chat, onClose,
}: CookModeViewProps) {
  const [localPrepTasks, setLocalPrepTasks] = useState<PrepTaskItem[]>(data.prep_tasks);
  const [localSteps, setLocalSteps] = useState<StepItem[]>(data.steps);
  const [localCookbookSteps, setLocalCookbookSteps] = useState<StepItem[]>(data.cookbook_steps ?? []);
  const [prepUnsaved, setPrepUnsaved] = useState(false);
  const [savingPrep, setSavingPrep] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);

  const [prepChecklist, setPrepChecklist] = useState<{ prep: Record<string, boolean>; ingredients: Record<string, boolean> }>({ prep: {}, ingredients: {} });
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>({});
  const [showChatDrawer, setShowChatDrawer] = useState(false);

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
    timers, hasRunningTimer, runningTimerCount, finishedTimerCount, ringingTimerCount,
    dismissRingingTimer, dismissAllRinging, toggleTimer, resetTimer,
  } = useKitchenTimers(allTimerSteps);

  const hasRunningTimerRef = useRef(false);
  hasRunningTimerRef.current = hasRunningTimer;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const requestClose = () => {
    if (hasRunningTimerRef.current && !window.confirm('You have an active cooking timer running. Exit Cook Mode?')) return;
    onCloseRef.current();
  };

  useEffect(() => {
    const prevFocused = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.repeat) {
        if (showChatDrawerRef.current) setShowChatDrawer(false);
        else requestClose();
      } else if (e.key === 'Tab' && dialogRef.current) {
        trapTabKey(e, dialogRef.current);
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
    if (dialogRef.current && !dialogRef.current.contains(document.activeElement)) dialogRef.current.focus();
  }, [stage]);

  useEffect(() => {
    const wasOpen = prevShowChatDrawerRef.current;
    prevShowChatDrawerRef.current = showChatDrawer;
    if (!wasOpen && showChatDrawer) chatDrawerRef.current?.focus();
    else if (wasOpen && !showChatDrawer && !dialogRef.current?.contains(document.activeElement)) chatToggleBtnRef.current?.focus();
  }, [showChatDrawer]);

  const effectivePrepTasks = useMemo(() => derivePrepTasks(localPrepTasks, data.ingredients), [localPrepTasks, data.ingredients]);
  const { hasBowls, groups: prepBowlGroups, ingredientBowls, bowlByLetter, taskToIngredientIds, ingredientToTaskIds } = useMemo(
    () => groupPrepTasksByBowl(effectivePrepTasks, data.ingredients),
    [effectivePrepTasks, data.ingredients]
  );
  const prepAsYouGoPlan = useMemo(() => buildPrepAsYouGoPlan(effectivePrepTasks, localSteps), [effectivePrepTasks, localSteps]);
  const groupedIngredients = useMemo(() => groupIngredients(data.ingredients), [data.ingredients]);

  const togglePrepTask = (taskId: string) =>
    setPrepChecklist((prev) => {
      const nextPrep = { ...prev.prep, [taskId]: !prev.prep[taskId] };
      return { prep: nextPrep, ingredients: computeSyncedIngredientChecks(nextPrep, prev.ingredients, [taskId], taskToIngredientIds, ingredientToTaskIds) };
    });

  const toggleBowlTasks = (taskIds: string[], checked: boolean) => {
    if (taskIds.length === 0) return;
    setPrepChecklist((prev) => {
      const changedIds = taskIds.filter((id) => Boolean(prev.prep[id]) !== checked);
      if (changedIds.length === 0) return prev;
      const nextPrep = { ...prev.prep, ...Object.fromEntries(changedIds.map((id) => [id, checked])) };
      return { prep: nextPrep, ingredients: computeSyncedIngredientChecks(nextPrep, prev.ingredients, changedIds, taskToIngredientIds, ingredientToTaskIds) };
    });
  };

  const toggleIngredient = (ingId: string) =>
    setPrepChecklist((prev) => ({ ...prev, ingredients: { ...prev.ingredients, [ingId]: !prev.ingredients[ingId] } }));

  const totalPrepChecklist = effectivePrepTasks.length + data.ingredients.length;
  const donePrepChecklist =
    effectivePrepTasks.filter((p) => prepChecklist.prep[p.id]).length + data.ingredients.filter((i) => prepChecklist.ingredients[i.id]).length;
  const prepPercent = totalPrepChecklist > 0 ? Math.round((donePrepChecklist / totalPrepChecklist) * 100) : 100;

  const useCookbookProse = !miseEnPlaceEnabled && localCookbookSteps.length > 0;
  const activeSteps = useCookbookProse ? localCookbookSteps : localSteps;
  const { context: liveCookContext, doneStepsCount, currentStepNumber } = buildLiveCookContext({
    stage, miseEnPlaceEnabled, useCookbookProse, donePrepCount: donePrepChecklist, totalPrepCount: totalPrepChecklist,
    activeSteps, checkedSteps, timers,
  });
  const cookChatStatusNote = buildCookChatStatusNote(
    stage, miseEnPlaceEnabled, donePrepChecklist, totalPrepChecklist,
    currentStepNumber, activeSteps.length, runningTimerCount
  );
  const handleSendCookChat = (message: string) => (chat ? chat.onSend(message, liveCookContext) : Promise.resolve());

  const handleGeneratePrep = async () => {
    if (!onGenerateMiseEnPlace) return;
    setPrepError(null);
    try {
      const generated = await onGenerateMiseEnPlace();
      if (generated === null) return;
      if (generated.prep_tasks.length > 0 || generated.cookbook_steps?.length) {
        if (generated.prep_tasks.length > 0) {
          setLocalPrepTasks(generated.prep_tasks);
          setPrepChecklist((prev) => ({ ...prev, prep: {} }));
        }
        setLocalSteps(generated.steps?.length ? generated.steps : data.steps);
        if (generated.cookbook_steps?.length) setLocalCookbookSteps(generated.cookbook_steps);
        setPrepUnsaved(true);
      } else {
        setPrepError('AI did not return any prep tasks for this recipe.');
      }
    } catch (err) {
      setPrepError(errMsg(err, 'Failed to generate preparation tasks.'));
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
        cookbook_steps: localCookbookSteps.length > 0 && localCookbookSteps !== data.cookbook_steps ? localCookbookSteps : null,
      });
      setPrepUnsaved(false);
    } catch (err) {
      setPrepError(errMsg(err, 'Failed to save prep tasks to recipe.'));
    } finally {
      setSavingPrep(false);
    }
  };

  const handleDraftFromCookChat = (instruction?: string) => {
    if (!chat?.onDraftFromChat) return;
    const msg = getLeaveCookConfirmMsg(hasRunningTimerRef.current, prepUnsaved);
    if (msg && !window.confirm(msg)) return;
    chat.onDraftFromChat(instruction);
  };

  const savePrepButton = renderSavePrepButton(Boolean(prepUnsaved && onSaveMiseEnPlace), savingPrep, () => void handleSavePrep());

  return createPortal(
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`Prepare and Cook mode for ${recipeTitle}`} className="fixed inset-0 z-50 m-0 flex flex-col bg-cream outline-none">
      <div className="sr-only" role="status" aria-live="polite">{formatFinishedTimerAnnouncement(finishedTimerCount)}</div>

      <CookModeHeader
        recipeTitle={recipeTitle} versionNumber={versionNumber} stage={stage} onStageChange={onStageChange}
        miseEnPlaceEnabled={miseEnPlaceEnabled} onToggleMiseEnPlace={onToggleMiseEnPlace}
        useCookbookProse={useCookbookProse} wakeLockActive={wakeLockActive}
        ringingTimerCount={ringingTimerCount} runningTimerCount={runningTimerCount} finishedTimerCount={finishedTimerCount}
        onDismissAllRinging={dismissAllRinging} donePrepChecklist={donePrepChecklist} totalPrepChecklist={totalPrepChecklist}
        doneStepsCount={doneStepsCount} localStepsCount={localSteps.length} activeStepsCount={activeSteps.length}
        hasChat={Boolean(chat)} chatIsStreaming={Boolean(chat?.isStreaming)} chatMessageCount={chat?.messages.length ?? 0}
        showChatDrawer={showChatDrawer} chatToggleBtnRef={chatToggleBtnRef}
        onToggleChatDrawer={() => setShowChatDrawer((v) => !v)} onRequestClose={requestClose}
      />

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <main ref={mainRef} inert={Boolean(chat && showChatDrawer)} className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
          {miseEnPlaceEnabled && stage === 'prep' ? (
            <CookPrepStage
              prepPercent={prepPercent} prepError={prepError} savePrepButton={savePrepButton}
              canGeneratePrep={Boolean(onGenerateMiseEnPlace && localPrepTasks.length === 0)}
              generatingPrep={generatingPrep} onGeneratePrep={() => void handleGeneratePrep()}
              effectivePrepTasks={effectivePrepTasks} prepBowlGroups={prepBowlGroups} hasBowls={hasBowls}
              checkedPrep={prepChecklist.prep} checkedIngredients={prepChecklist.ingredients}
              groupedIngredients={groupedIngredients} ingredientBowls={ingredientBowls}
              onTogglePrepTask={togglePrepTask} onToggleBowlTasks={toggleBowlTasks}
              onToggleIngredient={toggleIngredient} onStartCookSteps={() => onStageChange('cook')}
            />
          ) : (
            <CookStepsStage
              ingredients={data.ingredients} activeSteps={activeSteps} effectivePrepTasks={effectivePrepTasks}
              miseEnPlaceEnabled={miseEnPlaceEnabled} useCookbookProse={useCookbookProse}
              modeSyncStale={data.mode_sync_stale} prepUnsaved={prepUnsaved} prepError={prepError}
              savePrepButton={savePrepButton} canGeneratePrep={Boolean(onGenerateMiseEnPlace)}
              generatingPrep={generatingPrep} onGeneratePrep={() => void handleGeneratePrep()}
              prepAsYouGoPlan={prepAsYouGoPlan} ingredientBowls={ingredientBowls} bowlByLetter={bowlByLetter}
              checkedPrep={prepChecklist.prep} checkedSteps={checkedSteps} timers={timers}
              onTogglePrepTask={togglePrepTask}
              onToggleStep={(stepId) => setCheckedSteps((prev) => ({ ...prev, [stepId]: !prev[stepId] }))}
              onToggleTimer={toggleTimer} onResetTimer={resetTimer} onDismissRingingTimer={dismissRingingTimer}
            />
          )}
        </main>

        {chat && showChatDrawer && (
          <CookChatDrawer
            chat={chat}
            drawerRef={chatDrawerRef}
            contextStatusNote={cookChatStatusNote}
            onSend={handleSendCookChat}
            onClose={() => setShowChatDrawer(false)}
            onDraftFromChat={chat.onDraftFromChat ? handleDraftFromCookChat : undefined}
          />
        )}
      </div>
    </div>,
    document.body
  );
}
