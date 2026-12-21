import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bot, Save, X } from 'lucide-react';
import { useKitchenTimers, useScreenWakeLock } from '../hooks/useKitchenTimer';
import type { ChatContextSummary, ChatMessageOut, CookModeContext, IngredientItem, PrepTaskItem, RecipeData, StepItem } from '../types/recipe';
import { buildCookChatStatusNote, buildLiveCookContext } from '../utils/cookContext';
import { buildPrepAsYouGoPlan, computeSyncedIngredientChecks, groupPrepTasksByBowl } from '../utils/prepBowls';
import { errMsg, groupIngredients, type GeneratedPrepPayload } from '../utils/recipeHelpers';
import {
  formatScaleFactor,
  isScaled,
  scaleIngredientItem,
  scaleInlineMeasurements,
  scalePrepTaskText,
  scaleServingsText,
} from '../utils/recipeScaler';
import { ChatPanel } from './ChatPanel';
import { CookModeHeader } from './cook/CookModeHeader';
import { CookPrepStage } from './cook/CookPrepStage';
import { CookStepsStage } from './cook/CookStepsStage';
import { CustomTimersBar } from './cook/CustomTimersBar';
import { KitchenToolsPanel } from './cook/KitchenToolsPanel';
import { Button } from './ui';

export type CookStage = 'prep' | 'cook';
export type GeneratedMiseEnPlacePayload = GeneratedPrepPayload;

export interface CookModeChatProps {
  messages: ChatMessageOut[];
  contextSummary: ChatContextSummary | null;
  streamingText: string;
  streamingStatus?: string | null;
  isStreaming: boolean;
  error: string | null;
  onSend: (message: string, cookContext?: CookModeContext) => Promise<void>;
  onClear: () => Promise<void>;
  onDraftFromChat?: (instruction?: string) => void;
  onSaveNote?: (content: string) => Promise<void>;
  savedNoteContents?: ReadonlySet<string>;
  activeVersionNumber?: number;
  draftSuggestionTitle?: string;
  draftSuggestionActionLabel?: string;
  activeVersionId?: string;
  latestVersionCreatedAt?: string | null;
}

export interface PendingKitchenTimer {
  id: number;
  seconds: number;
  label: string;
}

interface CookModeViewProps {
  recipeTitle: string;
  versionNumber: number;
  data: RecipeData;
  scaleFactor?: number;
  onScaleChange?: (factor: number) => void;
  onDraftScaled?: (instruction: string) => void;
  stage: CookStage;
  onStageChange: (nextStage: CookStage) => void;
  miseEnPlaceEnabled: boolean;
  onToggleMiseEnPlace: (enabled: boolean) => void;
  generatingPrep?: boolean;
  onGenerateMiseEnPlace?: () => Promise<GeneratedPrepPayload | null>;
  onSaveMiseEnPlace?: (payload: GeneratedPrepPayload) => Promise<void>;
  chat?: CookModeChatProps;
  initialTimer?: PendingKitchenTimer | null;
  onConsumeInitialTimer?: () => void;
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

function wrapLeaveCookAction<A extends unknown[]>(
  fn: ((...args: A) => void) | undefined,
  confirmLeave: (cb: () => void) => void
): ((...args: A) => void) | undefined {
  if (!fn) return undefined;
  return (...args: A) => confirmLeave(() => fn(...args));
}

function getLeaveCookConfirmMsg(hasRunningTimer: boolean, prepUnsaved: boolean, actionText = 'open the Update screen'): string | null {
  if (hasRunningTimer && prepUnsaved) return `You have an active cooking timer and unsaved prep changes. Leave Cook Mode to ${actionText}?`;
  if (hasRunningTimer) return `You have an active cooking timer running. Leave Cook Mode to ${actionText}?`;
  if (prepUnsaved) return `You have unsaved prep changes in Cook Mode. Leave Cook Mode to ${actionText}?`;
  return null;
}

function collectHiddenActiveStepTimers(
  localSteps: StepItem[],
  localCookbookSteps: StepItem[],
  visibleStepIds: ReadonlySet<string>,
  timers: Record<string, { remainingSec: number; endsAt: number | null; finished: boolean; ringing: boolean }>
): Array<{ id: string; label: string; minutes: number }> {
  const seen = new Set<string>();
  const hidden: Array<{ id: string; label: string; minutes: number }> = [];
  const inspect = (list: StepItem[], prefix: string) => {
    list.forEach((step, idx) => {
      const minutes = step.timer_minutes ?? 0;
      if (minutes <= 0 || visibleStepIds.has(step.id) || seen.has(step.id)) return;
      const state = timers[step.id];
      if (!state) return;
      const defaultSec = Math.max(1, Math.round(minutes * 60));
      const active = state.endsAt !== null || state.finished || state.ringing || state.remainingSec !== defaultSec;
      if (!active) return;
      seen.add(step.id);
      hidden.push({ id: step.id, label: `${prefix} ${idx + 1}`, minutes });
    });
  };
  inspect(localSteps, 'Step');
  inspect(localCookbookSteps, 'Cookbook Step');
  return hidden;
}

function CookChatDrawer({
  chat, drawerRef, contextStatusNote, onSend, onStartTimer, onClose, onDraftFromChat,
}: {
  chat: CookModeChatProps;
  drawerRef: React.RefObject<HTMLElement | null>;
  contextStatusNote: string;
  onSend: (message: string) => Promise<void>;
  onStartTimer: (seconds: number, label: string) => void;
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
          <ChatPanel {...chat} onSend={onSend} onStartTimer={onStartTimer} onDraftFromChat={onDraftFromChat} contextStatusNote={contextStatusNote} fillHeight />
        </div>
      </aside>
    </div>
  );
}

function useConsumePendingTimer(
  initialTimer: PendingKitchenTimer | null | undefined,
  startCustomTimer: (seconds: number, label: string) => string,
  onConsumeInitialTimer?: () => void
) {
  const consumedTimerIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (!initialTimer || consumedTimerIdRef.current === initialTimer.id) return;
    consumedTimerIdRef.current = initialTimer.id;
    startCustomTimer(initialTimer.seconds, initialTimer.label);
    onConsumeInitialTimer?.();
  }, [initialTimer, startCustomTimer, onConsumeInitialTimer]);
}

function formatFinishedTimerAnnouncement(count: number): string {
  if (count <= 0) return '';
  return `${count} cooking timer${count === 1 ? '' : 's'} finished.`;
}

function renderKitchenToolsBar(
  open: boolean,
  ingredients: IngredientItem[],
  servings: string | undefined,
  scaleFactor: number,
  onScaleChange: ((factor: number) => void) | undefined,
  onDraftScaled: ((instruction: string) => void) | undefined,
  onClose: () => void
) {
  if (!open) return null;
  return (
    <div className="shrink-0 max-h-[45vh] overflow-y-auto border-b border-border-warm bg-cream/95 px-4 py-3 shadow-xs sm:px-8">
      <div className="mx-auto max-w-3xl">
        <KitchenToolsPanel
          ingredients={ingredients}
          servings={servings}
          scaleFactor={scaleFactor}
          onScaleChange={onScaleChange}
          onDraftScaled={onDraftScaled}
          onClose={onClose}
        />
      </div>
    </div>
  );
}

type CookOverlayPanel = 'chat' | 'tools' | null;

function useCookOverlayFocus(
  activePanel: CookOverlayPanel,
  dialogRef: React.RefObject<HTMLElement | null>,
  chatDrawerRef: React.RefObject<HTMLElement | null>,
  chatToggleBtnRef: React.RefObject<HTMLButtonElement | null>,
  kitchenToolsToggleBtnRef: React.RefObject<HTMLButtonElement | null>
) {
  const prevPanelRef = useRef<CookOverlayPanel>(null);
  useEffect(() => {
    const prev = prevPanelRef.current;
    prevPanelRef.current = activePanel;
    if (prev !== 'chat' && activePanel === 'chat') {
      chatDrawerRef.current?.focus();
    } else if (prev && !activePanel && !dialogRef.current?.contains(document.activeElement)) {
      (prev === 'chat' ? chatToggleBtnRef : kitchenToolsToggleBtnRef).current?.focus();
    }
  }, [activePanel, dialogRef, chatDrawerRef, chatToggleBtnRef, kitchenToolsToggleBtnRef]);
}

function renderSavePrepButton(visible: boolean, saving: boolean, onSave: () => void) {
  if (!visible) return null;
  return (
    <Button variant="sage" size="xs" onClick={onSave} disabled={saving} icon={<Save className="h-3.5 w-3.5" />}>
      {saving ? 'Saving...' : 'Save to recipe'}
    </Button>
  );
}

function useScaledCookData(
  data: RecipeData,
  localPrepTasks: PrepTaskItem[],
  localSteps: StepItem[],
  localCookbookSteps: StepItem[],
  scaleFactor: number
) {
  const scaled = isScaled(scaleFactor);
  const scaledIngredients = useMemo(
    () => (scaled ? data.ingredients.map((i) => scaleIngredientItem(i, scaleFactor)) : data.ingredients),
    [data.ingredients, scaled, scaleFactor]
  );
  const scaledLocalPrepTasks = useMemo(
    () => (scaled ? localPrepTasks.map((t) => ({ ...t, text: scalePrepTaskText(t, data.ingredients, scaleFactor) })) : localPrepTasks),
    [localPrepTasks, data.ingredients, scaled, scaleFactor]
  );
  const scaledLocalSteps = useMemo(
    () => (scaled ? localSteps.map((s) => ({ ...s, text: scaleInlineMeasurements(s.text, scaleFactor) })) : localSteps),
    [localSteps, scaled, scaleFactor]
  );
  const scaledCookbookSteps = useMemo(
    () => (scaled ? localCookbookSteps.map((s) => ({ ...s, text: scaleInlineMeasurements(s.text, scaleFactor) })) : localCookbookSteps),
    [localCookbookSteps, scaled, scaleFactor]
  );
  const scaledServingsLabel = useMemo(
    () => (scaled && data.servings ? scaleServingsText(data.servings, scaleFactor) : ''),
    [data.servings, scaled, scaleFactor]
  );
  return { scaled, scaledIngredients, scaledLocalPrepTasks, scaledLocalSteps, scaledCookbookSteps, scaledServingsLabel };
}

function appendScaleStatus(baseNote: string, scaled: boolean, scaleFactor: number): string {
  return scaled ? `${baseNote} · Scaled ${formatScaleFactor(scaleFactor)}` : baseNote;
}

export function CookModeView({
  recipeTitle, versionNumber, data, scaleFactor = 1, onScaleChange, onDraftScaled, stage, onStageChange, miseEnPlaceEnabled, onToggleMiseEnPlace,
  generatingPrep = false, onGenerateMiseEnPlace, onSaveMiseEnPlace, chat, initialTimer, onConsumeInitialTimer, onClose,
}: CookModeViewProps) {
  const [localPrepTasks, setLocalPrepTasks] = useState<PrepTaskItem[]>(data.prep_tasks);
  const [localSteps, setLocalSteps] = useState<StepItem[]>(data.steps);
  const [localCookbookSteps, setLocalCookbookSteps] = useState<StepItem[]>(data.cookbook_steps ?? []);
  const [prepUnsaved, setPrepUnsaved] = useState(false);
  const prepUnsavedRef = useRef(false);
  prepUnsavedRef.current = prepUnsaved;
  const versionKey = chat?.activeVersionId ?? String(versionNumber);
  const prevVersionKeyRef = useRef(versionKey);
  const [savingPrep, setSavingPrep] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);

  const [prepChecklist, setPrepChecklist] = useState<{ prep: Record<string, boolean>; ingredients: Record<string, boolean> }>({ prep: {}, ingredients: {} });
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>({});
  const [activePanel, setActivePanel] = useState<CookOverlayPanel>(null);
  const showChatDrawer = activePanel === 'chat';
  const showKitchenTools = activePanel === 'tools';

  const activePanelRef = useRef<CookOverlayPanel>(null);
  activePanelRef.current = activePanel;
  const chatToggleBtnRef = useRef<HTMLButtonElement | null>(null);
  const kitchenToolsToggleBtnRef = useRef<HTMLButtonElement | null>(null);
  const chatDrawerRef = useRef<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const versionChanged = prevVersionKeyRef.current !== versionKey;
    prevVersionKeyRef.current = versionKey;
    if (!versionChanged && prepUnsavedRef.current) return;
    setLocalPrepTasks(data.prep_tasks);
    setLocalSteps(data.steps);
    setLocalCookbookSteps(data.cookbook_steps ?? []);
    setPrepUnsaved(false);
  }, [versionKey, data.prep_tasks, data.steps, data.cookbook_steps]);

  const allTimerSteps = useMemo(() => [...localSteps, ...localCookbookSteps], [localSteps, localCookbookSteps]);
  const wakeLockActive = useScreenWakeLock();
  const {
    timers, customTimers, hasRunningTimer, runningTimerCount, finishedTimerCount, ringingTimerCount,
    dismissRingingTimer, dismissAllRinging, toggleTimer, resetTimer, startCustomTimer, removeCustomTimer,
  } = useKitchenTimers(allTimerSteps);

  useConsumePendingTimer(initialTimer, startCustomTimer, onConsumeInitialTimer);

  const hasRunningTimerRef = useRef(false);
  hasRunningTimerRef.current = hasRunningTimer;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const requestClose = () => {
    const msg = getLeaveCookConfirmMsg(hasRunningTimerRef.current, prepUnsavedRef.current, 'exit Cook Mode');
    if (msg && !window.confirm(msg)) return;
    onCloseRef.current();
  };

  useEffect(() => {
    const prevFocused = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape' && !e.repeat) {
        if (activePanelRef.current) setActivePanel(null);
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

  useCookOverlayFocus(activePanel, dialogRef, chatDrawerRef, chatToggleBtnRef, kitchenToolsToggleBtnRef);

  const {
    scaled, scaledIngredients, scaledLocalPrepTasks, scaledLocalSteps, scaledCookbookSteps, scaledServingsLabel,
  } = useScaledCookData(data, localPrepTasks, localSteps, localCookbookSteps, scaleFactor);

  const effectivePrepTasks = useMemo(() => derivePrepTasks(scaledLocalPrepTasks, scaledIngredients), [scaledLocalPrepTasks, scaledIngredients]);
  const { hasBowls, groups: prepBowlGroups, ingredientBowls, bowlByLetter, taskToIngredientIds, ingredientToTaskIds } = useMemo(
    () => groupPrepTasksByBowl(effectivePrepTasks, scaledIngredients),
    [effectivePrepTasks, scaledIngredients]
  );
  const prepAsYouGoPlan = useMemo(() => buildPrepAsYouGoPlan(effectivePrepTasks, scaledLocalSteps), [effectivePrepTasks, scaledLocalSteps]);
  const groupedIngredients = useMemo(() => groupIngredients(scaledIngredients), [scaledIngredients]);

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

  const donePrepTasksCount = effectivePrepTasks.filter((p) => prepChecklist.prep[p.id]).length;
  const totalPrepChecklist = effectivePrepTasks.length + data.ingredients.length;
  const donePrepChecklist = donePrepTasksCount + data.ingredients.filter((i) => prepChecklist.ingredients[i.id]).length;
  const prepPercent = totalPrepChecklist > 0 ? Math.round((donePrepChecklist / totalPrepChecklist) * 100) : 100;

  const useCookbookProse = !miseEnPlaceEnabled && scaledCookbookSteps.length > 0;
  const activeSteps = useCookbookProse ? scaledCookbookSteps : scaledLocalSteps;
  const liveCookContext = buildLiveCookContext({
    stage, miseEnPlaceEnabled, useCookbookProse,
    donePrepChecklist, totalPrepChecklist,
    donePrepTasks: donePrepTasksCount, totalPrepTasks: effectivePrepTasks.length,
    activeSteps, allTimerSteps, customTimers, checkedSteps, timers,
  });
  const doneStepsCount = liveCookContext.done_steps_count;
  const cookChatStatusNote = appendScaleStatus(
    buildCookChatStatusNote(liveCookContext, { runningTimerCount, finishedTimerCount, ringingTimerCount }),
    scaled,
    scaleFactor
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

  const confirmAndLeaveForUpdate = (cb: (() => void)) => {
    const msg = getLeaveCookConfirmMsg(hasRunningTimerRef.current, prepUnsaved);
    if (msg && !window.confirm(msg)) return;
    cb();
  };

  const savePrepButton = renderSavePrepButton(Boolean(prepUnsaved && onSaveMiseEnPlace), savingPrep, () => void handleSavePrep());
  const chatDrawerOpen = Boolean(chat && showChatDrawer);
  const togglePanel = (target: 'chat' | 'tools') => setActivePanel((p) => (p === target ? null : target));
  const draftFromCookChat = wrapLeaveCookAction(chat?.onDraftFromChat, confirmAndLeaveForUpdate);
  const draftScaledFromCookMode = wrapLeaveCookAction(onDraftScaled, confirmAndLeaveForUpdate);
  const hiddenStepTimers = useMemo(() => {
    const visibleIds = miseEnPlaceEnabled && stage === 'prep' ? new Set<string>() : new Set(activeSteps.map((s) => s.id));
    return collectHiddenActiveStepTimers(localSteps, localCookbookSteps, visibleIds, timers);
  }, [miseEnPlaceEnabled, stage, activeSteps, localSteps, localCookbookSteps, timers]);

  return createPortal(
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`Prepare and Cook mode for ${recipeTitle}`} className="fixed inset-0 z-50 m-0 flex flex-col bg-cream outline-none">
      <div className="sr-only" role="status" aria-live="polite">{formatFinishedTimerAnnouncement(finishedTimerCount)}</div>

      <CookModeHeader
        recipeTitle={recipeTitle} versionNumber={versionNumber} scaleFactor={scaleFactor} scaledServingsLabel={scaledServingsLabel}
        stage={stage} onStageChange={onStageChange}
        miseEnPlaceEnabled={miseEnPlaceEnabled} onToggleMiseEnPlace={onToggleMiseEnPlace}
        useCookbookProse={useCookbookProse} wakeLockActive={wakeLockActive}
        ringingTimerCount={ringingTimerCount} runningTimerCount={runningTimerCount} finishedTimerCount={finishedTimerCount}
        onDismissAllRinging={dismissAllRinging} donePrepChecklist={donePrepChecklist} totalPrepChecklist={totalPrepChecklist}
        doneStepsCount={doneStepsCount} localStepsCount={localSteps.length} activeStepsCount={activeSteps.length}
        hasChat={Boolean(chat)} chatIsStreaming={Boolean(chat?.isStreaming)} chatMessageCount={chat?.messages.length ?? 0}
        showChatDrawer={showChatDrawer} chatToggleBtnRef={chatToggleBtnRef}
        onToggleChatDrawer={() => togglePanel('chat')}
        showKitchenTools={showKitchenTools}
        kitchenToolsToggleBtnRef={kitchenToolsToggleBtnRef}
        onToggleKitchenTools={() => togglePanel('tools')}
        onRequestClose={requestClose}
      />

      {renderKitchenToolsBar(
        showKitchenTools,
        data.ingredients,
        data.servings,
        scaleFactor,
        onScaleChange,
        draftScaledFromCookMode,
        () => setActivePanel(null)
      )}

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <main ref={mainRef} inert={chatDrawerOpen} className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
          <CustomTimersBar
            customTimers={customTimers}
            hiddenStepTimers={hiddenStepTimers}
            timers={timers}
            onToggleTimer={toggleTimer}
            onResetTimer={resetTimer}
            onDismissRingingTimer={dismissRingingTimer}
            onRemoveTimer={removeCustomTimer}
          />
          {miseEnPlaceEnabled && stage === 'prep' ? (
            <CookPrepStage
              scaleFactor={scaleFactor}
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
              scaleFactor={scaleFactor}
              ingredients={scaledIngredients} activeSteps={activeSteps} effectivePrepTasks={effectivePrepTasks}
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
            onStartTimer={(seconds, label) => { startCustomTimer(seconds, label); }}
            onClose={() => setActivePanel(null)}
            onDraftFromChat={draftFromCookChat}
          />
        )}
      </div>
    </div>,
    document.body
  );
}
