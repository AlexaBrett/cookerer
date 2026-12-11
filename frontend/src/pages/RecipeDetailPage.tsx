import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bot,
  ChefHat,
  Clock,
  ExternalLink,
  GitBranch,
  GitCompare,
  History,
  ListChecks,
  MessageSquareText,
  Plus,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { ChatPanel } from '../components/ChatPanel';
import {
  CookModeView,
  type GeneratedMiseEnPlacePayload,
} from '../components/CookModeView';
import { DiffViewer } from '../components/DiffViewer';
import { InlinePrepGroups } from '../components/InlinePrepList';
import { NotesPanel } from '../components/NotesPanel';
import { PrepBowlGrid } from '../components/PrepBowlGrid';
import { RecipePhotoCard, type PhotoAction } from '../components/RecipePhotoCard';
import { StepTextWithBowls } from '../components/StepTextWithBowls';
import { VersionTimeline } from '../components/VersionTimeline';
import { Alert, Badge, BowlPill, Button, Card, SegmentedTabs } from '../components/ui';
import { useCookModeNavigation } from '../hooks/useCookModeNavigation';
import type {
  ChatContextSummary,
  ChatMessageOut,
  CompareVersionsOut,
  IngredientItem,
  RecipeData,
  RecipeDetailOut,
  VersionSummaryOut,
} from '../types/recipe';
import {
  buildPrepAsYouGoPlan,
  formatPrepMinutes,
  groupInlinePrepTasks,
  groupPrepTasksByBowl,
} from '../utils/prepBowls';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';
import { useSetRecipeHeaderActions } from '../utils/recipeHeaderContext';

function getSafeExternalUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function buildPrepVersionPayload(baseVersionId: string, baseData: RecipeData, res: GeneratedMiseEnPlacePayload) {
  const hasSteps = Boolean(res.steps && res.steps.length > 0);
  const hasCookbook = Boolean(res.cookbook_steps && res.cookbook_steps.length > 0);
  return {
    parent_version_id: baseVersionId,
    label: hasCookbook ? 'Prep Bowls & Cookbook' : 'Prep Bowls',
    change_summary: hasCookbook
      ? 'Updated lettered Prep Bowls, step references, and Cookbook prose method'
      : hasSteps
      ? 'Updated lettered Prep Bowls and step references'
      : 'Updated lettered Prep Bowls',
    data: {
      ...baseData,
      prep_tasks: res.prep_tasks.length > 0 ? res.prep_tasks : baseData.prep_tasks,
      ...(hasSteps ? { steps: res.steps! } : {}),
      ...(hasCookbook ? { cookbook_steps: res.cookbook_steps! } : {}),
      mode_sync_stale: '' as const,
    },
    set_as_current: true,
  };
}

export function RecipeDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const setRecipeHeaderActions = useSetRecipeHeaderActions();

  const [detail, setDetail] = useState<RecipeDetailOut | null>(null);
  const [viewedVersionId, setViewedVersionId] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [rightTab, setRightTab] = useState<'chat' | 'notes' | 'history'>('chat');
  const [showInlineDiff, setShowInlineDiff] = useState(false);
  const [showRawSource, setShowRawSource] = useState(false);
  const [miseEnPlaceEnabled, setMiseEnPlaceEnabled] = useMiseEnPlacePreference();

  const [deletingVersionId, setDeletingVersionId] = useState<string | null>(null);
  const [generatingPrep, setGeneratingPrep] = useState(false);
  const [syncingModes, setSyncingModes] = useState(false);
  const [thumbAction, setThumbAction] = useState<PhotoAction>(null);

  const [compareOpen, setCompareOpen] = useState(false);
  const [compareFromId, setCompareFromId] = useState('');
  const [compareToId, setCompareToId] = useState('');
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareResult, setCompareResult] = useState<CompareVersionsOut | null>(null);
  const compareContainerRef = useRef<HTMLDivElement | null>(null);

  const [chatMessages, setChatMessages] = useState<ChatMessageOut[]>([]);
  const [contextSummary, setContextSummary] = useState<ChatContextSummary | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const isStreamingRef = useRef(false);
  isStreamingRef.current = isStreaming;
  const [chatError, setChatError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);
  const chatLoadSeqRef = useRef(0);
  const compareSeqRef = useRef(0);
  const chatAbortRef = useRef<AbortController | null>(null);
  const prepAbortRef = useRef<AbortController | null>(null);
  const syncAbortRef = useRef<AbortController | null>(null);
  const thumbAbortRef = useRef<AbortController | null>(null);
  const activeRecipeIdRef = useRef(id);
  activeRecipeIdRef.current = id;
  const viewedVersionIdRef = useRef(viewedVersionId);
  viewedVersionIdRef.current = viewedVersionId;
  const locationStateRef = useRef(location.state);
  locationStateRef.current = location.state;

  const abortPrep = useCallback(() => {
    prepAbortRef.current?.abort();
    setGeneratingPrep(false);
  }, []);

  const abortInFlightRecipeTasks = useCallback(() => {
    chatAbortRef.current?.abort();
    prepAbortRef.current?.abort();
    syncAbortRef.current?.abort();
    setIsStreaming(false);
    setStreamingText('');
    setGeneratingPrep(false);
    setSyncingModes(false);
  }, []);

  const {
    cookStage,
    openCookMode,
    toggleMiseEnPlace,
    changeCookStage,
    closeCookMode,
  } = useCookModeNavigation(miseEnPlaceEnabled, setMiseEnPlaceEnabled, abortPrep);

  const loadRecipe = useCallback(
    async (targetVersionId?: string) => {
      if (!id) return;
      const seq = ++loadSeqRef.current;
      try {
        const res = await api.getRecipe(id, targetVersionId);
        if (seq !== loadSeqRef.current) return;
        setDetail(res);
        setViewedVersionId(res.active_version.id);
        setError(null);
      } catch (err) {
        if (seq === loadSeqRef.current) {
          setError(err instanceof Error ? err.message : 'Failed to load recipe.');
        }
      } finally {
        if (seq === loadSeqRef.current) setLoading(false);
      }
    },
    [id]
  );

  const loadChat = useCallback(
    async (targetVersionId?: string, opts?: { preserveMessagesWhileStreaming?: boolean }) => {
      if (!id) return;
      const seq = ++chatLoadSeqRef.current;
      try {
        const hist = await api.getChatHistory(id, targetVersionId);
        if (seq !== chatLoadSeqRef.current) return;
        setContextSummary(hist.context_summary);
        if (!(opts?.preserveMessagesWhileStreaming && isStreamingRef.current)) {
          setChatMessages(hist.messages);
        }
      } catch {
        // non-fatal
      }
    },
    [id]
  );

  useEffect(() => {
    abortInFlightRecipeTasks();
    thumbAbortRef.current?.abort();
    thumbAbortRef.current = null;
    compareSeqRef.current += 1;

    const rawState =
      locationStateRef.current && typeof locationStateRef.current === 'object'
        ? (locationStateRef.current as Record<string, unknown>)
        : null;
    const incomingVersionId =
      typeof rawState?.versionId === 'string' && rawState.versionId ? rawState.versionId : undefined;

    setDetail(null);
    setViewedVersionId(undefined);
    setError(null);
    setDeletingVersionId(null);
    setThumbAction(null);
    setCompareOpen(false);
    setCompareResult(null);
    setCompareLoading(false);
    setShowInlineDiff(rawState?.showDiff === true);
    setShowRawSource(false);
    setChatMessages([]);
    setContextSummary(null);
    setChatError(null);
    setLoading(true);
    void loadRecipe(incomingVersionId);
    void loadChat(incomingVersionId);

    return () => {
      chatAbortRef.current?.abort();
      prepAbortRef.current?.abort();
      syncAbortRef.current?.abort();
      thumbAbortRef.current?.abort();
      thumbAbortRef.current = null;
    };
  }, [id, loadRecipe, loadChat, abortInFlightRecipeTasks]);

  // Clear one-shot versionId/showDiff navigation state from history
  useEffect(() => {
    const rawState =
      location.state && typeof location.state === 'object'
        ? (location.state as Record<string, unknown>)
        : null;
    if (!rawState || (!('versionId' in rawState) && !('showDiff' in rawState))) return;
    const { versionId: _v, showDiff: _d, ...rest } = rawState;
    navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: true,
      state: Object.keys(rest).length > 0 ? rest : null,
    });
  }, [location.state, location.pathname, location.search, location.hash, navigate]);

  const openUpdatePage = useCallback(
    (draftSource?: 'chat' | 'notes', draftInstruction?: string) => {
      if (!id) return;
      const params = new URLSearchParams();
      if (viewedVersionIdRef.current) params.set('base', viewedVersionIdRef.current);
      if (draftSource) params.set('draft', draftSource);
      const qs = params.toString();
      const trimmed = draftInstruction?.trim();
      navigate(`/recipes/${encodeURIComponent(id)}/update${qs ? `?${qs}` : ''}`, {
        state: trimmed ? { draftInstruction: trimmed } : undefined,
      });
    },
    [id, navigate]
  );

  const handleSelectVersion = async (versionId: string) => {
    abortInFlightRecipeTasks();
    await Promise.all([loadRecipe(versionId), loadChat(versionId)]);
  };

  const handleActivateVersion = async (versionId: string) => {
    if (!id) return;
    const targetId = id;
    abortInFlightRecipeTasks();
    try {
      await api.activateVersion(targetId, versionId);
      if (activeRecipeIdRef.current !== targetId) return;
      await Promise.all([loadRecipe(versionId), loadChat(versionId)]);
    } catch (err) {
      if (activeRecipeIdRef.current === targetId) {
        setError(err instanceof Error ? err.message : 'Failed to set active version.');
      }
    }
  };

  const handleDeleteVersion = async (ver: VersionSummaryOut) => {
    if (!id || deletingVersionId !== null) return;
    const notesWarning =
      ver.notes_count > 0
        ? ` This will also delete ${ver.notes_count} cook note${ver.notes_count === 1 ? '' : 's'} attached to this version.`
        : '';
    if (!window.confirm(`Delete v${ver.version_number}${ver.label ? ` (${ver.label})` : ''}?${notesWarning}`)) {
      return;
    }

    const targetId = id;
    setDeletingVersionId(ver.id);
    setError(null);
    try {
      const res = await api.deleteVersion(targetId, ver.id);
      if (activeRecipeIdRef.current !== targetId) return;
      if (compareFromId === ver.id || compareToId === ver.id) {
        compareSeqRef.current += 1;
        setCompareOpen(false);
        setCompareResult(null);
        setCompareLoading(false);
      }
      const deletingViewed = viewedVersionIdRef.current === ver.id;
      if (deletingViewed) {
        abortInFlightRecipeTasks();
        setShowInlineDiff(false);
      }
      const nextVerId = deletingViewed ? res.current_version_id ?? undefined : viewedVersionIdRef.current;
      await Promise.all([
        loadRecipe(nextVerId),
        loadChat(nextVerId, deletingViewed ? undefined : { preserveMessagesWhileStreaming: true }),
      ]);
    } catch (err) {
      if (activeRecipeIdRef.current === targetId) {
        setError(err instanceof Error ? err.message : 'Failed to delete recipe version.');
      }
    } finally {
      if (activeRecipeIdRef.current === targetId) setDeletingVersionId(null);
    }
  };

  const handleGenerateMiseEnPlaceForCookMode = async (): Promise<GeneratedMiseEnPlacePayload | null> => {
    if (!id || !detail) return null;
    prepAbortRef.current?.abort();
    const controller = new AbortController();
    prepAbortRef.current = controller;
    setGeneratingPrep(true);
    try {
      const res = await api.generateMiseEnPlace(id, detail.active_version.id, controller.signal);
      return controller.signal.aborted ? null : res;
    } catch (err) {
      if ((err instanceof DOMException && err.name === 'AbortError') || controller.signal.aborted) return null;
      throw err;
    } finally {
      if (prepAbortRef.current === controller) setGeneratingPrep(false);
    }
  };

  const handleSaveMiseEnPlaceTasks = async (payload: GeneratedMiseEnPlacePayload) => {
    if (!id || !detail || (payload.prep_tasks.length === 0 && !payload.cookbook_steps?.length)) return;
    const targetId = id;
    const created = await api.createVersion(
      targetId,
      buildPrepVersionPayload(detail.active_version.id, detail.active_version.data, payload)
    );
    if (activeRecipeIdRef.current !== targetId) return;
    chatAbortRef.current?.abort();
    setIsStreaming(false);
    setStreamingText('');
    await Promise.all([loadRecipe(created.id), loadChat(created.id)]);
  };

  const handleGenerateAndSaveMiseEnPlace = async () => {
    if (!id || !detail) return;
    prepAbortRef.current?.abort();
    syncAbortRef.current?.abort();
    setSyncingModes(false);
    const controller = new AbortController();
    prepAbortRef.current = controller;
    const targetId = id;
    const baseVerId = detail.active_version.id;
    const baseData = detail.active_version.data;

    setGeneratingPrep(true);
    setError(null);
    try {
      const res = await api.generateMiseEnPlace(targetId, baseVerId, controller.signal);
      if (controller.signal.aborted || activeRecipeIdRef.current !== targetId) return;
      if (res.prep_tasks.length === 0 && !res.cookbook_steps?.length) {
        setError('AI did not return any prep tasks for this recipe.');
        return;
      }
      const created = await api.createVersion(
        targetId,
        buildPrepVersionPayload(baseVerId, baseData, res),
        controller.signal
      );
      if (controller.signal.aborted || activeRecipeIdRef.current !== targetId) return;
      chatAbortRef.current?.abort();
      setIsStreaming(false);
      setStreamingText('');
      await Promise.all([loadRecipe(created.id), loadChat(created.id)]);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!controller.signal.aborted && activeRecipeIdRef.current === targetId) {
        setError(err instanceof Error ? err.message : 'Failed to generate preparation tasks.');
      }
    } finally {
      if (prepAbortRef.current === controller) setGeneratingPrep(false);
    }
  };

  const handleSyncStaleMode = async (sourceMode: 'cookbook' | 'mise_en_place') => {
    if (!id || !detail) return;
    syncAbortRef.current?.abort();
    prepAbortRef.current?.abort();
    setGeneratingPrep(false);
    const controller = new AbortController();
    syncAbortRef.current = controller;
    const targetId = id;

    setSyncingModes(true);
    setError(null);
    try {
      const res = await api.syncModes(
        { data: detail.active_version.data, source_mode: sourceMode },
        controller.signal
      );
      if (controller.signal.aborted || activeRecipeIdRef.current !== targetId) return;
      const created = await api.createVersion(
        targetId,
        {
          parent_version_id: detail.active_version.id,
          label: sourceMode === 'cookbook' ? 'Synced Prep Bowls' : 'Synced Cookbook',
          change_summary:
            sourceMode === 'cookbook'
              ? 'Synced Prep Bowls & steps to match Cookbook prose'
              : 'Synced Cookbook prose to match Prep Bowls & steps',
          data: res.data,
          set_as_current: true,
        },
        controller.signal
      );
      if (controller.signal.aborted || activeRecipeIdRef.current !== targetId) return;
      chatAbortRef.current?.abort();
      setIsStreaming(false);
      setStreamingText('');
      await Promise.all([loadRecipe(created.id), loadChat(created.id)]);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!controller.signal.aborted && activeRecipeIdRef.current === targetId) {
        setError(err instanceof Error ? err.message : 'Failed to sync views with AI.');
      }
    } finally {
      if (syncAbortRef.current === controller) setSyncingModes(false);
    }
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
    setError(null);
    try {
      const updated = await fn(controller.signal);
      if (controller.signal.aborted || activeRecipeIdRef.current !== targetId) return;
      setDetail((prev) =>
        prev ? { ...prev, image_url: updated.image_url, updated_at: updated.updated_at } : updated
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!controller.signal.aborted && activeRecipeIdRef.current === targetId) {
        setError(err instanceof Error ? err.message : fallbackMsg);
      }
    } finally {
      if (thumbAbortRef.current === controller) {
        thumbAbortRef.current = null;
        setThumbAction(null);
      }
    }
  };

  const handleOpenCompare = async (fromId: string, toId: string) => {
    if (!id) return;
    const seq = ++compareSeqRef.current;
    setCompareFromId(fromId);
    setCompareToId(toId);
    setCompareOpen(true);
    setCompareLoading(true);
    setCompareResult(null);
    window.requestAnimationFrame(() =>
      compareContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    );
    try {
      const res = await api.compareVersions(id, fromId, toId);
      if (seq === compareSeqRef.current) setCompareResult(res);
    } catch (err) {
      if (seq === compareSeqRef.current) {
        setError(err instanceof Error ? err.message : 'Failed to compare versions.');
      }
    } finally {
      if (seq === compareSeqRef.current) setCompareLoading(false);
    }
  };

  const reloadNotesAndContext = async (targetId: string) => {
    if (activeRecipeIdRef.current !== targetId) return;
    const curVerId = viewedVersionIdRef.current;
    await Promise.all([
      loadRecipe(curVerId),
      loadChat(curVerId, { preserveMessagesWhileStreaming: true }),
    ]);
  };

  const handleSendChat = async (message: string) => {
    if (!id || !detail) return;
    chatAbortRef.current?.abort();
    const controller = new AbortController();
    chatAbortRef.current = controller;
    setChatError(null);
    setIsStreaming(true);
    setStreamingText('');

    const optimisticId = `temp-${Date.now()}`;
    setChatMessages((prev) => [
      ...prev,
      {
        id: optimisticId,
        recipe_id: id,
        version_id: detail.active_version.id,
        role: 'user',
        content: message,
        model_used: '',
        created_at: new Date().toISOString(),
      },
    ]);
    let confirmed = false;

    try {
      await api.streamChat(
        id,
        { message, version_id: detail.active_version.id },
        {
          onStart: (persistedUser, summary) => {
            if (controller.signal.aborted) return;
            confirmed = true;
            setContextSummary(summary);
            setChatMessages((prev) => prev.map((m) => (m.id === optimisticId ? persistedUser : m)));
          },
          onToken: (tok) => !controller.signal.aborted && setStreamingText((prev) => prev + tok),
          onDone: (msg) => !controller.signal.aborted && setChatMessages((prev) => [...prev, msg]),
          onError: (errMsg) => {
            if (controller.signal.aborted) return;
            if (!confirmed) setChatMessages((prev) => prev.filter((m) => m.id !== optimisticId));
            setChatError(errMsg);
          },
        },
        controller.signal
      );
    } finally {
      if (chatAbortRef.current === controller) {
        setIsStreaming(false);
        setStreamingText('');
      }
    }
  };

  const handleClearChat = async () => {
    if (!id) return;
    chatAbortRef.current?.abort();
    setIsStreaming(false);
    setStreamingText('');
    setChatError(null);
    try {
      await api.clearChatHistory(id);
      setChatMessages([]);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Failed to clear chat history.');
    }
  };

  const handleDeleteRecipe = async () => {
    if (!id || !detail || !window.confirm(`Delete "${detail.title}" and all its versions & notes?`)) return;
    try {
      await api.deleteRecipe(id);
      navigate('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete recipe.');
    }
  };

  const activeVer = detail?.active_version;

  useEffect(() => {
    setRecipeHeaderActions(!loading && detail && activeVer ? { onStartCooking: openCookMode } : null);
    return () => setRecipeHeaderActions(null);
  }, [loading, detail, activeVer, openCookMode, setRecipeHeaderActions]);

  const nextVersionNumber = useMemo(
    () => (detail?.versions.length ? Math.max(...detail.versions.map((v) => v.version_number), 0) + 1 : 2),
    [detail]
  );

  const parentVer = useMemo(
    () => (detail && activeVer?.parent_version_id ? detail.versions.find((v) => v.id === activeVer.parent_version_id) ?? null : null),
    [detail, activeVer]
  );

  const groupedIngredients = useMemo(() => {
    if (!activeVer) return [];
    const map = new Map<string, IngredientItem[]>();
    for (const ing of activeVer.data.ingredients) {
      const grp = ing.group.trim() || 'Ingredients';
      map.set(grp, [...(map.get(grp) ?? []), ing]);
    }
    return Array.from(map.entries());
  }, [activeVer]);

  const prepBowlData = useMemo(() => groupPrepTasksByBowl(activeVer?.data.prep_tasks ?? []), [activeVer]);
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
      <Alert tone="error" className="p-6">
        <p className="font-medium">{error || 'Recipe not found.'}</p>
        <Link to="/" className="mt-3 inline-block text-sm underline">
          Back to Cookbook
        </Link>
      </Alert>
    );
  }

  const data = activeVer.data;
  const cookbookSteps = data.cookbook_steps ?? [];
  const hasCookbookSteps = cookbookSteps.length > 0;
  const useCookbookProse = !miseEnPlaceEnabled && hasCookbookSteps;
  const hasMetadata = Boolean(
    data.servings || data.prep_time_minutes != null || data.cook_time_minutes != null || safeSourceUrl
  );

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
          chat={{
            messages: chatMessages,
            contextSummary,
            streamingText,
            isStreaming,
            error: chatError,
            onSend: handleSendChat,
            onClear: handleClearChat,
            onDraftFromChat: (instruction) => openUpdatePage('chat', instruction),
            draftSuggestionTitle: `Suggested update for v${nextVersionNumber}`,
            draftSuggestionActionLabel: `Open Update Screen & Draft v${nextVersionNumber}`,
          }}
          onClose={closeCookMode}
        />
      )}

      <div className="space-y-6">
        {/* Top Navigation & Actions */}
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
                onChange={(e) => void handleSelectVersion(e.target.value)}
                className="max-w-full rounded-xl border border-[#E5DDD2] bg-white px-3 py-1.5 font-mono text-xs font-semibold text-[#C8553D] shadow-2xs focus:border-[#C8553D] focus:outline-none"
              >
                {detail.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.version_number}
                    {v.label ? ` — ${v.label}` : ''}
                    {v.id === detail.current_version_id ? ' (Active)' : ''}
                  </option>
                ))}
              </select>
            </div>
            {data.description && <p className="max-w-2xl text-sm text-[#6B6056]">{data.description}</p>}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="sage" onClick={openCookMode} icon={<ChefHat className="h-4 w-4" />}>
              {miseEnPlaceEnabled
                ? 'Prepare & Cook'
                : hasCookbookSteps
                ? 'Start Cooking'
                : 'Start Cooking (Prep as You Go)'}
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
                onClick={() =>
                  void handleOpenCompare(
                    detail.versions[0].id,
                    detail.versions[detail.versions.length - 1].id
                  )
                }
                icon={<GitCompare className="h-4 w-4" />}
              >
                Compare
              </Button>
            )}
            <Button
              variant="danger"
              size="icon"
              onClick={() => void handleDeleteRecipe()}
              title="Delete recipe"
              aria-label="Delete recipe"
              icon={<Trash2 className="h-4 w-4" />}
            />
          </div>
        </div>

        {error && <Alert tone="error">{error}</Alert>}

        {compareOpen && (
          <Card ref={compareContainerRef} className="space-y-4 shadow-md">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5DDD2] pb-3">
              <div className="flex flex-wrap items-center gap-2">
                <GitCompare className="h-4 w-4 text-[#C8553D]" />
                <span className="font-display text-lg font-semibold">Compare Versions</span>
                {[
                  { label: 'From version', value: compareFromId, onChange: (v: string) => void handleOpenCompare(v, compareToId) },
                  { label: 'To version', value: compareToId, onChange: (v: string) => void handleOpenCompare(compareFromId, v) },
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
                        <option key={v.id} value={v.id}>
                          v{v.version_number} {v.label ? `(${v.label})` : ''}
                        </option>
                      ))}
                    </select>
                  </span>
                ))}
              </div>
              <Button variant="ghost" size="icon" onClick={() => setCompareOpen(false)} aria-label="Close comparison" icon={<X className="h-4 w-4" />} />
            </div>
            {compareLoading ? (
              <div className="h-24 animate-pulse rounded-xl bg-[#FAF7F2]" />
            ) : compareResult ? (
              <DiffViewer
                diff={compareResult.diff}
                fromLabel={`v${compareResult.from_version.version_number}`}
                toLabel={`v${compareResult.to_version.version_number}`}
              />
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
                if (file.size > 5 * 1024 * 1024) {
                  setError('Photo must be 5 MB or smaller.');
                  return;
                }
                void runThumbAction('upload', (sig) => api.uploadRecipeThumbnail(detail.id, file, sig), 'Could not upload recipe photo.');
              }}
              onFetchFromSource={() =>
                void runThumbAction('source', (sig) => api.fetchRecipeThumbnail(detail.id, {}, sig), 'Could not fetch recipe photo.')
              }
              onFetchFromUrl={(url) =>
                void runThumbAction('url', (sig) => api.fetchRecipeThumbnail(detail.id, { source_url: url }, sig), 'Could not fetch recipe photo.')
              }
              onCancelUrlFetch={() => {
                thumbAbortRef.current?.abort();
                thumbAbortRef.current = null;
                setThumbAction(null);
              }}
              onRemove={() =>
                void runThumbAction('remove', (sig) => api.deleteRecipeThumbnail(detail.id, sig), 'Could not remove recipe photo.')
              }
            />

            {hasMetadata && (
              <Card padding="none" className="flex flex-wrap items-center gap-4 px-5 py-3.5 text-sm">
                {data.servings && (
                  <span className="inline-flex items-center gap-1.5 text-[#1F1B18]">
                    <Users className="h-4 w-4 text-[#C8553D]" />
                    <strong>{data.servings}</strong>
                  </span>
                )}
                {data.prep_time_minutes != null && (
                  <span className="inline-flex items-center gap-1.5 text-[#1F1B18]">
                    <Clock className="h-4 w-4 text-[#3D6B56]" />
                    Prep: <strong>{data.prep_time_minutes}m</strong>
                  </span>
                )}
                {data.cook_time_minutes != null && (
                  <span className="inline-flex items-center gap-1.5 text-[#1F1B18]">
                    <Clock className="h-4 w-4 text-[#C8553D]" />
                    Cook: <strong>{data.cook_time_minutes}m</strong>
                  </span>
                )}
                {safeSourceUrl && (
                  <a
                    href={safeSourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-[#C8553D] hover:underline"
                  >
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

            {/* Ingredients */}
            <Card as="section" padding="lg" className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-xl font-semibold text-[#1F1B18]">Ingredients</h2>
                <span className="font-mono text-xs text-[#6B6056]">{data.ingredients.length} items</span>
              </div>
              {groupedIngredients.map(([group, items]) => (
                <div key={group} className="space-y-2">
                  {groupedIngredients.length > 1 && (
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[#6B6056]">{group}</h3>
                  )}
                  <ul className="divide-y divide-[#F2ECE3]">
                    {items.map((ing) => {
                      const qty = [ing.amount, ing.unit].filter(Boolean).join(' ');
                      const bowls = prepBowlData.ingredientBowls.get(ing.id) ?? [];
                      return (
                        <li key={ing.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-sm">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span>
                              {qty && <strong className="font-semibold text-[#1F1B18]">{qty} </strong>}
                              <span className="text-[#1F1B18]">{ing.item}</span>
                            </span>
                            {miseEnPlaceEnabled &&
                              bowls.map((b) => (
                                <BowlPill key={b.key} name={b.name} bowlLetter={b.bowlLetter} theme={b.theme} />
                              ))}
                          </span>
                          {ing.notes && <span className="text-right text-xs italic text-[#6B6056]">{ing.notes}</span>}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </Card>

            {/* Prepare First Preview Card */}
            {miseEnPlaceEnabled && (
              <Card as="section" tone="sage" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ListChecks className="h-5 w-5 text-[#3D6B56]" />
                    <h2 className="font-display text-lg font-semibold text-[#1F1B18]">Prepare First</h2>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="softSage"
                      size="xs"
                      onClick={() => void handleGenerateAndSaveMiseEnPlace()}
                      disabled={generatingPrep || syncingModes}
                      icon={<Sparkles className="h-3.5 w-3.5" />}
                    >
                      {generatingPrep ? 'Generating...' : data.prep_tasks.length > 0 ? 'Regenerate with AI' : 'Generate with AI'}
                    </Button>
                    <Button variant="sage" size="xs" onClick={openCookMode}>
                      Start Preparing
                    </Button>
                  </div>
                </div>

                {data.mode_sync_stale === 'mise_en_place' && (
                  <Alert
                    tone="warning"
                    className="text-xs"
                    action={
                      <Button
                        variant="amber"
                        size="xs"
                        onClick={() => void handleSyncStaleMode('cookbook')}
                        disabled={syncingModes || generatingPrep}
                        icon={<Sparkles className="h-3.5 w-3.5" />}
                      >
                        {syncingModes ? 'Syncing...' : 'Sync with AI'}
                      </Button>
                    }
                  >
                    Updated in <strong>Cookbook</strong> mode — Prep Bowls &amp; steps may be out of sync.
                  </Alert>
                )}

                {data.prep_tasks.length === 0 ? (
                  <p className="text-xs text-[#2E5443]">
                    No saved prep tasks yet — click <strong>Generate with AI</strong> or launch{' '}
                    <strong>Prepare &amp; Cook</strong> to prepare from ingredient notes.
                  </p>
                ) : (
                  <PrepBowlGrid groups={prepBowlData.groups} hasBowls={prepBowlData.hasBowls} tasks={data.prep_tasks} />
                )}
              </Card>
            )}

            {/* Method / Steps */}
            <Card as="section" padding="lg" className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-xl font-semibold text-[#1F1B18]">Method</h2>
                  {!miseEnPlaceEnabled && !useCookbookProse && <Badge tone="sage">Prep as You Go</Badge>}
                </div>
                {!miseEnPlaceEnabled && (
                  <Button
                    variant="softSage"
                    size="xs"
                    onClick={() => void handleGenerateAndSaveMiseEnPlace()}
                    disabled={generatingPrep || syncingModes}
                    icon={<Sparkles className="h-3.5 w-3.5" />}
                  >
                    {generatingPrep ? 'Generating...' : useCookbookProse ? 'Regenerate with AI' : 'Generate Cookbook Mode'}
                  </Button>
                )}
              </div>

              {useCookbookProse && data.mode_sync_stale === 'cookbook' && (
                <Alert
                  tone="warning"
                  className="text-xs"
                  action={
                    <Button
                      variant="amber"
                      size="xs"
                      onClick={() => void handleSyncStaleMode('mise_en_place')}
                      disabled={syncingModes || generatingPrep}
                      icon={<Sparkles className="h-3.5 w-3.5" />}
                    >
                      {syncingModes ? 'Syncing...' : 'Sync with AI'}
                    </Button>
                  }
                >
                  Updated in <strong>Prepare</strong> mode — Cookbook prose may be out of sync.
                </Alert>
              )}

              {useCookbookProse ? (
                <ol className="space-y-4">
                  {cookbookSteps.map((step, idx) => (
                    <li key={step.id} className="flex items-start gap-3.5">
                      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[#E5DDD2] bg-[#FAF7F2] font-mono text-xs font-semibold text-[#C8553D]">
                        {idx + 1}
                      </span>
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <p className="text-[15px] leading-relaxed text-[#1F1B18]">{step.text}</p>
                        {step.timer_minutes != null && step.timer_minutes > 0 && (
                          <Badge mono>
                            <Clock className="h-3 w-3" /> {step.timer_minutes} min
                          </Badge>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              ) : (
                <>
                  {!miseEnPlaceEnabled && data.prep_tasks.length === 0 && (
                    <p className="rounded-xl border border-dashed border-[#3D6B56]/30 bg-[#EFF5F2]/40 px-3.5 py-2.5 text-xs text-[#2E5443]">
                      Click <strong>Generate Cookbook Mode</strong> to create flowing cookbook prose verified against your Prep Bowls.
                    </p>
                  )}

                  {!miseEnPlaceEnabled && upfrontInlineGroups.length > 0 && (
                    <div className="space-y-2.5 rounded-xl border border-[#3D6B56]/30 bg-[#EFF5F2]/65 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <ListChecks className="h-4 w-4 text-[#3D6B56]" />
                          <h3 className="text-sm font-semibold text-[#1F1B18]">Before You Start</h3>
                        </div>
                        {prepAsYouGoPlan.upfrontMinutes > 0 && (
                          <Badge tone="sage" mono>
                            ~{formatPrepMinutes(prepAsYouGoPlan.upfrontMinutes)} upfront
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-[#2E5443]">
                        Click <strong>Generate Cookbook Mode</strong> above to turn this into flowing cookbook-style steps verified against your ingredients.
                      </p>
                      <InlinePrepGroups groups={upfrontInlineGroups} />
                    </div>
                  )}

                  <ol className="space-y-4">
                    {data.steps.map((step, idx) => {
                      const inlinePrep = !miseEnPlaceEnabled ? prepAsYouGoPlan.duringStepTasks.get(step.id) : undefined;
                      const inlineGroups = inlinePrep
                        ? groupInlinePrepTasks(inlinePrep.tasks, prepAsYouGoPlan.bowlBadgeByTaskId)
                        : [];
                      return (
                        <li key={step.id} className="flex items-start gap-3.5">
                          <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[#E5DDD2] bg-[#FAF7F2] font-mono text-xs font-semibold text-[#C8553D]">
                            {idx + 1}
                          </span>
                          <div className="min-w-0 flex-1 space-y-2">
                            <p className="text-sm leading-relaxed text-[#1F1B18]">
                              <StepTextWithBowls
                                text={step.text}
                                miseEnPlaceEnabled={miseEnPlaceEnabled}
                                bowlByLetter={prepBowlData.bowlByLetter}
                              />
                            </p>
                            {step.timer_minutes != null && step.timer_minutes > 0 && (
                              <Badge mono>
                                <Clock className="h-3 w-3" /> {step.timer_minutes} min
                              </Badge>
                            )}
                            {inlinePrep && inlineGroups.length > 0 && (
                              <div className="space-y-1.5 rounded-xl border border-[#3D6B56]/30 bg-[#EFF5F2]/70 p-3">
                                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#2E5443]">
                                    <Clock className="h-3.5 w-3.5" /> While this runs — prep next
                                  </span>
                                  <Badge tone="sage" mono>
                                    ~{formatPrepMinutes(inlinePrep.totalMinutes)} prep / {formatPrepMinutes(inlinePrep.timerMinutes)} gap
                                  </Badge>
                                </div>
                                <InlinePrepGroups groups={inlineGroups} compact />
                              </div>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                </>
              )}
            </Card>

            {detail.source_raw && (
              <Card padding="none" className="bg-white/70 px-5 py-3">
                <button
                  type="button"
                  aria-expanded={showRawSource}
                  onClick={() => setShowRawSource((v) => !v)}
                  className="text-xs font-semibold text-[#6B6056] hover:text-[#1F1B18]"
                >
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

          {/* Right Workspace: Chef Chat, Cook Notes, Version History */}
          <aside className="lg:col-span-5">
            <Card padding="sm" className="sticky top-20 flex flex-col lg:max-h-[calc(100vh-6rem)]">
              <SegmentedTabs
                className="mb-4 shrink-0"
                value={rightTab}
                onChange={setRightTab}
                items={[
                  { id: 'chat', label: 'Chef Chat', icon: <Bot className="h-3.5 w-3.5" />, count: chatMessages.length },
                  { id: 'notes', label: 'Notes', icon: <MessageSquareText className="h-3.5 w-3.5" />, count: detail.notes.length },
                  { id: 'history', label: 'Versions', icon: <History className="h-3.5 w-3.5" />, count: detail.versions.length },
                ]}
              />

              <div className="min-h-0 flex-1 overflow-y-auto">
                {rightTab === 'chat' && (
                  <ChatPanel
                    messages={chatMessages}
                    contextSummary={contextSummary}
                    streamingText={streamingText}
                    isStreaming={isStreaming}
                    error={chatError}
                    onSend={handleSendChat}
                    onClear={handleClearChat}
                    onDraftFromChat={(instruction) => openUpdatePage('chat', instruction)}
                    draftSuggestionTitle={`Suggested update for v${nextVersionNumber}`}
                    draftSuggestionActionLabel={`Open Update Screen & Draft v${nextVersionNumber}`}
                  />
                )}
                {rightTab === 'notes' && (
                  <NotesPanel
                    notes={detail.notes}
                    activeVersionId={activeVer.id}
                    activeVersionNumber={activeVer.version_number}
                    nextVersionNumber={nextVersionNumber}
                    onAddNote={async (payload) => {
                      if (!id) return;
                      await api.createNote(id, payload);
                      await reloadNotesAndContext(id);
                    }}
                    onDeleteNote={async (noteId) => {
                      if (!id) return;
                      await api.deleteNote(noteId);
                      await reloadNotesAndContext(id);
                    }}
                    onDraftFromNotes={() => openUpdatePage('notes')}
                  />
                )}
                {rightTab === 'history' && (
                  <VersionTimeline
                    versions={detail.versions}
                    viewedVersionId={activeVer.id}
                    currentVersionId={detail.current_version_id}
                    deletingVersionId={deletingVersionId}
                    onSelectVersion={handleSelectVersion}
                    onActivateVersion={handleActivateVersion}
                    onDeleteVersion={handleDeleteVersion}
                    onCompareVersions={(aId, bId) => {
                      const verA = detail.versions.find((v) => v.id === aId);
                      const verB = detail.versions.find((v) => v.id === bId);
                      void (verA && verB && verA.version_number > verB.version_number
                        ? handleOpenCompare(bId, aId)
                        : handleOpenCompare(aId, bId));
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
