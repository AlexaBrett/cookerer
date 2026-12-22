import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Alert, Skeleton } from '@mantine/core';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import { CookModeView, type PendingKitchenTimer } from '../components/CookModeView';
import { RecipeCompareCard } from '../components/recipe/RecipeCompareCard';
import { RecipeDetailLeftColumn } from '../components/recipe/RecipeDetailLeftColumn';
import { RecipeHeader } from '../components/recipe/RecipeHeader';
import { RecipeSidebar, type RecipeSidebarTab } from '../components/recipe/RecipeSidebar';
import { confirmAction } from '../components/ui';
import { useCookModeNavigation } from '../hooks/useCookModeNavigation';
import { unlockKitchenAudio } from '../hooks/useKitchenTimer';
import { useLatestRef } from '../hooks/useLatestRef';
import { useRecipeDetailActions } from '../hooks/useRecipeDetailActions';
import { useStreamingChat } from '../hooks/useStreamingChat';
import type { RecipeDetailOut, VersionDetailOut, VersionSummaryOut } from '../types/recipe';
import { buildPrepAsYouGoPlan, groupInlinePrepTasks, groupPrepTasksByBowl } from '../utils/prepBowls';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';
import { useSetRecipeHeaderActions } from '../utils/recipeHeaderContext';
import { computeNextVersionNumber, errMsg, getSafeExternalUrl, groupIngredients } from '../utils/recipeHelpers';
import { clampScaleFactor, formatScaleFactor, isScaled, scaleRecipeData } from '../utils/recipeScaler';

function readNavState(state: unknown) {
  const raw = state && typeof state === 'object' ? (state as Record<string, unknown>) : null;
  return {
    versionId: typeof raw?.versionId === 'string' && raw.versionId ? raw.versionId : undefined,
    showDiff: raw?.showDiff === true,
  };
}

function findLatestVersionCreatedAt(versions: VersionSummaryOut[] | undefined): string | null {
  if (!versions?.length) return null;
  let latest: string | null = null;
  let latestMs = -Infinity;
  for (const v of versions) {
    const ms = Date.parse(v.created_at);
    if (Number.isFinite(ms) && ms > latestMs) { latestMs = ms; latest = v.created_at; }
  }
  return latest;
}

function orderComparePair(versions: VersionSummaryOut[], aId: string, bId: string): [string, string] {
  const verA = versions.find((v) => v.id === aId);
  const verB = versions.find((v) => v.id === bId);
  return verA && verB && verA.version_number > verB.version_number ? [bId, aId] : [aId, bId];
}

function useRecipeQueries(
  id: string | undefined,
  viewedVersionId: string | undefined,
  comparePair: { fromId: string; toId: string } | null
) {
  const recipeQuery = useQuery({
    queryKey: queryKeys.recipe(id ?? '', viewedVersionId),
    queryFn: ({ signal }) => api.getRecipe(id!, viewedVersionId, signal),
    enabled: Boolean(id),
    placeholderData: (prev) => (prev?.id === id ? prev : undefined),
  });
  const chatQuery = useQuery({
    queryKey: queryKeys.chat(id ?? '', viewedVersionId),
    queryFn: ({ signal }) => api.getChatHistory(id!, viewedVersionId, signal),
    enabled: Boolean(id),
  });
  const compareQuery = useQuery({
    queryKey: queryKeys.compare(id ?? '', comparePair?.fromId ?? '', comparePair?.toId ?? ''),
    queryFn: ({ signal }) => api.compareVersions(id!, comparePair!.fromId, comparePair!.toId, signal),
    enabled: Boolean(id && comparePair),
  });
  return { recipeQuery, chatQuery, compareQuery };
}

function useScaledRecipeDerived(activeVer: VersionDetailOut | undefined, scaleFactor: number) {
  const scaledData = useMemo(() => (activeVer ? scaleRecipeData(activeVer.data, scaleFactor) : null), [activeVer, scaleFactor]);
  const groupedIngredients = useMemo(() => (scaledData ? groupIngredients(scaledData.ingredients) : []), [scaledData]);
  const prepBowlData = useMemo(() => groupPrepTasksByBowl(scaledData?.prep_tasks ?? [], scaledData?.ingredients), [scaledData]);
  const prepAsYouGoPlan = useMemo(() => buildPrepAsYouGoPlan(scaledData?.prep_tasks ?? [], scaledData?.steps ?? []), [scaledData]);
  const upfrontInlineGroups = useMemo(() => groupInlinePrepTasks(prepAsYouGoPlan.upfrontTasks, prepAsYouGoPlan.bowlBadgeByTaskId), [prepAsYouGoPlan]);
  return { scaledData, groupedIngredients, prepBowlData, prepAsYouGoPlan, upfrontInlineGroups };
}

function resolveRecipeError(actionError: string | null, recipeError: unknown, hasCompare: boolean, compareError: unknown): string | null {
  if (actionError) return actionError;
  if (recipeError) return errMsg(recipeError, 'Failed to load recipe.');
  return hasCompare && compareError ? errMsg(compareError, 'Failed to compare versions.') : null;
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

function useRecipeDetailDerived(detail: RecipeDetailOut | null, activeVer: VersionDetailOut | undefined, scaleFactor: number) {
  const nextVersionNumber = useMemo(() => computeNextVersionNumber(detail?.versions), [detail?.versions]);
  const latestVersionCreatedAt = useMemo(() => findLatestVersionCreatedAt(detail?.versions), [detail?.versions]);
  const parentVer = useMemo(
    () => (detail && activeVer?.parent_version_id ? detail.versions.find((v) => v.id === activeVer.parent_version_id) ?? null : null),
    [detail, activeVer]
  );
  const scaled = useScaledRecipeDerived(activeVer, scaleFactor);
  const safeSourceUrl = useMemo(() => getSafeExternalUrl(detail?.source_url), [detail?.source_url]);
  const savedNoteContents = useMemo(
    () => new Set((detail?.notes ?? []).filter((n) => n.version_id === activeVer?.id).map((n) => n.content.trim())),
    [detail?.notes, activeVer?.id]
  );
  return { ...scaled, nextVersionNumber, latestVersionCreatedAt, parentVer, safeSourceUrl, savedNoteContents };
}

function RecipeDetailContent({ id }: { id: string | undefined }) {
  const navigate = useNavigate();
  const location = useLocation();
  const setRecipeHeaderActions = useSetRecipeHeaderActions();
  const chat = useStreamingChat();

  const initialNav = readNavState(location.state);
  const [viewedVersionId, setViewedVersionId] = useState<string | undefined>(initialNav.versionId);
  const [actionError, setActionError] = useState<string | null>(null);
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
    setViewedVersionId, setActionError, setShowInlineDiff, setComparePair,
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
    if (!rawState || (!('versionId' in rawState) && !('showDiff' in rawState))) return;
    const { versionId: _v, showDiff: _d, ...rest } = rawState;
    navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: true,
      state: Object.keys(rest).length > 0 ? rest : null,
    });
  }, [location.state, location.pathname, location.search, location.hash, navigate]);

  const handleConsumeInitialTimer = useCallback(() => setPendingTimer(null), []);

  const openUpdatePage = (draftSource?: 'chat' | 'notes' | 'scale', draftInstruction?: string) => {
    if (!id) return;
    const params = new URLSearchParams();
    const targetVersionId = viewedVersionId ?? activeVer?.id;
    if (targetVersionId) params.set('base', targetVersionId);
    if (draftSource) params.set('draft', draftSource);
    const qs = params.toString();
    const trimmed = draftInstruction?.trim();
    navigate(`/recipes/${encodeURIComponent(id)}/update${qs ? `?${qs}` : ''}`, {
      state: trimmed ? { draftInstruction: trimmed } : undefined,
    });
  };

  const handleSelectVersion = (versionId: string) => {
    actions.abortInFlightRecipeTasks();
    setActionError(null);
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

  const handleSaveNoteFromChat = async (content: string) => {
    if (!id) return;
    await api.createNote(id, { version_id: activeVer.id, content });
    await actions.invalidateRecipe(id, true);
  };

  const handleStartTimerFromDetailChat = (seconds: number, label: string) => {
    unlockKitchenAudio();
    if (openCookMode('cook')) setPendingTimer({ id: ++pendingTimerSeqRef.current, seconds, label });
  };

  const sharedChatProps = {
    messages: chat.messages,
    contextSummary: chat.contextSummary,
    streamingText: chat.streamingText,
    streamingStatus: chat.streamingStatus,
    isStreaming: chat.isStreaming,
    error: chat.error,
    onSend: actions.handleSendChat,
    onStop: chat.abort,
    onClear: actions.handleClearChat,
    onDraftFromChat: (instruction?: string) => openUpdatePage('chat', instruction),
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
              onRunThumbAction: actions.runThumbAction,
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
            onAddNote={async (payload) => { if (!id) return; await api.createNote(id, payload); await actions.invalidateRecipe(id, true); }}
            onDeleteNote={async (noteId) => { if (!id) return; await api.deleteNote(noteId); await actions.invalidateRecipe(id, true); }}
            onDraftFromNotes={() => openUpdatePage('notes')}
            onSelectVersion={handleSelectVersion}
            onActivateVersion={(versionId) => {
              if (!id || actions.activateVersionMutation.isPending) return;
              actions.abortInFlightRecipeTasks();
              setActionError(null);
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
