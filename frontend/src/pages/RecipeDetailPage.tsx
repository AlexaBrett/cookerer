import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import { CookModeView, type PendingKitchenTimer } from '../components/CookModeView';
import { DiffViewer } from '../components/DiffViewer';
import { RecipePhotoCard } from '../components/RecipePhotoCard';
import { RecipeCompareCard } from '../components/recipe/RecipeCompareCard';
import { RecipeHeader } from '../components/recipe/RecipeHeader';
import { RecipeIngredientsCard, RecipeMetadataBar } from '../components/recipe/RecipeIngredientsCard';
import { PrepareFirstCard, RecipeMethodCard } from '../components/recipe/RecipeMethodCard';
import { RecipeSidebar, type RecipeSidebarTab } from '../components/recipe/RecipeSidebar';
import { Alert, Card } from '../components/ui';
import { useCookModeNavigation } from '../hooks/useCookModeNavigation';
import { unlockKitchenAudio } from '../hooks/useKitchenTimer';
import { useRecipeDetailActions } from '../hooks/useRecipeDetailActions';
import { useStreamingChat } from '../hooks/useStreamingChat';
import type { VersionSummaryOut } from '../types/recipe';
import { buildPrepAsYouGoPlan, groupInlinePrepTasks, groupPrepTasksByBowl } from '../utils/prepBowls';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';
import { useSetRecipeHeaderActions } from '../utils/recipeHeaderContext';
import { errMsg, getSafeExternalUrl, groupIngredients } from '../utils/recipeHelpers';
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
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
      latest = v.created_at;
    }
  }
  return latest;
}

function RecipeRawSourceCard({ sourceRaw, open, onToggle }: { sourceRaw: string; open: boolean; onToggle: () => void }) {
  return (
    <Card tone="translucent" padding="none" className="px-5 py-3">
      <button type="button" aria-expanded={open} onClick={onToggle} className="text-xs font-semibold text-ink-muted hover:text-ink">
        {open ? 'Hide original pasted source' : 'View original pasted source'}
      </button>
      {open && (
        <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap rounded-xl bg-cream p-3 text-xs text-ink-muted">
          {sourceRaw}
        </pre>
      )}
    </Card>
  );
}

function resolveRecipePageError(
  actionError: string | null,
  recipeError: unknown,
  hasComparePair: boolean,
  compareError: unknown
): string | null {
  if (actionError) return actionError;
  if (recipeError) return errMsg(recipeError, 'Failed to load recipe.');
  if (hasComparePair && compareError) return errMsg(compareError, 'Failed to compare versions.');
  return null;
}

function RecipeDetailLoading() {
  return (
    <div className="space-y-4">
      <div className="h-10 w-64 animate-pulse rounded-xl bg-border-warm/60" />
      <div className="h-96 animate-pulse rounded-2xl border border-border-warm bg-white" />
    </div>
  );
}

function RecipeDetailError({ error }: { error: string | null }) {
  return (
    <Alert tone="error" size="lg">
      <p className="font-medium">{error || 'Recipe not found.'}</p>
      <Link to="/" className="mt-3 inline-block text-sm underline">Back to Cookbook</Link>
    </Alert>
  );
}

function RecipeDetailLeftColumn({
  detail, activeVer, scaledData, scaleFactor, onScaleChange, parentVer, miseEnPlaceEnabled, useCookbookProse, showInlineDiff, showRawSource,
  safeSourceUrl, groupedIngredients, prepBowlData, prepAsYouGoPlan, upfrontInlineGroups,
  thumbAction, generatingPrep, syncingModes,
  onSetActionError, onRunThumbAction, onAbortThumbnail, onGeneratePrep, onSyncStaleMode, onOpenCookMode, onDraftScaled, onToggleRawSource,
}: {
  detail: NonNullable<ReturnType<typeof useQuery<Awaited<ReturnType<typeof api.getRecipe>>>>['data']>;
  activeVer: NonNullable<ReturnType<typeof useQuery<Awaited<ReturnType<typeof api.getRecipe>>>>['data']>['active_version'];
  scaledData: NonNullable<ReturnType<typeof useQuery<Awaited<ReturnType<typeof api.getRecipe>>>>['data']>['active_version']['data'];
  scaleFactor: number;
  onScaleChange: (factor: number) => void;
  parentVer: VersionSummaryOut | null;
  miseEnPlaceEnabled: boolean;
  useCookbookProse: boolean;
  showInlineDiff: boolean;
  showRawSource: boolean;
  safeSourceUrl: string | null;
  groupedIngredients: ReturnType<typeof groupIngredients>;
  prepBowlData: ReturnType<typeof groupPrepTasksByBowl>;
  prepAsYouGoPlan: ReturnType<typeof buildPrepAsYouGoPlan>;
  upfrontInlineGroups: ReturnType<typeof groupInlinePrepTasks>;
  thumbAction: ReturnType<typeof useRecipeDetailActions>['thumbAction'];
  generatingPrep: boolean;
  syncingModes: boolean;
  onSetActionError: (msg: string | null) => void;
  onRunThumbAction: ReturnType<typeof useRecipeDetailActions>['runThumbAction'];
  onAbortThumbnail: () => void;
  onGeneratePrep: () => void;
  onSyncStaleMode: (source: 'cookbook' | 'mise_en_place') => void;
  onOpenCookMode: () => void;
  onDraftScaled: (instruction: string) => void;
  onToggleRawSource: () => void;
}) {
  const baseData = activeVer.data;
  const data = scaledData;
  return (
    <div className="space-y-6 lg:col-span-7">
      <RecipePhotoCard
        imageUrl={detail.image_url ?? null}
        alt={data.title}
        resetKey={detail.id}
        busyAction={thumbAction}
        canFetchFromSource={Boolean(safeSourceUrl)}
        onUploadFile={(file) => {
          if (file.size > 5 * 1024 * 1024) { onSetActionError('Photo must be 5 MB or smaller.'); return; }
          void onRunThumbAction('upload', (sig) => api.uploadRecipeThumbnail(detail.id, file, sig), 'Could not upload recipe photo.');
        }}
        onFetchFromSource={() => void onRunThumbAction('source', (sig) => api.fetchRecipeThumbnail(detail.id, {}, sig), 'Could not fetch recipe photo.')}
        onFetchFromUrl={(url) => void onRunThumbAction('url', (sig) => api.fetchRecipeThumbnail(detail.id, { source_url: url }, sig), 'Could not fetch recipe photo.')}
        onCancelUrlFetch={onAbortThumbnail}
        onRemove={() => void onRunThumbAction('remove', (sig) => api.deleteRecipeThumbnail(detail.id, sig), 'Could not remove recipe photo.')}
      />

      <RecipeMetadataBar
        data={data}
        baseServingsText={baseData.servings}
        scaleFactor={scaleFactor}
        onResetScale={() => onScaleChange(1)}
        safeSourceUrl={safeSourceUrl}
      />

      {showInlineDiff && activeVer.diff_from_parent && (
        <Card tone="terracotta">
          <DiffViewer
            diff={activeVer.diff_from_parent}
            fromLabel={parentVer ? `v${parentVer.version_number}` : 'Previous'}
            toLabel={`v${activeVer.version_number}`}
            changeSummary={activeVer.change_summary}
          />
        </Card>
      )}

      <RecipeIngredientsCard
        baseServings={baseData.servings}
        scaleFactor={scaleFactor}
        onScaleChange={onScaleChange}
        totalCount={data.ingredients.length}
        groupedIngredients={groupedIngredients}
        ingredientBowls={prepBowlData.ingredientBowls}
        miseEnPlaceEnabled={miseEnPlaceEnabled}
        onDraftScaled={onDraftScaled}
      />

      {miseEnPlaceEnabled && (
        <PrepareFirstCard
          data={data}
          groups={prepBowlData.groups}
          hasBowls={prepBowlData.hasBowls}
          scaleFactor={scaleFactor}
          generatingPrep={generatingPrep}
          syncingModes={syncingModes}
          onGenerate={onGeneratePrep}
          onSyncFromCookbook={() => onSyncStaleMode('cookbook')}
          onOpenCookMode={onOpenCookMode}
        />
      )}

      <RecipeMethodCard
        data={data}
        scaleFactor={scaleFactor}
        miseEnPlaceEnabled={miseEnPlaceEnabled}
        useCookbookProse={useCookbookProse}
        bowlByLetter={prepBowlData.bowlByLetter}
        prepAsYouGoPlan={prepAsYouGoPlan}
        upfrontInlineGroups={upfrontInlineGroups}
        generatingPrep={generatingPrep}
        syncingModes={syncingModes}
        onGenerate={onGeneratePrep}
        onSyncFromPrep={() => onSyncStaleMode('mise_en_place')}
      />

      {detail.source_raw && <RecipeRawSourceCard sourceRaw={detail.source_raw} open={showRawSource} onToggle={onToggleRawSource} />}
    </div>
  );
}

function resolveDeletingVersionId(
  deleteVersionMutation: ReturnType<typeof useRecipeDetailActions>['deleteVersionMutation']
): string | null {
  return deleteVersionMutation.isPending ? (deleteVersionMutation.variables?.ver.id ?? null) : null;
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

function useScaledRecipeDerived(
  activeVer: NonNullable<ReturnType<typeof useQuery<Awaited<ReturnType<typeof api.getRecipe>>>>['data']>['active_version'] | undefined,
  scaleFactor: number
) {
  const scaledData = useMemo(
    () => (activeVer ? scaleRecipeData(activeVer.data, scaleFactor) : null),
    [activeVer, scaleFactor]
  );
  const groupedIngredients = useMemo(() => (scaledData ? groupIngredients(scaledData.ingredients) : []), [scaledData]);
  const prepBowlData = useMemo(() => groupPrepTasksByBowl(scaledData?.prep_tasks ?? [], scaledData?.ingredients), [scaledData]);
  const prepAsYouGoPlan = useMemo(() => buildPrepAsYouGoPlan(scaledData?.prep_tasks ?? [], scaledData?.steps ?? []), [scaledData]);
  const upfrontInlineGroups = useMemo(() => groupInlinePrepTasks(prepAsYouGoPlan.upfrontTasks, prepAsYouGoPlan.bowlBadgeByTaskId), [prepAsYouGoPlan]);
  return { scaledData, groupedIngredients, prepBowlData, prepAsYouGoPlan, upfrontInlineGroups };
}

function useRecipeScale(recipeId: string | undefined) {
  const [scaleState, setScaleState] = useState<{ recipeId: string | undefined; factor: number }>({ recipeId, factor: 1 });
  const scaleFactor = scaleState.recipeId === recipeId ? scaleState.factor : 1;
  const setScaleFactor = useCallback(
    (factor: number) => setScaleState({ recipeId, factor: clampScaleFactor(factor) }),
    [recipeId]
  );
  const resetScale = useCallback(() => setScaleState({ recipeId, factor: 1 }), [recipeId]);
  return { scaleFactor, setScaleFactor, resetScale };
}

export function RecipeDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const setRecipeHeaderActions = useSetRecipeHeaderActions();
  const chat = useStreamingChat();

  const initialNav = readNavState(location.state);
  const [versionState, setVersionState] = useState<{ recipeId: string | undefined; versionId: string | undefined }>(
    () => ({ recipeId: id, versionId: initialNav.versionId })
  );
  const viewedVersionId = versionState.recipeId === id ? versionState.versionId : initialNav.versionId;
  const setViewedVersionId = useCallback((versionId: string | undefined) => setVersionState({ recipeId: id, versionId }), [id]);

  const [actionError, setActionError] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<RecipeSidebarTab>('chat');
  const [showInlineDiff, setShowInlineDiff] = useState(initialNav.showDiff);
  const [showRawSource, setShowRawSource] = useState(false);
  const [miseEnPlaceEnabled, setMiseEnPlaceEnabled] = useMiseEnPlacePreference();
  const [compareState, setCompareState] = useState<{ recipeId: string | undefined; fromId: string; toId: string } | null>(null);
  const { scaleFactor, setScaleFactor, resetScale } = useRecipeScale(id);
  const [pendingTimer, setPendingTimer] = useState<PendingKitchenTimer | null>(null);
  const pendingTimerSeqRef = useRef(0);
  const comparePair = compareState?.recipeId === id ? compareState : null;

  const compareContainerRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const prevRecipeIdRef = useRef(id);
  const activeRecipeIdRef = useRef(id);
  activeRecipeIdRef.current = id;
  const viewedVersionIdRef = useRef(viewedVersionId);
  viewedVersionIdRef.current = viewedVersionId;
  const rawViewedVersionIdRef = useRef(viewedVersionId);
  rawViewedVersionIdRef.current = viewedVersionId;
  const locationStateRef = useRef(location.state);
  locationStateRef.current = location.state;

  const { recipeQuery, chatQuery, compareQuery } = useRecipeQueries(id, viewedVersionId, comparePair);

  const detail = recipeQuery.data ?? null;
  const activeVer = detail?.active_version;
  viewedVersionIdRef.current = viewedVersionId ?? activeVer?.id;

  const actions = useRecipeDetailActions({
    id, detail, viewedVersionId, scaleFactor, chat, mountedRef, activeRecipeIdRef, viewedVersionIdRef,
    rawViewedVersionIdRef, setViewedVersionId, setActionError, setShowInlineDiff, setCompareState,
    onResetScale: resetScale,
    onDeletedRecipe: () => navigate('/'),
  });

  const handleBeforeCookClose = useCallback(() => {
    actions.abortPrep();
    setPendingTimer(null);
  }, [actions.abortPrep]);

  const { cookStage, openCookMode, toggleMiseEnPlace, changeCookStage, closeCookMode } =
    useCookModeNavigation(miseEnPlaceEnabled, setMiseEnPlaceEnabled, handleBeforeCookClose);

  useEffect(() => {
    mountedRef.current = true;
    if (prevRecipeIdRef.current !== id) {
      prevRecipeIdRef.current = id;
      const nav = readNavState(locationStateRef.current);
      actions.abortInFlightRecipeTasks();
      chat.reset();
      actions.abortThumbnail();
      setVersionState({ recipeId: id, versionId: nav.versionId });
      resetScale();
      setActionError(null);
      setCompareState(null);
      setPendingTimer(null);
      setShowInlineDiff(nav.showDiff);
      setShowRawSource(false);
    }
    return () => {
      mountedRef.current = false;
      actions.prepAbortRef.current?.abort();
      actions.syncAbortRef.current?.abort();
      actions.thumbAbortRef.current?.abort();
      actions.thumbAbortRef.current = null;
    };
  }, [id, resetScale, actions.abortInFlightRecipeTasks, actions.abortThumbnail, actions.prepAbortRef, actions.syncAbortRef, actions.thumbAbortRef, chat.reset]);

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

  const openUpdatePage = useCallback((draftSource?: 'chat' | 'notes' | 'scale', draftInstruction?: string) => {
    if (!id) return;
    const params = new URLSearchParams();
    if (viewedVersionIdRef.current) params.set('base', viewedVersionIdRef.current);
    if (draftSource) params.set('draft', draftSource);
    const qs = params.toString();
    const trimmed = draftInstruction?.trim();
    navigate(`/recipes/${encodeURIComponent(id)}/update${qs ? `?${qs}` : ''}`, {
      state: trimmed ? { draftInstruction: trimmed } : undefined,
    });
  }, [id, navigate]);

  const handleOpenCompare = (fromId: string, toId: string) => {
    setCompareState({ recipeId: id, fromId, toId });
    window.requestAnimationFrame(() => compareContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const handleDeleteVersion = (ver: VersionSummaryOut) => {
    if (!id || actions.deleteVersionMutation.isPending) return;
    const notesWarn = ver.notes_count > 0
      ? ` This will also delete ${ver.notes_count} cook note${ver.notes_count === 1 ? '' : 's'} attached to this version.` : '';
    if (!window.confirm(`Delete v${ver.version_number}${ver.label ? ` (${ver.label})` : ''}?${notesWarn}`)) return;
    setActionError(null);
    actions.deleteVersionMutation.mutate({ targetId: id, ver });
  };

  const handleDeleteRecipe = () => {
    if (!id || !detail || actions.deleteRecipeMutation.isPending) return;
    if (!window.confirm(`Delete "${detail.title}" and all its versions & notes?`)) return;
    actions.deleteRecipeMutation.mutate(id);
  };

  const loading = recipeQuery.isPending;
  const error = resolveRecipePageError(actionError, recipeQuery.error, Boolean(comparePair), compareQuery.error);

  useEffect(() => {
    setRecipeHeaderActions(!loading && detail && activeVer ? { onStartCooking: () => openCookMode() } : null);
    return () => setRecipeHeaderActions(null);
  }, [loading, detail, activeVer, openCookMode, setRecipeHeaderActions]);

  const nextVersionNumber = useMemo(
    () => (detail?.versions.length ? Math.max(...detail.versions.map((v) => v.version_number), 0) + 1 : 2),
    [detail]
  );
  const latestVersionCreatedAt = useMemo(() => findLatestVersionCreatedAt(detail?.versions), [detail?.versions]);
  const parentVer = useMemo(
    () => (detail && activeVer?.parent_version_id ? detail.versions.find((v) => v.id === activeVer.parent_version_id) ?? null : null),
    [detail, activeVer]
  );
  const { scaledData, groupedIngredients, prepBowlData, prepAsYouGoPlan, upfrontInlineGroups } =
    useScaledRecipeDerived(activeVer, scaleFactor);
  const safeSourceUrl = useMemo(() => getSafeExternalUrl(detail?.source_url), [detail?.source_url]);

  const savedNoteContents = useMemo(
    () => new Set((detail?.notes ?? []).filter((n) => n.version_id === activeVer?.id).map((n) => n.content.trim())),
    [detail?.notes, activeVer?.id]
  );

  if (loading) return <RecipeDetailLoading />;
  if (!detail || !activeVer || !scaledData) return <RecipeDetailError error={error} />;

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
    if (openCookMode('cook')) {
      setPendingTimer({ id: ++pendingTimerSeqRef.current, seconds, label });
    }
  };

  const sharedChatProps = {
    messages: chat.messages,
    contextSummary: chat.contextSummary,
    streamingText: chat.streamingText,
    streamingStatus: chat.streamingStatus,
    isStreaming: chat.isStreaming,
    error: chat.error,
    onSend: actions.handleSendChat,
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
          onSelectVersion={(versionId) => { actions.abortInFlightRecipeTasks(); setActionError(null); setPendingTimer(null); resetScale(); setViewedVersionId(versionId); }}
          onOpenCookMode={() => openCookMode()}
          onOpenUpdatePage={() => openUpdatePage()}
          onToggleInlineDiff={() => setShowInlineDiff((v) => !v)}
          onOpenCompare={handleOpenCompare}
          onDeleteRecipe={handleDeleteRecipe}
        />

        {error && <Alert tone="error">{error}</Alert>}

        {comparePair && (
          <RecipeCompareCard
            containerRef={compareContainerRef}
            versions={detail.versions}
            fromId={comparePair.fromId}
            toId={comparePair.toId}
            isFetching={compareQuery.isFetching}
            data={compareQuery.data}
            onChangePair={handleOpenCompare}
            onClose={() => setCompareState(null)}
          />
        )}

        <div className="grid gap-6 lg:grid-cols-12">
          <RecipeDetailLeftColumn
            detail={detail}
            activeVer={activeVer}
            scaledData={scaledData}
            scaleFactor={scaleFactor}
            onScaleChange={setScaleFactor}
            parentVer={parentVer}
            miseEnPlaceEnabled={miseEnPlaceEnabled}
            useCookbookProse={useCookbookProse}
            showInlineDiff={showInlineDiff}
            showRawSource={showRawSource}
            safeSourceUrl={safeSourceUrl}
            groupedIngredients={groupedIngredients}
            prepBowlData={prepBowlData}
            prepAsYouGoPlan={prepAsYouGoPlan}
            upfrontInlineGroups={upfrontInlineGroups}
            thumbAction={actions.thumbAction}
            generatingPrep={actions.generatingPrep}
            syncingModes={actions.syncingModes}
            onSetActionError={setActionError}
            onRunThumbAction={actions.runThumbAction}
            onAbortThumbnail={actions.abortThumbnail}
            onGeneratePrep={() => void actions.handleGenerateAndSaveMiseEnPlace()}
            onSyncStaleMode={(src) => void actions.handleSyncStaleMode(src)}
            onOpenCookMode={() => openCookMode()}
            onDraftScaled={(instruction) => openUpdatePage('scale', instruction)}
            onToggleRawSource={() => setShowRawSource((v) => !v)}
          />

          <RecipeSidebar
            activeTab={rightTab}
            onTabChange={setRightTab}
            detail={detail}
            activeVer={activeVer}
            nextVersionNumber={nextVersionNumber}
            chatProps={{ ...sharedChatProps, contextStatusNote: scaleStatusNote, onStartTimer: handleStartTimerFromDetailChat }}
            deletingVersionId={resolveDeletingVersionId(actions.deleteVersionMutation)}
            onAddNote={async (payload) => { if (!id) return; await api.createNote(id, payload); await actions.invalidateRecipe(id, true); }}
            onDeleteNote={async (noteId) => { if (!id) return; await api.deleteNote(noteId); await actions.invalidateRecipe(id, true); }}
            onDraftFromNotes={() => openUpdatePage('notes')}
            onSelectVersion={(versionId) => { actions.abortInFlightRecipeTasks(); setActionError(null); setPendingTimer(null); resetScale(); setViewedVersionId(versionId); }}
            onActivateVersion={(versionId) => { if (!id) return; actions.abortInFlightRecipeTasks(); setActionError(null); actions.activateVersionMutation.mutate({ targetId: id, versionId }); }}
            onDeleteVersion={handleDeleteVersion}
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
