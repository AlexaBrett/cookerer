import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft, Bot, ChefHat, Clock, ExternalLink, GitBranch, GitCompare, History,
  ListChecks, MessageSquareText, Plus, Sparkles, Trash2, Users, X,
} from 'lucide-react';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import { ChatPanel } from '../components/ChatPanel';
import { CookModeView } from '../components/CookModeView';
import { DiffViewer } from '../components/DiffViewer';
import { InlinePrepGroups, WhileRunningPrepCard } from '../components/InlinePrepList';
import { NotesPanel } from '../components/NotesPanel';
import { PrepBowlGrid } from '../components/PrepBowlGrid';
import { RecipePhotoCard, type PhotoAction } from '../components/RecipePhotoCard';
import { StepTextWithBowls } from '../components/StepTextWithBowls';
import { VersionTimeline } from '../components/VersionTimeline';
import { Alert, Badge, BowlPill, Button, Card, SegmentedTabs } from '../components/ui';
import { useCookModeNavigation } from '../hooks/useCookModeNavigation';
import { useStreamingChat } from '../hooks/useStreamingChat';
import type { ChatHistoryOut, RecipeDetailOut, VersionSummaryOut } from '../types/recipe';
import { buildPrepAsYouGoPlan, formatPrepMinutes, groupInlinePrepTasks, groupPrepTasksByBowl } from '../utils/prepBowls';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';
import { useSetRecipeHeaderActions } from '../utils/recipeHeaderContext';
import {
  buildPrepVersionPayload,
  buildSyncVersionPayload,
  errMsg,
  getSafeExternalUrl,
  groupIngredients,
  isAbortError,
  type GeneratedPrepPayload,
} from '../utils/recipeHelpers';

function readNavState(state: unknown) {
  const raw = state && typeof state === 'object' ? (state as Record<string, unknown>) : null;
  return {
    versionId: typeof raw?.versionId === 'string' && raw.versionId ? raw.versionId : undefined,
    showDiff: raw?.showDiff === true,
  };
}

export function RecipeDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const setRecipeHeaderActions = useSetRecipeHeaderActions();
  const chat = useStreamingChat();

  const initialNav = readNavState(location.state);
  const [versionState, setVersionState] = useState<{ recipeId: string | undefined; versionId: string | undefined }>(
    () => ({ recipeId: id, versionId: initialNav.versionId })
  );
  const viewedVersionId = versionState.recipeId === id ? versionState.versionId : initialNav.versionId;
  const setViewedVersionId = useCallback((versionId: string | undefined) => setVersionState({ recipeId: id, versionId }), [id]);

  const [actionError, setActionError] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<'chat' | 'notes' | 'history'>('chat');
  const [showInlineDiff, setShowInlineDiff] = useState(initialNav.showDiff);
  const [showRawSource, setShowRawSource] = useState(false);
  const [miseEnPlaceEnabled, setMiseEnPlaceEnabled] = useMiseEnPlacePreference();
  const [generatingPrep, setGeneratingPrep] = useState(false);
  const [syncingModes, setSyncingModes] = useState(false);
  const [thumbAction, setThumbAction] = useState<PhotoAction>(null);
  const [compareState, setCompareState] = useState<{ recipeId: string | undefined; fromId: string; toId: string } | null>(null);
  const comparePair = compareState?.recipeId === id ? compareState : null;

  const compareContainerRef = useRef<HTMLDivElement | null>(null);
  const prepAbortRef = useRef<AbortController | null>(null);
  const syncAbortRef = useRef<AbortController | null>(null);
  const thumbAbortRef = useRef<AbortController | null>(null);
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

  const abortPrep = useCallback(() => {
    prepAbortRef.current?.abort();
    setGeneratingPrep(false);
  }, []);

  const abortInFlightRecipeTasks = useCallback(() => {
    chat.abort();
    prepAbortRef.current?.abort();
    syncAbortRef.current?.abort();
    setGeneratingPrep(false);
    setSyncingModes(false);
  }, [chat.abort]);

  const { cookStage, openCookMode, toggleMiseEnPlace, changeCookStage, closeCookMode } =
    useCookModeNavigation(miseEnPlaceEnabled, setMiseEnPlaceEnabled, abortPrep);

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

  const detail = recipeQuery.data ?? null;
  const activeVer = detail?.active_version;
  const effectiveVersionId = viewedVersionId ?? activeVer?.id;
  viewedVersionIdRef.current = effectiveVersionId;

  useEffect(() => {
    mountedRef.current = true;
    if (prevRecipeIdRef.current !== id) {
      prevRecipeIdRef.current = id;
      const nav = readNavState(locationStateRef.current);
      abortInFlightRecipeTasks();
      chat.reset();
      thumbAbortRef.current?.abort();
      thumbAbortRef.current = null;
      setVersionState({ recipeId: id, versionId: nav.versionId });
      setActionError(null);
      setThumbAction(null);
      setCompareState(null);
      setShowInlineDiff(nav.showDiff);
      setShowRawSource(false);
    }
    return () => {
      mountedRef.current = false;
      prepAbortRef.current?.abort();
      syncAbortRef.current?.abort();
      thumbAbortRef.current?.abort();
      thumbAbortRef.current = null;
    };
  }, [id, abortInFlightRecipeTasks, chat.reset]);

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

  const invalidateRecipe = useCallback((targetId: string, alsoCookbook = false, refetchType: 'active' | 'none' = 'active') =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.recipeAll(targetId), refetchType }),
      queryClient.invalidateQueries({ queryKey: queryKeys.chatAll(targetId), refetchType }),
      ...(alsoCookbook ? [queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll })] : []),
    ]), [queryClient]);

  const openUpdatePage = useCallback((draftSource?: 'chat' | 'notes', draftInstruction?: string) => {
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

  const activateVersionMutation = useMutation({
    mutationFn: ({ targetId, versionId }: { targetId: string; versionId: string }) => api.activateVersion(targetId, versionId),
    onSuccess: (_, { targetId, versionId }) => {
      const switchingKey = mountedRef.current && activeRecipeIdRef.current === targetId && rawViewedVersionIdRef.current !== versionId;
      invalidateRecipe(targetId, true, switchingKey ? 'none' : 'active');
      if (mountedRef.current && activeRecipeIdRef.current === targetId) setViewedVersionId(versionId);
    },
    onError: (err, { targetId }) => {
      if (mountedRef.current && activeRecipeIdRef.current === targetId) setActionError(errMsg(err, 'Failed to set active version.'));
    },
  });

  const deleteVersionMutation = useMutation({
    mutationFn: ({ targetId, ver }: { targetId: string; ver: VersionSummaryOut }) => api.deleteVersion(targetId, ver.id),
    onSuccess: (res, { targetId, ver }) => {
      queryClient.removeQueries({ queryKey: queryKeys.recipe(targetId, ver.id) });
      queryClient.removeQueries({ queryKey: queryKeys.chat(targetId, ver.id) });
      queryClient.removeQueries({
        queryKey: queryKeys.compareAll(targetId),
        predicate: (q) => q.queryKey[2] === ver.id || q.queryKey[3] === ver.id,
      });
      const isCurrentRecipe = mountedRef.current && activeRecipeIdRef.current === targetId;
      const deletingViewed = isCurrentRecipe && viewedVersionIdRef.current === ver.id;
      const nextViewedId = rawViewedVersionIdRef.current === undefined ? undefined : (res.current_version_id ?? undefined);
      const switchingKey = deletingViewed && nextViewedId !== rawViewedVersionIdRef.current;
      if (isCurrentRecipe) {
        setCompareState((prev) => (prev && (prev.fromId === ver.id || prev.toId === ver.id) ? null : prev));
        if (deletingViewed) {
          abortInFlightRecipeTasks();
          setShowInlineDiff(false);
          if (switchingKey) setViewedVersionId(nextViewedId);
        }
      }
      invalidateRecipe(targetId, true, switchingKey ? 'none' : 'active');
    },
    onError: (err, { targetId }) => {
      if (mountedRef.current && activeRecipeIdRef.current === targetId) setActionError(errMsg(err, 'Failed to delete recipe version.'));
    },
  });

  const deleteRecipeMutation = useMutation({
    mutationFn: (targetId: string) => api.deleteRecipe(targetId),
    onSuccess: (_, targetId) => {
      queryClient.removeQueries({ queryKey: queryKeys.recipeAll(targetId) });
      queryClient.removeQueries({ queryKey: queryKeys.chatAll(targetId) });
      queryClient.removeQueries({ queryKey: queryKeys.compareAll(targetId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll });
      if (mountedRef.current && activeRecipeIdRef.current === targetId) navigate('/');
    },
    onError: (err, targetId) => {
      if (mountedRef.current && activeRecipeIdRef.current === targetId) setActionError(errMsg(err, 'Failed to delete recipe.'));
    },
  });

  const handleSelectVersion = (versionId: string) => {
    abortInFlightRecipeTasks();
    setActionError(null);
    setViewedVersionId(versionId);
  };

  const handleActivateVersion = (versionId: string) => {
    if (!id) return;
    abortInFlightRecipeTasks();
    setActionError(null);
    activateVersionMutation.mutate({ targetId: id, versionId });
  };

  const handleDeleteVersion = (ver: VersionSummaryOut) => {
    if (!id || deleteVersionMutation.isPending) return;
    const notesWarn = ver.notes_count > 0
      ? ` This will also delete ${ver.notes_count} cook note${ver.notes_count === 1 ? '' : 's'} attached to this version.` : '';
    if (!window.confirm(`Delete v${ver.version_number}${ver.label ? ` (${ver.label})` : ''}?${notesWarn}`)) return;
    setActionError(null);
    deleteVersionMutation.mutate({ targetId: id, ver });
  };

  const handleGenerateMiseEnPlaceForCookMode = async (): Promise<GeneratedPrepPayload | null> => {
    if (!id || !detail) return null;
    prepAbortRef.current?.abort();
    const controller = new AbortController();
    prepAbortRef.current = controller;
    setGeneratingPrep(true);
    try {
      const res = await api.generateMiseEnPlace(id, detail.active_version.id, controller.signal);
      return controller.signal.aborted ? null : res;
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return null;
      throw err;
    } finally {
      if (prepAbortRef.current === controller) setGeneratingPrep(false);
    }
  };

  const handleSaveMiseEnPlaceTasks = async (payload: GeneratedPrepPayload) => {
    if (!id || !detail || (payload.prep_tasks.length === 0 && !payload.cookbook_steps?.length)) return;
    const targetId = id;
    const created = await api.createVersion(targetId, buildPrepVersionPayload(detail.active_version.id, detail.active_version.data, payload));
    invalidateRecipe(targetId, true, 'none');
    if (mountedRef.current && activeRecipeIdRef.current === targetId) {
      chat.abort();
      setViewedVersionId(created.id);
    }
  };

  const runAiVersionUpdate = async (
    kind: 'prep' | 'sync',
    fn: (targetId: string, signal: AbortSignal) => Promise<string | null>,
    fallbackMsg: string
  ) => {
    if (!id || !detail) return;
    prepAbortRef.current?.abort();
    syncAbortRef.current?.abort();
    setGeneratingPrep(kind === 'prep');
    setSyncingModes(kind === 'sync');
    const controller = new AbortController();
    const ref = kind === 'prep' ? prepAbortRef : syncAbortRef;
    ref.current = controller;
    const targetId = id;
    setActionError(null);
    try {
      const createdId = await fn(targetId, controller.signal);
      if (!createdId || controller.signal.aborted) return;
      void invalidateRecipe(targetId, true, 'none');
      if (!mountedRef.current || activeRecipeIdRef.current !== targetId) return;
      chat.abort();
      setViewedVersionId(createdId);
    } catch (err) {
      if (!isAbortError(err) && !controller.signal.aborted && activeRecipeIdRef.current === targetId) {
        setActionError(errMsg(err, fallbackMsg));
      }
    } finally {
      if (ref.current === controller) (kind === 'prep' ? setGeneratingPrep : setSyncingModes)(false);
    }
  };

  const handleGenerateAndSaveMiseEnPlace = () => {
    if (!detail) return;
    const { id: baseVerId, data: baseData } = detail.active_version;
    return runAiVersionUpdate(
      'prep',
      async (targetId, sig) => {
        const res = await api.generateMiseEnPlace(targetId, baseVerId, sig);
        if (sig.aborted || activeRecipeIdRef.current !== targetId) return null;
        if (res.prep_tasks.length === 0 && !res.cookbook_steps?.length) {
          setActionError('AI did not return any prep tasks for this recipe.');
          return null;
        }
        return (await api.createVersion(targetId, buildPrepVersionPayload(baseVerId, baseData, res), sig)).id;
      },
      'Failed to generate preparation tasks.'
    );
  };

  const handleSyncStaleMode = (sourceMode: 'cookbook' | 'mise_en_place') => {
    if (!detail) return;
    const { id: baseVerId, data: baseData } = detail.active_version;
    return runAiVersionUpdate(
      'sync',
      async (targetId, sig) => {
        const res = await api.syncModes({ data: baseData, source_mode: sourceMode }, sig);
        if (sig.aborted || activeRecipeIdRef.current !== targetId) return null;
        return (await api.createVersion(targetId, buildSyncVersionPayload(baseVerId, sourceMode, res.data), sig)).id;
      },
      'Failed to sync views with AI.'
    );
  };

  const runThumbAction = async (
    action: Exclude<PhotoAction, null>,
    fn: (signal: AbortSignal) => Promise<RecipeDetailOut>,
    fallbackMsg: string
  ) => {
    if (!id || !detail || thumbAction !== null) return;
    thumbAbortRef.current?.abort();
    const controller = new AbortController();
    thumbAbortRef.current = controller;
    const targetId = id;
    setThumbAction(action);
    setActionError(null);
    try {
      const updated = await fn(controller.signal);
      if (controller.signal.aborted || activeRecipeIdRef.current !== targetId) return;
      queryClient.setQueriesData<RecipeDetailOut>(
        { queryKey: queryKeys.recipeAll(targetId) },
        (prev) => (prev ? { ...prev, image_url: updated.image_url, updated_at: updated.updated_at } : prev)
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll });
    } catch (err) {
      if (!isAbortError(err) && !controller.signal.aborted && activeRecipeIdRef.current === targetId) {
        setActionError(errMsg(err, fallbackMsg));
      }
    } finally {
      if (thumbAbortRef.current === controller) {
        thumbAbortRef.current = null;
        setThumbAction(null);
      }
    }
  };

  const handleOpenCompare = (fromId: string, toId: string) => {
    setCompareState({ recipeId: id, fromId, toId });
    window.requestAnimationFrame(() => compareContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const handleSendChat = async (message: string) => {
    if (!id || !detail) return;
    const targetId = id;
    await chat.sendTurn(
      targetId,
      detail.active_version.id,
      message,
      (handlers, sig) => api.streamChat(targetId, { message, version_id: detail.active_version.id }, handlers, sig),
      (assistantMsg, userMsg, summary) => {
        const currentKey = queryKeys.chat(targetId, viewedVersionId);
        queryClient.setQueriesData<ChatHistoryOut>({ queryKey: queryKeys.chatAll(targetId) }, (prev) => {
          if (!prev) return prev;
          const nextMsgs = [...prev.messages];
          if (userMsg && !nextMsgs.some((m) => m.id === userMsg.id)) nextMsgs.push(userMsg);
          if (!nextMsgs.some((m) => m.id === assistantMsg.id)) nextMsgs.push(assistantMsg);
          return { ...prev, messages: nextMsgs };
        });
        if (summary) {
          queryClient.setQueryData<ChatHistoryOut>(currentKey, (prev) => (prev ? { ...prev, context_summary: summary } : prev));
        }
      }
    );
    void queryClient.invalidateQueries({ queryKey: queryKeys.chatAll(targetId), refetchType: 'none' });
  };

  const handleClearChat = async () => {
    if (!id) return;
    const targetId = id;
    chat.abort();
    chat.setError(null);
    try {
      await api.clearChatHistory(targetId);
      if (activeRecipeIdRef.current === targetId) chat.setMessages([]);
      queryClient.setQueriesData<ChatHistoryOut>(
        { queryKey: queryKeys.chatAll(targetId) },
        (prev) => (prev ? { ...prev, messages: [] } : prev)
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.chatAll(targetId), refetchType: 'none' });
    } catch (err) {
      if (activeRecipeIdRef.current === targetId) chat.setError(errMsg(err, 'Failed to clear chat history.'));
    }
  };

  const handleDeleteRecipe = () => {
    if (!id || !detail || deleteRecipeMutation.isPending || !window.confirm(`Delete "${detail.title}" and all its versions & notes?`)) return;
    deleteRecipeMutation.mutate(id);
  };

  const loading = recipeQuery.isPending;
  const error =
    actionError ??
    (recipeQuery.error ? errMsg(recipeQuery.error, 'Failed to load recipe.') : null) ??
    (comparePair && compareQuery.error ? errMsg(compareQuery.error, 'Failed to compare versions.') : null);

  useEffect(() => {
    setRecipeHeaderActions(!loading && detail && activeVer ? { onStartCooking: openCookMode } : null);
    return () => setRecipeHeaderActions(null);
  }, [loading, detail, activeVer, openCookMode, setRecipeHeaderActions]);

  const nextVersionNumber = useMemo(
    () => (detail?.versions.length ? Math.max(...detail.versions.map((v) => v.version_number), 0) + 1 : 2),
    [detail]
  );
  const latestVersionCreatedAt = useMemo(() => {
    if (!detail?.versions.length) return null;
    let latest: string | null = null;
    let latestMs = -Infinity;
    for (const v of detail.versions) {
      const ms = Date.parse(v.created_at);
      if (Number.isFinite(ms) && ms > latestMs) {
        latestMs = ms;
        latest = v.created_at;
      }
    }
    return latest;
  }, [detail?.versions]);
  const parentVer = useMemo(
    () => (detail && activeVer?.parent_version_id ? detail.versions.find((v) => v.id === activeVer.parent_version_id) ?? null : null),
    [detail, activeVer]
  );
  const groupedIngredients = useMemo(() => (activeVer ? groupIngredients(activeVer.data.ingredients) : []), [activeVer]);
  const prepBowlData = useMemo(
    () => groupPrepTasksByBowl(activeVer?.data.prep_tasks ?? [], activeVer?.data.ingredients),
    [activeVer]
  );
  const prepAsYouGoPlan = useMemo(
    () => buildPrepAsYouGoPlan(activeVer?.data.prep_tasks ?? [], activeVer?.data.steps ?? []),
    [activeVer]
  );
  const upfrontInlineGroups = useMemo(
    () => groupInlinePrepTasks(prepAsYouGoPlan.upfrontTasks, prepAsYouGoPlan.bowlBadgeByTaskId),
    [prepAsYouGoPlan]
  );
  const safeSourceUrl = useMemo(() => getSafeExternalUrl(detail?.source_url), [detail?.source_url]);

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-10 w-64 animate-pulse rounded-xl bg-[#E5DDD2]/60" />
        <div className="h-96 animate-pulse rounded-2xl border border-[#E5DDD2] bg-white" />
      </div>
    );
  }

  if (!detail || !activeVer) {
    return (
      <Alert tone="error" size="lg">
        <p className="font-medium">{error || 'Recipe not found.'}</p>
        <Link to="/" className="mt-3 inline-block text-sm underline">Back to Cookbook</Link>
      </Alert>
    );
  }

  const data = activeVer.data;
  const cookbookSteps = data.cookbook_steps ?? [];
  const hasCookbookSteps = cookbookSteps.length > 0;
  const useCookbookProse = !miseEnPlaceEnabled && hasCookbookSteps;
  const hasMetadata = Boolean(data.servings || data.prep_time_minutes != null || data.cook_time_minutes != null || safeSourceUrl);

  const sharedChatProps = {
    messages: chat.messages,
    contextSummary: chat.contextSummary,
    streamingText: chat.streamingText,
    isStreaming: chat.isStreaming,
    error: chat.error,
    onSend: handleSendChat,
    onClear: handleClearChat,
    onDraftFromChat: (instruction?: string) => openUpdatePage('chat', instruction),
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
          stage={cookStage}
          onStageChange={changeCookStage}
          miseEnPlaceEnabled={miseEnPlaceEnabled}
          onToggleMiseEnPlace={toggleMiseEnPlace}
          generatingPrep={generatingPrep}
          onGenerateMiseEnPlace={handleGenerateMiseEnPlaceForCookMode}
          onSaveMiseEnPlace={handleSaveMiseEnPlaceTasks}
          chat={sharedChatProps}
          onClose={closeCookMode}
        />
      )}

      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <Link to="/" className="inline-flex items-center gap-1 text-xs font-medium text-[#6B6056] hover:text-[#1F1B18]">
              <ArrowLeft className="h-3.5 w-3.5" /> Back to Cookbook
            </Link>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="font-display text-3xl font-semibold text-[#1F1B18]">{data.title}</h1>
              <select
                aria-label="Select recipe version"
                value={activeVer.id}
                onChange={(e) => handleSelectVersion(e.target.value)}
                className="max-w-full rounded-xl border border-[#E5DDD2] bg-white px-3 py-1.5 font-mono text-xs font-semibold text-[#C8553D] shadow-2xs focus:border-[#C8553D] focus:outline-none"
              >
                {detail.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.version_number}{v.label ? ` — ${v.label}` : ''}{v.id === detail.current_version_id ? ' (Active)' : ''}
                  </option>
                ))}
              </select>
            </div>
            {data.description && <p className="max-w-2xl text-sm text-[#6B6056]">{data.description}</p>}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="sage" onClick={openCookMode} icon={<ChefHat className="h-4 w-4" />}>
              {miseEnPlaceEnabled ? 'Prepare & Cook' : hasCookbookSteps ? 'Start Cooking' : 'Start Cooking (Prep as You Go)'}
            </Button>
            <Button variant="primary" onClick={() => openUpdatePage()} icon={<Plus className="h-4 w-4" />}>
              New Version
            </Button>
            {activeVer.diff_from_parent && (
              <Button
                variant={showInlineDiff ? 'softTerracotta' : 'secondary'}
                aria-expanded={showInlineDiff}
                onClick={() => setShowInlineDiff((v) => !v)}
                icon={<GitBranch className="h-4 w-4" />}
              >
                {showInlineDiff ? 'Hide Changes' : 'Show Changes'}
              </Button>
            )}
            {detail.versions.length >= 2 && (
              <Button
                variant="secondary"
                onClick={() => handleOpenCompare(detail.versions[0].id, detail.versions[detail.versions.length - 1].id)}
                icon={<GitCompare className="h-4 w-4" />}
              >
                Compare
              </Button>
            )}
            <Button variant="danger" size="icon" onClick={handleDeleteRecipe} disabled={deleteRecipeMutation.isPending} title="Delete recipe" aria-label="Delete recipe" icon={<Trash2 className="h-4 w-4" />} />
          </div>
        </div>

        {error && <Alert tone="error">{error}</Alert>}

        {comparePair && (
          <Card ref={compareContainerRef} shadow="md" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5DDD2] pb-3">
              <div className="flex flex-wrap items-center gap-2">
                <GitCompare className="h-4 w-4 text-[#C8553D]" />
                <span className="font-display text-lg font-semibold">Compare Versions</span>
                {[
                  { label: 'From version', value: comparePair.fromId, onChange: (v: string) => handleOpenCompare(v, comparePair.toId) },
                  { label: 'To version', value: comparePair.toId, onChange: (v: string) => handleOpenCompare(comparePair.fromId, v) },
                ].map((sel, i) => (
                  <span key={sel.label} className="inline-flex items-center gap-2">
                    {i === 1 && <span className="text-xs text-[#6B6056]">to</span>}
                    <select
                      aria-label={sel.label}
                      value={sel.value}
                      onChange={(e) => sel.onChange(e.target.value)}
                      className="rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-2.5 py-1 font-mono text-xs"
                    >
                      {detail.versions.map((v) => (
                        <option key={v.id} value={v.id}>v{v.version_number} {v.label ? `(${v.label})` : ''}</option>
                      ))}
                    </select>
                  </span>
                ))}
              </div>
              <Button variant="ghost" size="icon" onClick={() => setCompareState(null)} aria-label="Close comparison" icon={<X className="h-4 w-4" />} />
            </div>
            {compareQuery.isFetching && !compareQuery.data ? (
              <div className="h-24 animate-pulse rounded-xl bg-[#FAF7F2]" />
            ) : compareQuery.data ? (
              <DiffViewer diff={compareQuery.data.diff} fromLabel={`v${compareQuery.data.from_version.version_number}`} toLabel={`v${compareQuery.data.to_version.version_number}`} />
            ) : null}
          </Card>
        )}

        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-7">
            <RecipePhotoCard
              imageUrl={detail.image_url ?? null}
              alt={data.title}
              resetKey={detail.id}
              busyAction={thumbAction}
              canFetchFromSource={Boolean(safeSourceUrl)}
              onUploadFile={(file) => {
                if (file.size > 5 * 1024 * 1024) { setActionError('Photo must be 5 MB or smaller.'); return; }
                void runThumbAction('upload', (sig) => api.uploadRecipeThumbnail(detail.id, file, sig), 'Could not upload recipe photo.');
              }}
              onFetchFromSource={() => void runThumbAction('source', (sig) => api.fetchRecipeThumbnail(detail.id, {}, sig), 'Could not fetch recipe photo.')}
              onFetchFromUrl={(url) => void runThumbAction('url', (sig) => api.fetchRecipeThumbnail(detail.id, { source_url: url }, sig), 'Could not fetch recipe photo.')}
              onCancelUrlFetch={() => { thumbAbortRef.current?.abort(); thumbAbortRef.current = null; setThumbAction(null); }}
              onRemove={() => void runThumbAction('remove', (sig) => api.deleteRecipeThumbnail(detail.id, sig), 'Could not remove recipe photo.')}
            />

            {hasMetadata && (
              <Card padding="none" className="flex flex-wrap items-center gap-4 px-5 py-3.5 text-sm">
                {data.servings && <span className="inline-flex items-center gap-1.5 text-[#1F1B18]"><Users className="h-4 w-4 text-[#C8553D]" /><strong>{data.servings}</strong></span>}
                {data.prep_time_minutes != null && <span className="inline-flex items-center gap-1.5 text-[#1F1B18]"><Clock className="h-4 w-4 text-[#3D6B56]" />Prep: <strong>{data.prep_time_minutes}m</strong></span>}
                {data.cook_time_minutes != null && <span className="inline-flex items-center gap-1.5 text-[#1F1B18]"><Clock className="h-4 w-4 text-[#C8553D]" />Cook: <strong>{data.cook_time_minutes}m</strong></span>}
                {safeSourceUrl && (
                  <a href={safeSourceUrl} target="_blank" rel="noopener noreferrer" className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-[#C8553D] hover:underline">
                    Source <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </Card>
            )}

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

            <Card as="section" padding="lg" className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-xl font-semibold text-[#1F1B18]">Ingredients</h2>
                <span className="font-mono text-xs text-[#6B6056]">{data.ingredients.length} items</span>
              </div>
              {groupedIngredients.map(([group, items]) => (
                <div key={group} className="space-y-2">
                  {groupedIngredients.length > 1 && <h3 className="text-xs font-semibold uppercase tracking-wider text-[#6B6056]">{group}</h3>}
                  <ul className="divide-y divide-[#F2ECE3]">
                    {items.map((ing) => {
                      const qty = [ing.amount, ing.unit].filter(Boolean).join(' ');
                      const bowls = prepBowlData.ingredientBowls.get(ing.id) ?? [];
                      return (
                        <li key={ing.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-sm">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span>{qty && <strong className="font-semibold text-[#1F1B18]">{qty} </strong>}<span className="text-[#1F1B18]">{ing.item}</span></span>
                            {miseEnPlaceEnabled && bowls.map((b) => <BowlPill key={b.key} name={b.name} bowlLetter={b.bowlLetter} theme={b.theme} />)}
                          </span>
                          {ing.notes && <span className="text-right text-xs italic text-[#6B6056]">{ing.notes}</span>}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </Card>

            {miseEnPlaceEnabled && (
              <Card as="section" tone="sage" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ListChecks className="h-5 w-5 text-[#3D6B56]" />
                    <h2 className="font-display text-lg font-semibold text-[#1F1B18]">Prepare First</h2>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="softSage" size="xs" onClick={() => void handleGenerateAndSaveMiseEnPlace()} disabled={generatingPrep || syncingModes} icon={<Sparkles className="h-3.5 w-3.5" />}>
                      {generatingPrep ? 'Generating...' : data.prep_tasks.length > 0 ? 'Regenerate with AI' : 'Generate with AI'}
                    </Button>
                    <Button variant="sage" size="xs" onClick={openCookMode}>Start Preparing</Button>
                  </div>
                </div>
                {data.mode_sync_stale === 'mise_en_place' && (
                  <Alert tone="warning" size="sm" action={
                    <Button variant="amber" size="xs" onClick={() => void handleSyncStaleMode('cookbook')} disabled={syncingModes || generatingPrep} icon={<Sparkles className="h-3.5 w-3.5" />}>
                      {syncingModes ? 'Syncing...' : 'Sync with AI'}
                    </Button>
                  }>
                    Updated in <strong>Cookbook</strong> mode — Prep Bowls &amp; steps may be out of sync.
                  </Alert>
                )}
                {data.prep_tasks.length === 0 ? (
                  <p className="text-xs text-[#2E5443]">
                    No saved prep tasks yet — click <strong>Generate with AI</strong> or launch <strong>Prepare &amp; Cook</strong> to prepare from ingredient notes.
                  </p>
                ) : (
                  <PrepBowlGrid groups={prepBowlData.groups} hasBowls={prepBowlData.hasBowls} tasks={data.prep_tasks} />
                )}
              </Card>
            )}

            <Card as="section" padding="lg" className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-xl font-semibold text-[#1F1B18]">Method</h2>
                  {!miseEnPlaceEnabled && !useCookbookProse && <Badge tone="sage">Prep as You Go</Badge>}
                </div>
                {!miseEnPlaceEnabled && (
                  <Button variant="softSage" size="xs" onClick={() => void handleGenerateAndSaveMiseEnPlace()} disabled={generatingPrep || syncingModes} icon={<Sparkles className="h-3.5 w-3.5" />}>
                    {generatingPrep ? 'Generating...' : useCookbookProse ? 'Regenerate with AI' : 'Generate Cookbook Mode'}
                  </Button>
                )}
              </div>

              {useCookbookProse && data.mode_sync_stale === 'cookbook' && (
                <Alert tone="warning" size="sm" action={
                  <Button variant="amber" size="xs" onClick={() => void handleSyncStaleMode('mise_en_place')} disabled={syncingModes || generatingPrep} icon={<Sparkles className="h-3.5 w-3.5" />}>
                    {syncingModes ? 'Syncing...' : 'Sync with AI'}
                  </Button>
                }>
                  Updated in <strong>Prepare</strong> mode — Cookbook prose may be out of sync.
                </Alert>
              )}

              {!useCookbookProse && !miseEnPlaceEnabled && data.prep_tasks.length === 0 && (
                <p className="rounded-xl border border-dashed border-[#3D6B56]/30 bg-[#EFF5F2]/40 px-3.5 py-2.5 text-xs text-[#2E5443]">
                  Click <strong>Generate Cookbook Mode</strong> to create flowing cookbook prose verified against your Prep Bowls.
                </p>
              )}

              {!useCookbookProse && !miseEnPlaceEnabled && upfrontInlineGroups.length > 0 && (
                <div className="space-y-2.5 rounded-xl border border-[#3D6B56]/30 bg-[#EFF5F2]/65 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <ListChecks className="h-4 w-4 text-[#3D6B56]" />
                      <h3 className="text-sm font-semibold text-[#1F1B18]">Before You Start</h3>
                    </div>
                    {prepAsYouGoPlan.upfrontMinutes > 0 && (
                      <Badge tone="sage" mono>~{formatPrepMinutes(prepAsYouGoPlan.upfrontMinutes)} upfront</Badge>
                    )}
                  </div>
                  <p className="text-xs text-[#2E5443]">
                    Click <strong>Generate Cookbook Mode</strong> above to turn this into flowing cookbook-style steps verified against your ingredients.
                  </p>
                  <InlinePrepGroups groups={upfrontInlineGroups} />
                </div>
              )}

              <ol className="space-y-4">
                {(useCookbookProse ? cookbookSteps : data.steps).map((step, idx) => {
                  const inlinePrep = !useCookbookProse && !miseEnPlaceEnabled ? prepAsYouGoPlan.duringStepTasks.get(step.id) : undefined;
                  const inlineGroups = inlinePrep ? groupInlinePrepTasks(inlinePrep.tasks, prepAsYouGoPlan.bowlBadgeByTaskId) : [];
                  return (
                    <li key={step.id} className="flex items-start gap-3.5">
                      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[#E5DDD2] bg-[#FAF7F2] font-mono text-xs font-semibold text-[#C8553D]">
                        {idx + 1}
                      </span>
                      <div className="min-w-0 flex-1 space-y-2">
                        <p className={`${useCookbookProse ? 'text-[15px]' : 'text-sm'} leading-relaxed text-[#1F1B18]`}>
                          {useCookbookProse ? step.text : (
                            <StepTextWithBowls text={step.text} miseEnPlaceEnabled={miseEnPlaceEnabled} bowlByLetter={prepBowlData.bowlByLetter} />
                          )}
                        </p>
                        {step.timer_minutes != null && step.timer_minutes > 0 && (
                          <Badge mono><Clock className="h-3 w-3" /> {step.timer_minutes} min</Badge>
                        )}
                        {inlinePrep && inlineGroups.length > 0 && (
                          <WhileRunningPrepCard totalMinutes={inlinePrep.totalMinutes} timerMinutes={inlinePrep.timerMinutes}>
                            <InlinePrepGroups groups={inlineGroups} compact />
                          </WhileRunningPrepCard>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </Card>

            {detail.source_raw && (
              <Card tone="translucent" padding="none" className="px-5 py-3">
                <button type="button" aria-expanded={showRawSource} onClick={() => setShowRawSource((v) => !v)} className="text-xs font-semibold text-[#6B6056] hover:text-[#1F1B18]">
                  {showRawSource ? 'Hide original pasted source' : 'View original pasted source'}
                </button>
                {showRawSource && (
                  <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap rounded-xl bg-[#FAF7F2] p-3 text-xs text-[#6B6056]">
                    {detail.source_raw}
                  </pre>
                )}
              </Card>
            )}
          </div>

          <aside className="lg:col-span-5">
            <Card padding="sm" className="sticky top-20 flex flex-col lg:max-h-[calc(100vh-6rem)]">
              <SegmentedTabs
                className="mb-4 shrink-0"
                value={rightTab}
                onChange={setRightTab}
                items={[
                  { id: 'chat', label: 'Chef Chat', icon: <Bot className="h-3.5 w-3.5" />, count: chat.messages.length },
                  { id: 'notes', label: 'Notes', icon: <MessageSquareText className="h-3.5 w-3.5" />, count: detail.notes.length },
                  { id: 'history', label: 'Versions', icon: <History className="h-3.5 w-3.5" />, count: detail.versions.length },
                ]}
              />
              <div className="min-h-0 flex-1 overflow-y-auto">
                {rightTab === 'chat' && <ChatPanel {...sharedChatProps} />}
                {rightTab === 'notes' && (
                  <NotesPanel
                    notes={detail.notes}
                    activeVersionId={activeVer.id}
                    activeVersionNumber={activeVer.version_number}
                    nextVersionNumber={nextVersionNumber}
                    onAddNote={async (payload) => {
                      if (!id) return;
                      await api.createNote(id, payload);
                      await invalidateRecipe(id, true);
                    }}
                    onDeleteNote={async (noteId) => {
                      if (!id) return;
                      await api.deleteNote(noteId);
                      await invalidateRecipe(id, true);
                    }}
                    onDraftFromNotes={() => openUpdatePage('notes')}
                  />
                )}
                {rightTab === 'history' && (
                  <VersionTimeline
                    versions={detail.versions}
                    viewedVersionId={activeVer.id}
                    currentVersionId={detail.current_version_id}
                    deletingVersionId={deleteVersionMutation.isPending ? (deleteVersionMutation.variables?.ver.id ?? null) : null}
                    onSelectVersion={handleSelectVersion}
                    onActivateVersion={handleActivateVersion}
                    onDeleteVersion={handleDeleteVersion}
                    onCompareVersions={(aId, bId) => {
                      const verA = detail.versions.find((v) => v.id === aId);
                      const verB = detail.versions.find((v) => v.id === bId);
                      if (verA && verB && verA.version_number > verB.version_number) handleOpenCompare(bId, aId);
                      else handleOpenCompare(aId, bId);
                    }}
                  />
                )}
              </div>
            </Card>
          </aside>
        </div>
      </div>
    </>
  );
}
