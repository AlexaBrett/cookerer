import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Alert, Skeleton } from '@mantine/core';
import { CookModeView, type PendingKitchenTimer } from '../components/CookModeView';
import { RecipeCompareCard } from '../components/recipe/RecipeCompareCard';
import { RecipeDetailLeftColumn } from '../components/recipe/RecipeDetailLeftColumn';
import { RecipeHeader } from '../components/recipe/RecipeHeader';
import { RecipeSidebar, type RecipeSidebarTab } from '../components/recipe/RecipeSidebar';
import {
  orderComparePair, readNavState, resolveRecipeError, useRecipeDetailDerived, useRecipeQueries,
} from '../components/recipe/useRecipeDetailData';
import { confirmAction, ParityWarningBanner } from '../components/ui';
import { useCookModeNavigation } from '../hooks/useCookModeNavigation';
import { unlockKitchenAudio } from '../hooks/useKitchenTimer';
import { useLatestRef } from '../hooks/useLatestRef';
import { useRecipeDetailActions } from '../hooks/useRecipeDetailActions';
import { useStreamingChat } from '../hooks/useStreamingChat';
import type { VersionSummaryOut } from '../types/recipe';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';
import { useSetRecipeHeaderActions } from '../utils/recipeHeaderContext';
import { errMsg } from '../utils/recipeHelpers';
import { clampScaleFactor, formatScaleFactor, isScaled } from '../utils/recipeScaler';

function resolveChatError(chatError: string | null, queryError: unknown, hasMessages: boolean): string | null {
  return chatError ?? (queryError && !hasMessages ? errMsg(queryError, 'Failed to load chat history.') : null);
}

function RecipeDetailFallback({ loading, error }: { loading: boolean; error: string | null }) {
  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton height={40} width={256} radius="md" />
        <Skeleton height={384} radius="lg" />
      </div>
    );
  }
  return (
    <Alert color="red" role="alert" p="lg">
      <p className="font-medium">{error || 'Recipe not found.'}</p>
      <Link to="/" className="mt-3 inline-block text-sm underline">Back to Cookbook</Link>
    </Alert>
  );
}

function RecipeDetailContent({ id }: { id: string | undefined }) {
  const navigate = useNavigate();
  const location = useLocation();
  const setRecipeHeaderActions = useSetRecipeHeaderActions();
  const chat = useStreamingChat();

  const initialNav = readNavState(location.state);
  const [viewedVersionId, setViewedVersionId] = useState<string | undefined>(initialNav.versionId);
  const [actionError, setActionError] = useState<string | null>(null);
  const [parityWarning, setParityWarning] = useState<string[] | null>(initialNav.parityWarning);
  const [rightTab, setRightTab] = useState<RecipeSidebarTab>('chat');
  const [showInlineDiff, setShowInlineDiff] = useState(initialNav.showDiff);
  const [showRawSource, setShowRawSource] = useState(false);
  const [miseEnPlaceEnabled, setMiseEnPlaceEnabled] = useMiseEnPlacePreference();
  const [comparePair, setComparePair] = useState<{ fromId: string; toId: string } | null>(null);
  const [scaleFactor, setScaleFactorRaw] = useState(1);
  const [pendingTimer, setPendingTimer] = useState<PendingKitchenTimer | null>(null);
  const pendingTimerSeqRef = useRef(0);
  const compareContainerRef = useRef<HTMLDivElement | null>(null);

  const setScaleFactor = useCallback((factor: number) => setScaleFactorRaw(clampScaleFactor(factor)), []);
  const resetScale = useCallback(() => setScaleFactorRaw(1), []);

  const { recipeQuery, chatQuery, compareQuery } = useRecipeQueries(id, viewedVersionId, comparePair);
  const detail = recipeQuery.data ?? null;
  const activeVer = detail?.active_version;

  const actions = useRecipeDetailActions({
    id, detail, viewedVersionId, scaleFactor, chat,
    setViewedVersionId, setActionError, setParityWarning, setShowInlineDiff, setComparePair,
    onResetScale: resetScale,
    onDeletedRecipe: () => navigate('/'),
  });
  const deleteVersionPendingRef = useLatestRef(actions.deleteVersionMutation.isPending);
  const deleteRecipePendingRef = useLatestRef(actions.deleteRecipeMutation.isPending);

  const handleBeforeCookClose = useCallback(() => {
    actions.abortPrep();
    setPendingTimer(null);
  }, [actions.abortPrep]);

  const { cookStage, openCookMode, toggleMiseEnPlace, changeCookStage, closeCookMode } =
    useCookModeNavigation(miseEnPlaceEnabled, setMiseEnPlaceEnabled, handleBeforeCookClose);

  useEffect(() => {
    if (!chatQuery.data) return;
    chat.setContextSummary(chatQuery.data.context_summary);
    if (!chat.isStreamingRef.current) chat.setMessages(chatQuery.data.messages);
  }, [chatQuery.data, chatQuery.dataUpdatedAt, chat.setContextSummary, chat.setMessages, chat.isStreamingRef]);

  useEffect(() => {
    const rawState = location.state && typeof location.state === 'object' ? (location.state as Record<string, unknown>) : null;
    if (!rawState || (!('versionId' in rawState) && !('showDiff' in rawState) && !('parityWarning' in rawState))) return;
    const { versionId: _v, showDiff: _d, parityWarning: _p, ...rest } = rawState;
    navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: true,
      state: Object.keys(rest).length > 0 ? rest : null,
    });
  }, [location.state, location.pathname, location.search, location.hash, navigate]);

  const activeVerId = activeVer?.id;
  const handleConsumeInitialTimer = useCallback(() => setPendingTimer(null), []);

  const openUpdatePage = useCallback((draftSource?: 'chat' | 'notes' | 'scale', draftInstruction?: string) => {
    if (!id) return;
    const params = new URLSearchParams();
    const targetVersionId = viewedVersionId ?? activeVerId;
    if (targetVersionId) params.set('base', targetVersionId);
    if (draftSource) params.set('draft', draftSource);
    const qs = params.toString();
    const trimmed = draftInstruction?.trim();
    navigate(`/recipes/${encodeURIComponent(id)}/update${qs ? `?${qs}` : ''}`, {
      state: trimmed ? { draftInstruction: trimmed } : undefined,
    });
  }, [id, viewedVersionId, activeVerId, navigate]);

  const handleDraftFromChat = useCallback((instruction?: string) => openUpdatePage('chat', instruction), [openUpdatePage]);
  const handleSaveNoteFromChat = useCallback(
    (content: string) => (activeVerId ? actions.addNote({ version_id: activeVerId, content }) : Promise.resolve()),
    [actions.addNote, activeVerId]
  );
  const handleStartTimerFromDetailChat = useCallback((seconds: number, label: string) => {
    unlockKitchenAudio();
    if (openCookMode('cook')) setPendingTimer({ id: ++pendingTimerSeqRef.current, seconds, label });
  }, [openCookMode]);

  const handleSelectVersion = (versionId: string) => {
    actions.abortInFlightRecipeTasks();
    setActionError(null);
    setParityWarning(null);
    setPendingTimer(null);
    resetScale();
    setViewedVersionId(versionId);
  };

  const handleOpenCompare = (fromId: string, toId: string) => {
    setComparePair({ fromId, toId });
    window.requestAnimationFrame(() => compareContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const handleDeleteVersion = async (ver: VersionSummaryOut) => {
    if (!id || deleteVersionPendingRef.current) return;
    const notesWarn = ver.notes_count > 0
      ? ` This will also delete ${ver.notes_count} cook note${ver.notes_count === 1 ? '' : 's'} attached to this version.` : '';
    const ok = await confirmAction({
      title: `Delete v${ver.version_number}?`,
      message: `Delete v${ver.version_number}${ver.label ? ` (${ver.label})` : ''}?${notesWarn}`,
      confirmLabel: 'Delete version',
      tone: 'danger',
    });
    if (!ok || deleteVersionPendingRef.current) return;
    setActionError(null);
    actions.deleteVersionMutation.mutate({ targetId: id, ver });
  };

  const handleDeleteRecipe = async () => {
    if (!id || !detail || deleteRecipePendingRef.current) return;
    const ok = await confirmAction({
      title: 'Delete recipe?',
      message: `Delete "${detail.title}" and all its versions & notes?`,
      confirmLabel: 'Delete recipe',
      tone: 'danger',
    });
    if (!ok || deleteRecipePendingRef.current) return;
    actions.deleteRecipeMutation.mutate(id);
  };

  const loading = recipeQuery.isPending;
  const error = resolveRecipeError(actionError, recipeQuery.error, Boolean(comparePair), compareQuery.error);

  useEffect(() => {
    setRecipeHeaderActions(!loading && detail && activeVer ? { onStartCooking: () => openCookMode() } : null);
    return () => setRecipeHeaderActions(null);
  }, [loading, detail, activeVer, openCookMode, setRecipeHeaderActions]);

  const {
    scaledData, groupedIngredients, prepBowlData, prepAsYouGoPlan, upfrontInlineGroups,
    nextVersionNumber, latestVersionCreatedAt, parentVer, safeSourceUrl, savedNoteContents,
  } = useRecipeDetailDerived(detail, activeVer, scaleFactor);

  if (loading || !detail || !activeVer || !scaledData) {
    return <RecipeDetailFallback loading={loading} error={error} />;
  }

  const data = activeVer.data;
  const hasCookbookSteps = (data.cookbook_steps?.length ?? 0) > 0;
  const useCookbookProse = !miseEnPlaceEnabled && hasCookbookSteps;
  const scaleStatusNote = isScaled(scaleFactor) ? `Scaled ${formatScaleFactor(scaleFactor)}` : undefined;

  const sharedChatProps = {
    messages: chat.messages,
    contextSummary: chat.contextSummary,
    streamingText: chat.streamingText,
    streamingThought: chat.streamingThought,
    streamingStatus: chat.streamingStatus,
    thoughtsByMessageId: chat.thoughtsByMessageId,
    isStreaming: chat.isStreaming,
    inputDisabled: actions.clearingChat,
    error: resolveChatError(chat.error, chatQuery.error, chat.messages.length > 0),
    onSend: actions.handleSendChat,
    onStop: chat.abort,
    onClear: actions.handleClearChat,
    onDraftFromChat: handleDraftFromChat,
    onSaveNote: handleSaveNoteFromChat,
    savedNoteContents,
    activeVersionNumber: activeVer.version_number,
    draftSuggestionTitle: `Suggested update for v${nextVersionNumber}`,
    draftSuggestionActionLabel: `Open Update Screen & Draft v${nextVersionNumber}`,
    activeVersionId: activeVer.id,
    latestVersionCreatedAt,
  };

  return (
    <>
      {cookStage && (
        <CookModeView
          recipeTitle={data.title}
          versionNumber={activeVer.version_number}
          data={data}
          scaleFactor={scaleFactor}
          onScaleChange={setScaleFactor}
          onDraftScaled={(instruction) => openUpdatePage('scale', instruction)}
          stage={cookStage}
          onStageChange={changeCookStage}
          miseEnPlaceEnabled={miseEnPlaceEnabled}
          onToggleMiseEnPlace={toggleMiseEnPlace}
          generatingPrep={actions.generatingPrep}
          onGenerateMiseEnPlace={actions.handleGenerateMiseEnPlaceForCookMode}
          onSaveMiseEnPlace={actions.handleSaveMiseEnPlaceTasks}
          chat={sharedChatProps}
          initialTimer={pendingTimer}
          onConsumeInitialTimer={handleConsumeInitialTimer}
          onClose={closeCookMode}
        />
      )}

      <div className="space-y-6">
        <RecipeHeader
          detail={detail}
          activeVer={activeVer}
          miseEnPlaceEnabled={miseEnPlaceEnabled}
          hasCookbookSteps={hasCookbookSteps}
          showInlineDiff={showInlineDiff}
          deletingRecipe={actions.deleteRecipeMutation.isPending}
          onSelectVersion={handleSelectVersion}
          onOpenCookMode={() => openCookMode()}
          onOpenUpdatePage={() => openUpdatePage()}
          onToggleInlineDiff={() => setShowInlineDiff((v) => !v)}
          onOpenCompare={handleOpenCompare}
          onDeleteRecipe={() => void handleDeleteRecipe()}
        />

        {error && <Alert color="red" role="alert">{error}</Alert>}
        <ParityWarningBanner notes={parityWarning} onDismiss={() => setParityWarning(null)} />

        {comparePair && (
          <RecipeCompareCard
            containerRef={compareContainerRef}
            versions={detail.versions}
            fromId={comparePair.fromId}
            toId={comparePair.toId}
            isFetching={compareQuery.isFetching}
            data={compareQuery.data}
            onChangePair={handleOpenCompare}
            onClose={() => setComparePair(null)}
          />
        )}

        <div className="grid gap-6 lg:grid-cols-12">
          <RecipeDetailLeftColumn
            detail={detail}
            activeVer={activeVer}
            parentVer={parentVer}
            safeSourceUrl={safeSourceUrl}
            derived={{ scaledData, groupedIngredients, prepBowlData, prepAsYouGoPlan, upfrontInlineGroups }}
            scale={{ factor: scaleFactor, onChange: setScaleFactor, onDraft: (instruction) => openUpdatePage('scale', instruction) }}
            view={{ miseEnPlaceEnabled, useCookbookProse, showInlineDiff, showRawSource, onToggleRawSource: () => setShowRawSource((v) => !v) }}
            actions={{
              thumbAction: actions.thumbAction,
              generatingPrep: actions.generatingPrep,
              syncingModes: actions.syncingModes,
              onSetActionError: setActionError,
              onUploadPhoto: (file) => void actions.uploadThumbnail(file),
              onFetchSourcePhoto: () => void actions.fetchSourceThumbnail(),
              onFetchUrlPhoto: (url) => void actions.fetchUrlThumbnail(url),
              onRemovePhoto: () => void actions.removeThumbnail(),
              onAbortThumbnail: actions.abortThumbnail,
              onGeneratePrep: () => void actions.handleGenerateAndSaveMiseEnPlace(),
              onSyncStaleMode: (src) => void actions.handleSyncStaleMode(src),
              onOpenCookMode: () => openCookMode(),
            }}
          />

          <RecipeSidebar
            activeTab={rightTab}
            onTabChange={setRightTab}
            detail={detail}
            activeVer={activeVer}
            nextVersionNumber={nextVersionNumber}
            chatProps={{ ...sharedChatProps, contextStatusNote: scaleStatusNote, onStartTimer: handleStartTimerFromDetailChat }}
            deletingVersionId={actions.deleteVersionMutation.isPending ? (actions.deleteVersionMutation.variables?.ver.id ?? null) : null}
            activatingVersion={actions.activateVersionMutation.isPending}
            onAddNote={actions.addNote}
            onDeleteNote={actions.deleteNote}
            onDraftFromNotes={() => openUpdatePage('notes')}
            onSelectVersion={handleSelectVersion}
            onActivateVersion={(versionId) => {
              if (!id || actions.activateVersionMutation.isPending) return;
              actions.abortInFlightRecipeTasks();
              setActionError(null);
              setParityWarning(null);
              actions.activateVersionMutation.mutate({ targetId: id, versionId });
            }}
            onDeleteVersion={(ver) => void handleDeleteVersion(ver)}
            onCompareVersions={(aId, bId) => {
              const [fromId, toId] = orderComparePair(detail.versions, aId, bId);
              handleOpenCompare(fromId, toId);
            }}
          />
        </div>
      </div>
    </>
  );
}

export function RecipeDetailPage() {
  const { id } = useParams<{ id: string }>();
  return <RecipeDetailContent key={id ?? ''} id={id} />;
}
