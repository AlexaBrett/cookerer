import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Modal } from '@mantine/core';
import { useModals } from '@mantine/modals';
import { Save } from 'lucide-react';
import type { TaskResult } from '../hooks/useAbortableTask';
import { useKitchenTimers, useScreenWakeLock } from '../hooks/useKitchenTimer';
import { useLatestRef } from '../hooks/useLatestRef';
import type { RecipeData } from '../types/recipe';
import { buildCookChatStatusNote, buildLiveCookContext, computeCookStepProgress } from '../utils/cookContext';
import { buildPrepAsYouGoPlanWithGroups, groupPrepTasksByBowl } from '../utils/prepBowls';
import { groupIngredients, type GeneratedPrepPayload } from '../utils/recipeHelpers';
import { formatScaleFactor, isScaled, scaleRecipeData, scaleServingsText } from '../utils/recipeScaler';
import { CookChatDrawer, type CookModeChatProps } from './cook/CookChatDrawer';
import { CookModeHeader } from './cook/CookModeHeader';
import { CookPrepStage } from './cook/CookPrepStage';
import { CookStepsStage } from './cook/CookStepsStage';
import { CustomTimersBar } from './cook/CustomTimersBar';
import { KitchenToolsPanel } from './cook/KitchenToolsPanel';
import {
  collectHiddenActiveStepTimers,
  derivePrepTasks,
  useConsumePendingTimer,
  useCookChecklist,
  useCookLeaveConfirm,
  useCookPrepState,
  type PendingKitchenTimer,
} from './cook/useCookSession';
import { ParityWarningBanner } from './ui';

export type { CookModeChatProps, PendingKitchenTimer };
export type CookStage = 'prep' | 'cook';

interface CookModeViewProps {
  recipeTitle: string;
  versionNumber: number;
  data: RecipeData;
  scaleFactor: number;
  onScaleChange: (factor: number) => void;
  onDraftScaled?: (instruction: string) => void;
  stage: CookStage;
  onStageChange: (nextStage: CookStage) => void;
  miseEnPlaceEnabled: boolean;
  onToggleMiseEnPlace: (enabled: boolean) => void;
  generatingPrep?: boolean;
  onGenerateMiseEnPlace?: () => Promise<TaskResult<GeneratedPrepPayload>>;
  onSaveMiseEnPlace?: (payload: GeneratedPrepPayload) => Promise<void>;
  chat?: CookModeChatProps;
  initialTimer?: PendingKitchenTimer | null;
  onConsumeInitialTimer?: () => void;
  onClose: () => void;
}

function formatFinishedTimerAnnouncement(count: number): string {
  return count > 0 ? `${count} cooking timer${count === 1 ? '' : 's'} finished.` : '';
}

function buildStatusNoteForHeader(opts: {
  stage: CookStage;
  miseEnPlaceEnabled: boolean;
  useCookbookProse: boolean;
  donePrepChecklist: number;
  totalPrepChecklist: number;
  donePrepTasksCount: number;
  totalPrepTasksCount: number;
  currentStepNumber: number | null;
  totalStepsCount: number;
  runningTimerCount: number;
  finishedTimerCount: number;
  ringingTimerCount: number;
  scaled: boolean;
  scaleFactor: number;
}): string {
  const effectiveStage: CookStage = opts.miseEnPlaceEnabled ? opts.stage : 'cook';
  const [donePrep, totalPrep] = opts.miseEnPlaceEnabled
    ? [opts.donePrepChecklist, opts.totalPrepChecklist]
    : opts.useCookbookProse
      ? [0, 0]
      : [opts.donePrepTasksCount, opts.totalPrepTasksCount];
  const base = buildCookChatStatusNote(
    {
      stage: effectiveStage,
      done_prep_count: donePrep,
      total_prep_count: totalPrep,
      current_step_number: effectiveStage === 'cook' ? opts.currentStepNumber : null,
      total_steps_count: opts.totalStepsCount,
    },
    {
      runningTimerCount: opts.runningTimerCount,
      finishedTimerCount: opts.finishedTimerCount,
      ringingTimerCount: opts.ringingTimerCount,
    }
  );
  return opts.scaled ? `${base} · Scaled ${formatScaleFactor(opts.scaleFactor)}` : base;
}

function renderSavePrepButton(visible: boolean, saving: boolean, generating: boolean, onSave: () => void) {
  if (!visible) return null;
  return (
    <Button color="sage" size="compact-xs" onClick={onSave} disabled={saving || generating} aria-busy={saving || undefined} leftSection={<Save className="h-3.5 w-3.5" />}>
      {saving ? 'Saving...' : 'Save to recipe'}
    </Button>
  );
}

export function CookModeView({
  recipeTitle, versionNumber, data, scaleFactor, onScaleChange, onDraftScaled, stage, onStageChange, miseEnPlaceEnabled, onToggleMiseEnPlace,
  generatingPrep = false, onGenerateMiseEnPlace, onSaveMiseEnPlace, chat, initialTimer, onConsumeInitialTimer, onClose,
}: CookModeViewProps) {
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>({});
  const [activePanel, setActivePanel] = useState<'chat' | 'tools' | null>(null);
  const [returnFocusEl] = useState<HTMLElement | null>(() => {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    return active instanceof HTMLElement && active !== document.body ? active : null;
  });
  const mainRef = useRef<HTMLDivElement | null>(null);
  const hasOpenModal = useModals().modals.length > 0;

  useEffect(() => () => {
    if (!returnFocusEl) return;
    queueMicrotask(() => {
      if (returnFocusEl.isConnected && (!document.activeElement || document.activeElement === document.body)) {
        returnFocusEl.focus({ preventScroll: true });
      }
    });
  }, [returnFocusEl]);

  const {
    localPrepTasks, localSteps, localCookbookSteps, prepUnsaved, savingPrep, prepError,
    prepParityWarning, dismissParityWarning, handleGeneratePrep, handleSavePrep,
  } = useCookPrepState(data, chat?.activeVersionId ?? String(versionNumber), onGenerateMiseEnPlace, onSaveMiseEnPlace);

  useEffect(() => { if (mainRef.current) mainRef.current.scrollTop = 0; }, [stage]);

  const allTimerSteps = useMemo(() => [...localSteps, ...localCookbookSteps], [localSteps, localCookbookSteps]);
  const wakeLockActive = useScreenWakeLock();
  const {
    timers, customTimers, hasRunningTimer, runningTimerCount, finishedTimerCount, ringingTimerCount,
    dismissRingingTimer, dismissAllRinging, toggleTimer, resetTimer, startCustomTimer, removeCustomTimer,
  } = useKitchenTimers(allTimerSteps);

  useConsumePendingTimer(initialTimer, startCustomTimer, onConsumeInitialTimer);
  const { requestClose, wrapLeave } = useCookLeaveConfirm(hasRunningTimer, prepUnsaved, onClose);

  const scaled = isScaled(scaleFactor);
  const scaledData = useMemo(
    () => scaleRecipeData({ ...data, prep_tasks: localPrepTasks, steps: localSteps, cookbook_steps: localCookbookSteps }, scaleFactor),
    [data, localPrepTasks, localSteps, localCookbookSteps, scaleFactor]
  );
  const scaledServingsLabel = useMemo(
    () => (scaled && data.servings ? scaleServingsText(data.servings, scaleFactor) : ''),
    [data.servings, scaled, scaleFactor]
  );

  const effectivePrepTasks = useMemo(() => derivePrepTasks(scaledData.prep_tasks, scaledData.ingredients), [scaledData.prep_tasks, scaledData.ingredients]);
  const { hasBowls, groups: prepBowlGroups, ingredientBowls, bowlByLetter, taskToIngredientIds, ingredientToTaskIds } = useMemo(
    () => groupPrepTasksByBowl(effectivePrepTasks, scaledData.ingredients),
    [effectivePrepTasks, scaledData.ingredients]
  );
  const prepAsYouGoPlan = useMemo(
    () => buildPrepAsYouGoPlanWithGroups(effectivePrepTasks, scaledData.steps, hasBowls, prepBowlGroups),
    [effectivePrepTasks, scaledData.steps, hasBowls, prepBowlGroups]
  );
  const groupedIngredients = useMemo(() => groupIngredients(scaledData.ingredients), [scaledData.ingredients]);

  const {
    checklist: prepChecklist, togglePrepTask, toggleBowlTasks, toggleIngredient, resetPrepChecks,
    donePrepTasksCount, totalPrepChecklist, donePrepChecklist, prepPercent,
  } = useCookChecklist(effectivePrepTasks, data.ingredients, taskToIngredientIds, ingredientToTaskIds);

  const onGeneratePrep = async () => {
    if (await handleGeneratePrep()) resetPrepChecks();
  };

  const scaledCookbookSteps = scaledData.cookbook_steps ?? [];
  const useCookbookProse = !miseEnPlaceEnabled && scaledCookbookSteps.length > 0;
  const activeSteps = useCookbookProse ? scaledCookbookSteps : scaledData.steps;
  const { doneStepsCount, currentStepNumber } = useMemo(
    () => computeCookStepProgress(activeSteps, checkedSteps),
    [activeSteps, checkedSteps]
  );
  const cookChatStatusNote = useMemo(
    () => buildStatusNoteForHeader({
      stage, miseEnPlaceEnabled, useCookbookProse, donePrepChecklist, totalPrepChecklist,
      donePrepTasksCount, totalPrepTasksCount: effectivePrepTasks.length,
      currentStepNumber, totalStepsCount: activeSteps.length,
      runningTimerCount, finishedTimerCount, ringingTimerCount, scaled, scaleFactor,
    }),
    [
      stage, miseEnPlaceEnabled, useCookbookProse, donePrepChecklist, totalPrepChecklist,
      donePrepTasksCount, effectivePrepTasks.length, currentStepNumber, activeSteps.length,
      runningTimerCount, finishedTimerCount, ringingTimerCount, scaled, scaleFactor,
    ]
  );

  const liveContextInputsRef = useLatestRef({
    stage, miseEnPlaceEnabled, useCookbookProse,
    donePrepChecklist, totalPrepChecklist,
    donePrepTasks: donePrepTasksCount, totalPrepTasks: effectivePrepTasks.length,
    activeSteps, allTimerSteps, customTimers, checkedSteps, timers,
  });
  const chatOnSendRef = useLatestRef(chat?.onSend);

  const showChatDrawer = activePanel === 'chat';
  const showKitchenTools = activePanel === 'tools';
  const chatDrawerOpen = Boolean(chat && showChatDrawer);
  const modalActive = !chatDrawerOpen && !hasOpenModal;
  const showPrepStage = miseEnPlaceEnabled && stage === 'prep';
  const toggleChatPanel = useCallback(() => setActivePanel((p) => (p === 'chat' ? null : 'chat')), []);
  const toggleToolsPanel = useCallback(() => setActivePanel((p) => (p === 'tools' ? null : 'tools')), []);
  const closePanel = useCallback(() => setActivePanel(null), []);
  const handleToggleStep = useCallback((stepId: string) => setCheckedSteps((prev) => ({ ...prev, [stepId]: !prev[stepId] })), []);
  const handleRequestClose = useCallback(() => { void requestClose(); }, [requestClose]);
  const handleSendChat = useCallback(
    (message: string) => {
      const send = chatOnSendRef.current;
      return send ? send(message, buildLiveCookContext(liveContextInputsRef.current)) : Promise.resolve();
    },
    [chatOnSendRef, liveContextInputsRef]
  );
  const handleDraftFromChat = useMemo(() => wrapLeave(chat?.onDraftFromChat), [wrapLeave, chat?.onDraftFromChat]);
  const handleDraftScaled = useMemo(() => wrapLeave(onDraftScaled), [wrapLeave, onDraftScaled]);

  const headerRecipe = useMemo(
    () => ({ title: recipeTitle, versionNumber, scaleFactor, scaledServingsLabel }),
    [recipeTitle, versionNumber, scaleFactor, scaledServingsLabel]
  );
  const headerViewMode = useMemo(
    () => ({ stage, onStageChange, miseEnPlaceEnabled, onToggleMiseEnPlace, useCookbookProse, wakeLockActive }),
    [stage, onStageChange, miseEnPlaceEnabled, onToggleMiseEnPlace, useCookbookProse, wakeLockActive]
  );
  const headerTimers = useMemo(
    () => ({ ringingCount: ringingTimerCount, runningCount: runningTimerCount, finishedCount: finishedTimerCount, onDismissAllRinging: dismissAllRinging }),
    [ringingTimerCount, runningTimerCount, finishedTimerCount, dismissAllRinging]
  );
  const headerProgress = useMemo(
    () => ({ donePrep: donePrepChecklist, totalPrep: totalPrepChecklist, doneSteps: doneStepsCount, activeSteps: activeSteps.length }),
    [donePrepChecklist, totalPrepChecklist, doneStepsCount, activeSteps.length]
  );
  const chatEnabled = Boolean(chat);
  const chatIsStreaming = Boolean(chat?.isStreaming);
  const chatMessageCount = chat?.messages.length ?? 0;
  const headerChatDrawer = useMemo(
    () => ({ enabled: chatEnabled, isStreaming: chatIsStreaming, messageCount: chatMessageCount, open: showChatDrawer, onToggle: toggleChatPanel }),
    [chatEnabled, chatIsStreaming, chatMessageCount, showChatDrawer, toggleChatPanel]
  );
  const headerKitchenTools = useMemo(
    () => ({ open: showKitchenTools, onToggle: toggleToolsPanel }),
    [showKitchenTools, toggleToolsPanel]
  );

  const savePrepButton = renderSavePrepButton(Boolean(prepUnsaved && onSaveMiseEnPlace), savingPrep, generatingPrep, () => void handleSavePrep());

  const hiddenStepTimers = useMemo(() => {
    const visibleIds = showPrepStage ? new Set<string>() : new Set(activeSteps.map((s) => s.id));
    return collectHiddenActiveStepTimers(localSteps, localCookbookSteps, visibleIds, timers);
  }, [showPrepStage, activeSteps, localSteps, localCookbookSteps, timers]);

  const handleModalClose = () => {
    if (showKitchenTools) setActivePanel(null);
    else void requestClose();
  };

  const timerAnnouncement = formatFinishedTimerAnnouncement(finishedTimerCount);

  return (
    <>
      <Modal.Root
        opened
        fullScreen
        closeOnClickOutside={false}
        closeOnEscape={modalActive}
        trapFocus={modalActive}
        zIndex={150}
        onClose={handleModalClose}
        classNames={{ content: 'flex flex-col bg-cream', body: 'flex min-h-0 flex-1 flex-col p-0' }}
      >
        <Modal.Overlay />
        <Modal.Content radius={0} aria-label={`Prepare and Cook mode for ${recipeTitle}`}>
          <Modal.Body>
            <div className="sr-only" role="status" aria-live="polite">{timerAnnouncement}</div>

            <CookModeHeader
              recipe={headerRecipe}
              viewMode={headerViewMode}
              timers={headerTimers}
              progress={headerProgress}
              chatDrawer={headerChatDrawer}
              kitchenTools={headerKitchenTools}
              onRequestClose={handleRequestClose}
            />

        {showKitchenTools && (
          <div className="shrink-0 max-h-[45vh] overflow-y-auto border-b border-border-warm bg-cream/95 px-4 py-3 shadow-xs sm:px-8">
            <div className="mx-auto max-w-3xl">
              <KitchenToolsPanel
                ingredients={data.ingredients}
                servings={data.servings}
                scaleFactor={scaleFactor}
                onScaleChange={onScaleChange}
                onDraftScaled={handleDraftScaled}
                onClose={closePanel}
              />
            </div>
          </div>
        )}

        <div ref={mainRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8">
          <CustomTimersBar
            customTimers={customTimers}
            hiddenStepTimers={hiddenStepTimers}
            timers={timers}
            onToggleTimer={toggleTimer}
            onResetTimer={resetTimer}
            onDismissRingingTimer={dismissRingingTimer}
            onRemoveTimer={removeCustomTimer}
          />
          <ParityWarningBanner
            notes={prepParityWarning}
            onDismiss={dismissParityWarning}
            heading="Generated prep views with parity warnings — please double-check:"
            className="mx-auto mb-4 max-w-4xl"
          />
          {showPrepStage ? (
            <CookPrepStage
              scaleFactor={scaleFactor}
              prepPercent={prepPercent} prepError={prepError} savePrepButton={savePrepButton}
              canGeneratePrep={Boolean(onGenerateMiseEnPlace && localPrepTasks.length === 0)}
              generatingPrep={generatingPrep} savingPrep={savingPrep} onGeneratePrep={() => void onGeneratePrep()}
              effectivePrepTasks={effectivePrepTasks} prepBowlGroups={prepBowlGroups} hasBowls={hasBowls}
              checkedPrep={prepChecklist.prep} checkedIngredients={prepChecklist.ingredients}
              groupedIngredients={groupedIngredients} ingredientBowls={ingredientBowls}
              onTogglePrepTask={togglePrepTask} onToggleBowlTasks={toggleBowlTasks}
              onToggleIngredient={toggleIngredient} onStartCookSteps={() => onStageChange('cook')}
            />
          ) : (
            <CookStepsStage
              scaleFactor={scaleFactor}
              ingredients={scaledData.ingredients} activeSteps={activeSteps} effectivePrepTasks={effectivePrepTasks}
              miseEnPlaceEnabled={miseEnPlaceEnabled} useCookbookProse={useCookbookProse}
              modeSyncStale={data.mode_sync_stale} prepUnsaved={prepUnsaved} prepError={prepError}
              hasParityWarning={Boolean(prepParityWarning?.length)}
              savePrepButton={savePrepButton} canGeneratePrep={Boolean(onGenerateMiseEnPlace)}
              generatingPrep={generatingPrep} savingPrep={savingPrep} onGeneratePrep={() => void onGeneratePrep()}
              prepAsYouGoPlan={prepAsYouGoPlan} ingredientBowls={ingredientBowls} bowlByLetter={bowlByLetter}
              checkedPrep={prepChecklist.prep} checkedSteps={checkedSteps} timers={timers}
              onTogglePrepTask={togglePrepTask}
              onToggleStep={handleToggleStep}
              onToggleTimer={toggleTimer} onResetTimer={resetTimer} onDismissRingingTimer={dismissRingingTimer}
            />
          )}
            </div>
          </Modal.Body>
        </Modal.Content>
      </Modal.Root>

      {chat && (
        <CookChatDrawer
          chat={chat}
          opened={chatDrawerOpen}
          modalOpen={hasOpenModal}
          contextStatusNote={cookChatStatusNote}
          onSend={handleSendChat}
          onStartTimer={startCustomTimer}
          onClose={closePanel}
          onDraftFromChat={handleDraftFromChat}
        />
      )}
    </>
  );
}
