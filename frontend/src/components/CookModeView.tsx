import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Modal } from '@mantine/core';
import { useModals } from '@mantine/modals';
import { Save } from 'lucide-react';
import { useKitchenTimers, useScreenWakeLock } from '../hooks/useKitchenTimer';
import type { RecipeData } from '../types/recipe';
import { buildCookChatStatusNote, buildLiveCookContext } from '../utils/cookContext';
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
  onGenerateMiseEnPlace?: () => Promise<GeneratedPrepPayload | null>;
  onSaveMiseEnPlace?: (payload: GeneratedPrepPayload) => Promise<void>;
  chat?: CookModeChatProps;
  initialTimer?: PendingKitchenTimer | null;
  onConsumeInitialTimer?: () => void;
  onClose: () => void;
}

function formatFinishedTimerAnnouncement(count: number): string {
  return count > 0 ? `${count} cooking timer${count === 1 ? '' : 's'} finished.` : '';
}

function renderSavePrepButton(visible: boolean, saving: boolean, generating: boolean, onSave: () => void) {
  if (!visible) return null;
  return (
    <Button color="sage" size="compact-xs" onClick={onSave} disabled={saving || generating} leftSection={<Save className="h-3.5 w-3.5" />}>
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
  const mainRef = useRef<HTMLDivElement | null>(null);
  const hasOpenModal = useModals().modals.length > 0;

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
  const liveCookContext = buildLiveCookContext({
    stage, miseEnPlaceEnabled, useCookbookProse,
    donePrepChecklist, totalPrepChecklist,
    donePrepTasks: donePrepTasksCount, totalPrepTasks: effectivePrepTasks.length,
    activeSteps, allTimerSteps, customTimers, checkedSteps, timers,
  });
  const baseStatusNote = buildCookChatStatusNote(liveCookContext, { runningTimerCount, finishedTimerCount, ringingTimerCount });
  const cookChatStatusNote = scaled ? `${baseStatusNote} · Scaled ${formatScaleFactor(scaleFactor)}` : baseStatusNote;

  const showChatDrawer = activePanel === 'chat';
  const showKitchenTools = activePanel === 'tools';
  const chatDrawerOpen = Boolean(chat && showChatDrawer);
  const modalActive = !chatDrawerOpen && !hasOpenModal;
  const showPrepStage = miseEnPlaceEnabled && stage === 'prep';
  const togglePanel = (target: 'chat' | 'tools') => setActivePanel((p) => (p === target ? null : target));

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
      >
        <Modal.Overlay />
        <Modal.Content radius={0} aria-label={`Prepare and Cook mode for ${recipeTitle}`} className="flex flex-col bg-cream">
          <Modal.Body className="flex min-h-0 flex-1 flex-col p-0">
            <div className="sr-only" role="status" aria-live="polite">{timerAnnouncement}</div>

            <CookModeHeader
              recipe={{ title: recipeTitle, versionNumber, scaleFactor, scaledServingsLabel }}
              viewMode={{ stage, onStageChange, miseEnPlaceEnabled, onToggleMiseEnPlace, useCookbookProse, wakeLockActive }}
              timers={{ ringingCount: ringingTimerCount, runningCount: runningTimerCount, finishedCount: finishedTimerCount, onDismissAllRinging: dismissAllRinging }}
              progress={{ donePrep: donePrepChecklist, totalPrep: totalPrepChecklist, doneSteps: liveCookContext.done_steps_count, activeSteps: activeSteps.length }}
              chatDrawer={{ enabled: Boolean(chat), isStreaming: Boolean(chat?.isStreaming), messageCount: chat?.messages.length ?? 0, open: showChatDrawer, onToggle: () => togglePanel('chat') }}
              kitchenTools={{ open: showKitchenTools, onToggle: () => togglePanel('tools') }}
              onRequestClose={() => void requestClose()}
            />

        {showKitchenTools && (
          <div className="shrink-0 max-h-[45vh] overflow-y-auto border-b border-border-warm bg-cream/95 px-4 py-3 shadow-xs sm:px-8">
            <div className="mx-auto max-w-3xl">
              <KitchenToolsPanel
                ingredients={data.ingredients}
                servings={data.servings}
                scaleFactor={scaleFactor}
                onScaleChange={onScaleChange}
                onDraftScaled={wrapLeave(onDraftScaled)}
                onClose={() => setActivePanel(null)}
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
              onToggleStep={(stepId) => setCheckedSteps((prev) => ({ ...prev, [stepId]: !prev[stepId] }))}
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
          onSend={(message) => chat.onSend(message, liveCookContext)}
          onStartTimer={(seconds, label) => { startCustomTimer(seconds, label); }}
          onClose={() => setActivePanel(null)}
          onDraftFromChat={wrapLeave(chat.onDraftFromChat)}
        />
      )}
    </>
  );
}
