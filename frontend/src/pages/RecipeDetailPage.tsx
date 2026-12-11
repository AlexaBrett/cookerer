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
  ImagePlus,
  Link2,
  ListChecks,
  Loader2,
  MessageSquareText,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { ChatPanel } from '../components/ChatPanel';
import {
  CookModeView,
  type CookStage,
  type GeneratedMiseEnPlacePayload,
} from '../components/CookModeView';
import { DiffViewer } from '../components/DiffViewer';
import { NotesPanel } from '../components/NotesPanel';
import { StepTextWithBowls } from '../components/StepTextWithBowls';
import { VersionTimeline } from '../components/VersionTimeline';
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
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // invalid URL
  }
  return null;
}

interface CookHistoryState {
  cookOrigin?: 'recipe' | 'direct';
  cookDepth?: number;
  pushedFromPrep?: boolean;
}

function getCookHistoryState(raw: unknown): CookHistoryState {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  return {
    cookOrigin: obj.cookOrigin === 'recipe' || obj.cookOrigin === 'direct' ? obj.cookOrigin : undefined,
    cookDepth:
      typeof obj.cookDepth === 'number' && Number.isInteger(obj.cookDepth) && obj.cookDepth >= 0
        ? obj.cookDepth
        : undefined,
    pushedFromPrep: typeof obj.pushedFromPrep === 'boolean' ? obj.pushedFromPrep : undefined,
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

  const cookStage: CookStage | null = useMemo(() => {
    const mode = new URLSearchParams(location.search).get('mode');
    return mode === 'prep' || mode === 'cook' ? mode : null;
  }, [location.search]);
  const cookModeOpen = cookStage !== null;
  const cookHistory = useMemo(() => getCookHistoryState(location.state), [location.state]);

  // Version management & prep generation state
  const [deletingVersionId, setDeletingVersionId] = useState<string | null>(null);
  const [generatingPrep, setGeneratingPrep] = useState(false);
  const [syncingModes, setSyncingModes] = useState(false);
  const [thumbAction, setThumbAction] = useState<'upload' | 'source' | 'url' | 'remove' | null>(
    null
  );
  const updatingThumb = thumbAction !== null;
  const [thumbLoadFailed, setThumbLoadFailed] = useState(false);
  const [showPhotoUrlInput, setShowPhotoUrlInput] = useState(false);
  const [photoUrlInput, setPhotoUrlInput] = useState('');
  const photoFileInputRef = useRef<HTMLInputElement | null>(null);

  // Arbitrary Version Comparison Panel
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareFromId, setCompareFromId] = useState('');
  const [compareToId, setCompareToId] = useState('');
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareResult, setCompareResult] = useState<CompareVersionsOut | null>(null);
  const compareContainerRef = useRef<HTMLDivElement | null>(null);

  // Chat state + AbortController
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
        if (seq !== loadSeqRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load recipe.');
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

  const buildModeUrl = useCallback(
    (mode: CookStage | null) => {
      const params = new URLSearchParams(location.search);
      if (mode) {
        params.set('mode', mode);
      } else {
        params.delete('mode');
      }
      const search = params.toString();
      return `${location.pathname}${search ? `?${search}` : ''}${location.hash}`;
    },
    [location.pathname, location.search, location.hash]
  );

  const getRouterHistoryIdx = () =>
    typeof window.history.state?.idx === 'number' ? window.history.state.idx : 0;

  const pendingCookNavKeyRef = useRef<string | null>(null);
  useEffect(() => {
    pendingCookNavKeyRef.current = null;
  }, [location.key]);

  const handleOpenCookMode = useCallback(() => {
    if (cookModeOpen || pendingCookNavKeyRef.current === location.key) return;
    pendingCookNavKeyRef.current = location.key;
    navigate(buildModeUrl(miseEnPlaceEnabled ? 'prep' : 'cook'), {
      state: {
        cookOrigin: 'recipe',
        cookDepth: 1,
        pushedFromPrep: false,
      } satisfies CookHistoryState,
    });
  }, [cookModeOpen, miseEnPlaceEnabled, location.key, navigate, buildModeUrl]);

  const handleToggleMiseEnPlace = useCallback(
    (enabled: boolean) => {
      setMiseEnPlaceEnabled(enabled);
      if (!enabled && cookStage === 'prep') {
        if (pendingCookNavKeyRef.current === location.key) return;
        pendingCookNavKeyRef.current = location.key;
        navigate(buildModeUrl('cook'), {
          replace: true,
          state: {
            cookOrigin: cookHistory.cookOrigin ?? 'direct',
            cookDepth: cookHistory.cookDepth ?? 0,
            pushedFromPrep: false,
          } satisfies CookHistoryState,
        });
      }
    },
    [setMiseEnPlaceEnabled, cookStage, cookHistory, location.key, navigate, buildModeUrl]
  );

  const handleChangeCookStage = useCallback(
    (nextStage: CookStage) => {
      if (nextStage === cookStage || pendingCookNavKeyRef.current === location.key) return;
      pendingCookNavKeyRef.current = location.key;
      if (nextStage === 'cook') {
        const nextOrigin = cookHistory.cookOrigin ?? 'direct';
        const nextDepth = (cookHistory.cookDepth ?? 0) + 1;
        navigate(buildModeUrl('cook'), {
          state: {
            cookOrigin: nextOrigin,
            cookDepth: nextDepth,
            pushedFromPrep: true,
          } satisfies CookHistoryState,
        });
        return;
      }
      // Returning to Mise en Place from Cook: pop the pushed cook entry when present
      // so pressing Back from Mise en Place goes cleanly to the recipe.
      if (cookHistory.pushedFromPrep && getRouterHistoryIdx() >= 1) {
        navigate(-1);
      } else {
        navigate(buildModeUrl('prep'), {
          replace: true,
          state: {
            cookOrigin: cookHistory.cookOrigin ?? 'direct',
            cookDepth: cookHistory.cookDepth ?? 0,
          } satisfies CookHistoryState,
        });
      }
    },
    [cookStage, cookHistory, location.key, navigate, buildModeUrl]
  );

  const handleCloseCookMode = useCallback(() => {
    if (pendingCookNavKeyRef.current === location.key) return;
    pendingCookNavKeyRef.current = location.key;
    prepAbortRef.current?.abort();
    setGeneratingPrep(false);
    const depth = cookHistory.cookDepth ?? 0;
    if (cookHistory.cookOrigin === 'recipe' && depth > 0 && getRouterHistoryIdx() >= depth) {
      navigate(-depth);
    } else {
      navigate(buildModeUrl(null), { replace: true });
    }
  }, [cookHistory, location.key, navigate, buildModeUrl]);

  // Reconcile if URL lands on ?mode=prep while Mise en Place is Off (e.g., mid-cook toggle +
  // browser Back, direct ?mode=prep URL, or cross-tab Settings toggle).
  const prevCookStageRef = useRef<CookStage | null>(cookStage);
  useEffect(() => {
    const prevStage = prevCookStageRef.current;
    prevCookStageRef.current = cookStage;

    if (cookStage === 'prep' && !miseEnPlaceEnabled) {
      if (pendingCookNavKeyRef.current === location.key) return;
      pendingCookNavKeyRef.current = location.key;
      if (prevStage === 'cook') {
        const depth = cookHistory.cookDepth ?? 0;
        if (cookHistory.cookOrigin === 'recipe' && depth > 0 && getRouterHistoryIdx() >= depth) {
          navigate(-depth);
        } else {
          navigate(buildModeUrl(null), { replace: true });
        }
      } else {
        navigate(buildModeUrl('cook'), {
          replace: true,
          state: {
            cookOrigin: cookHistory.cookOrigin ?? 'direct',
            cookDepth: cookHistory.cookDepth ?? 0,
            pushedFromPrep: false,
          } satisfies CookHistoryState,
        });
      }
    }
  }, [cookStage, miseEnPlaceEnabled, cookHistory, location.key, navigate, buildModeUrl]);

  // Also abort any in-flight prep generation when Cook Mode closes via browser Back
  const prevCookModeOpenRef = useRef(cookModeOpen);
  useEffect(() => {
    if (prevCookModeOpenRef.current && !cookModeOpen) {
      prepAbortRef.current?.abort();
      setGeneratingPrep(false);
    }
    prevCookModeOpenRef.current = cookModeOpen;
  }, [cookModeOpen]);

  // Reset transient state & abort any in-flight requests when switching recipes or unmounting
  useEffect(() => {
    chatAbortRef.current?.abort();
    prepAbortRef.current?.abort();
    syncAbortRef.current?.abort();
    thumbAbortRef.current?.abort();
    thumbAbortRef.current = null;
    compareSeqRef.current += 1;
    const rawState =
      locationStateRef.current && typeof locationStateRef.current === 'object'
        ? (locationStateRef.current as Record<string, unknown>)
        : null;
    const incomingVersionId =
      typeof rawState?.versionId === 'string' && rawState.versionId ? rawState.versionId : undefined;
    const incomingShowDiff = rawState?.showDiff === true;

    setDetail(null);
    setViewedVersionId(undefined);
    setError(null);
    setDeletingVersionId(null);
    setGeneratingPrep(false);
    setSyncingModes(false);
    setThumbAction(null);
    setThumbLoadFailed(false);
    setShowPhotoUrlInput(false);
    setPhotoUrlInput('');
    setCompareOpen(false);
    setCompareResult(null);
    setCompareLoading(false);
    setShowInlineDiff(incomingShowDiff);
    setShowRawSource(false);
    setChatMessages([]);
    setContextSummary(null);
    setChatError(null);
    setIsStreaming(false);
    setStreamingText('');
    setLoading(true);
    loadRecipe(incomingVersionId);
    loadChat(incomingVersionId);

    return () => {
      chatAbortRef.current?.abort();
      prepAbortRef.current?.abort();
      syncAbortRef.current?.abort();
      thumbAbortRef.current?.abort();
      thumbAbortRef.current = null;
    };
  }, [id, loadRecipe, loadChat]);

  // Clear one-shot versionId/showDiff navigation state from history so refresh never re-loads a deleted version
  useEffect(() => {
    const rawState =
      location.state && typeof location.state === 'object'
        ? (location.state as Record<string, unknown>)
        : null;
    if (!rawState || (!('versionId' in rawState) && !('showDiff' in rawState))) {
      return;
    }
    const { versionId: _v, showDiff: _d, ...rest } = rawState;
    const nextState = Object.keys(rest).length > 0 ? rest : null;
    navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: true,
      state: nextState,
    });
  }, [location.state, location.pathname, location.search, location.hash, navigate]);

  const openUpdatePage = useCallback(
    (draftSource?: 'chat' | 'notes', draftInstruction?: string) => {
      if (!id) return;
      const params = new URLSearchParams();
      const baseId = viewedVersionIdRef.current;
      if (baseId) params.set('base', baseId);
      if (draftSource) params.set('draft', draftSource);
      const qs = params.toString();
      const trimmedInstruction = draftInstruction?.trim();
      navigate(`/recipes/${encodeURIComponent(id)}/update${qs ? `?${qs}` : ''}`, {
        state: trimmedInstruction ? { draftInstruction: trimmedInstruction } : undefined,
      });
    },
    [id, navigate]
  );

  const handleSelectVersion = async (versionId: string) => {
    chatAbortRef.current?.abort();
    prepAbortRef.current?.abort();
    syncAbortRef.current?.abort();
    setIsStreaming(false);
    setStreamingText('');
    setGeneratingPrep(false);
    setSyncingModes(false);
    await Promise.all([loadRecipe(versionId), loadChat(versionId)]);
  };

  const handleActivateVersion = async (versionId: string) => {
    if (!id) return;
    const targetRecipeId = id;
    chatAbortRef.current?.abort();
    prepAbortRef.current?.abort();
    syncAbortRef.current?.abort();
    setIsStreaming(false);
    setStreamingText('');
    setGeneratingPrep(false);
    setSyncingModes(false);
    try {
      await api.activateVersion(targetRecipeId, versionId);
      if (activeRecipeIdRef.current !== targetRecipeId) return;
      await Promise.all([loadRecipe(versionId), loadChat(versionId)]);
    } catch (err) {
      if (activeRecipeIdRef.current !== targetRecipeId) return;
      setError(err instanceof Error ? err.message : 'Failed to set active version.');
    }
  };

  const handleDeleteVersion = async (ver: VersionSummaryOut) => {
    if (!id || deletingVersionId !== null) return;
    const labelText = ver.label ? ` (${ver.label})` : '';
    const notesWarning =
      ver.notes_count > 0
        ? ` This will also delete ${ver.notes_count} cook note${
            ver.notes_count === 1 ? '' : 's'
          } attached to this version.`
        : '';
    if (!window.confirm(`Delete v${ver.version_number}${labelText}?${notesWarning}`)) return;

    const targetRecipeId = id;
    setDeletingVersionId(ver.id);
    setError(null);
    try {
      const res = await api.deleteVersion(targetRecipeId, ver.id);
      if (activeRecipeIdRef.current !== targetRecipeId) return;

      if (compareFromId === ver.id || compareToId === ver.id) {
        compareSeqRef.current += 1;
        setCompareOpen(false);
        setCompareResult(null);
        setCompareLoading(false);
      }

      const deletingViewed = viewedVersionIdRef.current === ver.id;
      if (deletingViewed) {
        chatAbortRef.current?.abort();
        prepAbortRef.current?.abort();
        syncAbortRef.current?.abort();
        setIsStreaming(false);
        setStreamingText('');
        setGeneratingPrep(false);
        setSyncingModes(false);
        setShowInlineDiff(false);
      }

      const nextVersionId = deletingViewed
        ? res.current_version_id ?? undefined
        : viewedVersionIdRef.current;

      await Promise.all([
        loadRecipe(nextVersionId),
        loadChat(
          nextVersionId,
          deletingViewed ? undefined : { preserveMessagesWhileStreaming: true }
        ),
      ]);
    } catch (err) {
      if (activeRecipeIdRef.current !== targetRecipeId) return;
      setError(err instanceof Error ? err.message : 'Failed to delete recipe version.');
    } finally {
      if (activeRecipeIdRef.current === targetRecipeId) {
        setDeletingVersionId(null);
      }
    }
  };

  const handleGenerateMiseEnPlaceForCookMode =
    async (): Promise<GeneratedMiseEnPlacePayload | null> => {
      if (!id || !detail) return null;
      prepAbortRef.current?.abort();
      const controller = new AbortController();
      prepAbortRef.current = controller;

      setGeneratingPrep(true);
      try {
        const res = await api.generateMiseEnPlace(id, detail.active_version.id, controller.signal);
        if (controller.signal.aborted) return null;
        return res;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return null;
        if (controller.signal.aborted) return null;
        throw err;
      } finally {
        if (prepAbortRef.current === controller) {
          setGeneratingPrep(false);
        }
      }
    };

  const handleSaveMiseEnPlaceTasks = async (payload: GeneratedMiseEnPlacePayload) => {
    if (
      !id ||
      !detail ||
      (payload.prep_tasks.length === 0 &&
        (!payload.cookbook_steps || payload.cookbook_steps.length === 0))
    ) {
      return;
    }
    const targetRecipeId = id;
    const hasStepsUpdate = Boolean(payload.steps && payload.steps.length > 0);
    const hasCookbookUpdate = Boolean(payload.cookbook_steps && payload.cookbook_steps.length > 0);
    const updatedData: RecipeData = {
      ...detail.active_version.data,
      prep_tasks:
        payload.prep_tasks.length > 0 ? payload.prep_tasks : detail.active_version.data.prep_tasks,
      ...(hasStepsUpdate ? { steps: payload.steps! } : {}),
      ...(hasCookbookUpdate ? { cookbook_steps: payload.cookbook_steps! } : {}),
      mode_sync_stale: '',
    };
    const created = await api.createVersion(targetRecipeId, {
      parent_version_id: detail.active_version.id,
      label: hasCookbookUpdate ? 'Prep Bowls & Cookbook' : 'Prep Bowls',
      change_summary: hasCookbookUpdate
        ? 'Updated lettered Prep Bowls, step references, and Cookbook prose method'
        : hasStepsUpdate
        ? 'Updated lettered Prep Bowls and step references'
        : 'Updated lettered Prep Bowls',
      data: updatedData,
      set_as_current: true,
    });
    if (activeRecipeIdRef.current !== targetRecipeId) return;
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

    const targetRecipeId = id;
    const baseVersionId = detail.active_version.id;
    const baseData = detail.active_version.data;

    setGeneratingPrep(true);
    setError(null);
    try {
      const res = await api.generateMiseEnPlace(targetRecipeId, baseVersionId, controller.signal);
      if (controller.signal.aborted || activeRecipeIdRef.current !== targetRecipeId) return;
      if (res.prep_tasks.length > 0 || (res.cookbook_steps && res.cookbook_steps.length > 0)) {
        const hasStepsUpdate = Boolean(res.steps && res.steps.length > 0);
        const hasCookbookUpdate = Boolean(res.cookbook_steps && res.cookbook_steps.length > 0);
        const created = await api.createVersion(
          targetRecipeId,
          {
            parent_version_id: baseVersionId,
            label: hasCookbookUpdate ? 'Prep Bowls & Cookbook' : 'Prep Bowls',
            change_summary: hasCookbookUpdate
              ? 'Updated lettered Prep Bowls, step references, and Cookbook prose method'
              : hasStepsUpdate
              ? 'Updated lettered Prep Bowls and step references'
              : 'Updated lettered Prep Bowls',
            data: {
              ...baseData,
              prep_tasks: res.prep_tasks.length > 0 ? res.prep_tasks : baseData.prep_tasks,
              ...(hasStepsUpdate ? { steps: res.steps! } : {}),
              ...(hasCookbookUpdate ? { cookbook_steps: res.cookbook_steps! } : {}),
              mode_sync_stale: '',
            },
            set_as_current: true,
          },
          controller.signal
        );
        if (controller.signal.aborted || activeRecipeIdRef.current !== targetRecipeId) return;
        chatAbortRef.current?.abort();
        setIsStreaming(false);
        setStreamingText('');
        await Promise.all([loadRecipe(created.id), loadChat(created.id)]);
      } else {
        setError('AI did not return any prep tasks for this recipe.');
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!controller.signal.aborted && activeRecipeIdRef.current === targetRecipeId) {
        setError(err instanceof Error ? err.message : 'Failed to generate preparation tasks.');
      }
    } finally {
      if (prepAbortRef.current === controller) {
        setGeneratingPrep(false);
      }
    }
  };

  const handleSyncStaleMode = async (sourceMode: 'cookbook' | 'mise_en_place') => {
    if (!id || !detail) return;
    syncAbortRef.current?.abort();
    prepAbortRef.current?.abort();
    setGeneratingPrep(false);
    const controller = new AbortController();
    syncAbortRef.current = controller;

    const targetRecipeId = id;
    const baseVersionId = detail.active_version.id;
    const baseData = detail.active_version.data;

    setSyncingModes(true);
    setError(null);
    try {
      const res = await api.syncModes(
        { data: baseData, source_mode: sourceMode },
        controller.signal
      );
      if (controller.signal.aborted || activeRecipeIdRef.current !== targetRecipeId) return;
      const created = await api.createVersion(
        targetRecipeId,
        {
          parent_version_id: baseVersionId,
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
      if (controller.signal.aborted || activeRecipeIdRef.current !== targetRecipeId) return;
      chatAbortRef.current?.abort();
      setIsStreaming(false);
      setStreamingText('');
      await Promise.all([loadRecipe(created.id), loadChat(created.id)]);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!controller.signal.aborted && activeRecipeIdRef.current === targetRecipeId) {
        setError(err instanceof Error ? err.message : 'Failed to sync views with AI.');
      }
    } finally {
      if (syncAbortRef.current === controller) {
        setSyncingModes(false);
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
    window.requestAnimationFrame(() => {
      compareContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    try {
      const res = await api.compareVersions(id, fromId, toId);
      if (seq !== compareSeqRef.current) return;
      setCompareResult(res);
    } catch (err) {
      if (seq !== compareSeqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to compare versions.');
    } finally {
      if (seq === compareSeqRef.current) setCompareLoading(false);
    }
  };

  const handleAddNote = async (payload: {
    version_id: string;
    content: string;
    rating: number | null;
    cooked_at: string | null;
  }) => {
    if (!id) return;
    const targetRecipeId = id;
    await api.createNote(targetRecipeId, payload);
    if (activeRecipeIdRef.current !== targetRecipeId) return;
    const currentVersionId = viewedVersionIdRef.current;
    await Promise.all([
      loadRecipe(currentVersionId),
      loadChat(currentVersionId, { preserveMessagesWhileStreaming: true }),
    ]);
  };

  const handleDeleteNote = async (noteId: string) => {
    if (!id) return;
    const targetRecipeId = id;
    await api.deleteNote(noteId);
    if (activeRecipeIdRef.current !== targetRecipeId) return;
    const currentVersionId = viewedVersionIdRef.current;
    await Promise.all([
      loadRecipe(currentVersionId),
      loadChat(currentVersionId, { preserveMessagesWhileStreaming: true }),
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
    const optimisticUser: ChatMessageOut = {
      id: optimisticId,
      recipe_id: id,
      version_id: detail.active_version.id,
      role: 'user',
      content: message,
      model_used: '',
      created_at: new Date().toISOString(),
    };
    setChatMessages((prev) => [...prev, optimisticUser]);
    let persistedUserConfirmed = false;

    try {
      await api.streamChat(
        id,
        { message, version_id: detail.active_version.id },
        {
          onStart: (persistedUser, summary) => {
            if (controller.signal.aborted) return;
            persistedUserConfirmed = true;
            setContextSummary(summary);
            setChatMessages((prev) =>
              prev.map((m) => (m.id === optimisticId ? persistedUser : m))
            );
          },
          onToken: (tok) => {
            if (controller.signal.aborted) return;
            setStreamingText((prev) => prev + tok);
          },
          onDone: (assistantMsg) => {
            if (controller.signal.aborted) return;
            setChatMessages((prev) => [...prev, assistantMsg]);
          },
          onError: (errMsg) => {
            if (controller.signal.aborted) return;
            if (!persistedUserConfirmed) {
              setChatMessages((prev) => prev.filter((m) => m.id !== optimisticId));
            }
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

  const handleCancelPhotoUrlInput = () => {
    if (thumbAction === 'url') {
      thumbAbortRef.current?.abort();
      thumbAbortRef.current = null;
      setThumbAction(null);
    }
    setShowPhotoUrlInput(false);
    setPhotoUrlInput('');
  };

  const handleFetchThumbnail = async (customUrl?: string) => {
    if (!id || !detail || updatingThumb) return;
    const trimmedCustom = customUrl?.trim();
    if (customUrl !== undefined && !trimmedCustom) return;

    thumbAbortRef.current?.abort();
    const controller = new AbortController();
    thumbAbortRef.current = controller;

    const targetRecipeId = id;
    setThumbAction(trimmedCustom ? 'url' : 'source');
    setError(null);
    try {
      const updated = await api.fetchRecipeThumbnail(
        targetRecipeId,
        trimmedCustom ? { source_url: trimmedCustom } : {},
        controller.signal
      );
      if (controller.signal.aborted || activeRecipeIdRef.current !== targetRecipeId) return;
      setThumbLoadFailed(false);
      setShowPhotoUrlInput(false);
      setPhotoUrlInput('');
      setDetail((prev) =>
        prev ? { ...prev, image_url: updated.image_url, updated_at: updated.updated_at } : updated
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!controller.signal.aborted && activeRecipeIdRef.current === targetRecipeId) {
        setError(err instanceof Error ? err.message : 'Could not fetch recipe photo.');
      }
    } finally {
      if (thumbAbortRef.current === controller) {
        thumbAbortRef.current = null;
        setThumbAction(null);
      }
    }
  };

  const handleUploadThumbnailFile = async (file: File) => {
    if (!id || !detail || updatingThumb) return;
    if (file.size > 5 * 1024 * 1024) {
      setError('Photo must be 5 MB or smaller.');
      return;
    }

    thumbAbortRef.current?.abort();
    const controller = new AbortController();
    thumbAbortRef.current = controller;

    const targetRecipeId = id;
    setThumbAction('upload');
    setError(null);
    try {
      const updated = await api.uploadRecipeThumbnail(targetRecipeId, file, controller.signal);
      if (controller.signal.aborted || activeRecipeIdRef.current !== targetRecipeId) return;
      setThumbLoadFailed(false);
      setShowPhotoUrlInput(false);
      setPhotoUrlInput('');
      setDetail((prev) =>
        prev ? { ...prev, image_url: updated.image_url, updated_at: updated.updated_at } : updated
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!controller.signal.aborted && activeRecipeIdRef.current === targetRecipeId) {
        setError(err instanceof Error ? err.message : 'Could not upload recipe photo.');
      }
    } finally {
      if (thumbAbortRef.current === controller) {
        thumbAbortRef.current = null;
        setThumbAction(null);
      }
    }
  };

  const handleRemoveThumbnail = async () => {
    if (!id || !detail || updatingThumb) return;
    thumbAbortRef.current?.abort();
    const controller = new AbortController();
    thumbAbortRef.current = controller;

    const targetRecipeId = id;
    setThumbAction('remove');
    setError(null);
    try {
      const updated = await api.deleteRecipeThumbnail(targetRecipeId, controller.signal);
      if (controller.signal.aborted || activeRecipeIdRef.current !== targetRecipeId) return;
      setThumbLoadFailed(false);
      setDetail((prev) =>
        prev ? { ...prev, image_url: updated.image_url, updated_at: updated.updated_at } : updated
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!controller.signal.aborted && activeRecipeIdRef.current === targetRecipeId) {
        setError(err instanceof Error ? err.message : 'Could not remove recipe photo.');
      }
    } finally {
      if (thumbAbortRef.current === controller) {
        thumbAbortRef.current = null;
        setThumbAction(null);
      }
    }
  };

  const handleDeleteRecipe = async () => {
    if (!id || !detail) return;
    if (!window.confirm(`Delete "${detail.title}" and all its versions & notes?`)) return;
    try {
      await api.deleteRecipe(id);
      navigate('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete recipe.');
    }
  };

  const activeVer = detail?.active_version;

  // Expose Cook CTA in the global sticky header only while a valid recipe is loaded
  useEffect(() => {
    if (!loading && detail && activeVer) {
      setRecipeHeaderActions({ onStartCooking: handleOpenCookMode });
    } else {
      setRecipeHeaderActions(null);
    }
    return () => {
      setRecipeHeaderActions(null);
    };
  }, [loading, detail, activeVer, handleOpenCookMode, setRecipeHeaderActions]);

  const nextVersionNumber = useMemo(() => {
    if (!detail || detail.versions.length === 0) return 2;
    return Math.max(...detail.versions.map((v) => v.version_number), 0) + 1;
  }, [detail]);

  const parentVer = useMemo(() => {
    if (!detail || !activeVer?.parent_version_id) return null;
    return detail.versions.find((v) => v.id === activeVer.parent_version_id) ?? null;
  }, [detail, activeVer]);

  const groupedIngredients = useMemo(() => {
    if (!activeVer) return [];
    const map = new Map<string, IngredientItem[]>();
    for (const ing of activeVer.data.ingredients) {
      const grp = ing.group.trim() || 'Ingredients';
      const arr = map.get(grp) ?? [];
      arr.push(ing);
      map.set(grp, arr);
    }
    return Array.from(map.entries());
  }, [activeVer]);

  const prepBowlData = useMemo(
    () => groupPrepTasksByBowl(activeVer?.data.prep_tasks ?? []),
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
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-rose-900">
        <p className="font-medium">{error || 'Recipe not found.'}</p>
        <Link to="/" className="mt-3 inline-block text-sm underline">
          Back to Cookbook
        </Link>
      </div>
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
      {/* Full-screen Prepare & Cook Mode (rendered outside space-y-6 so margin never shrinks it) */}
      {cookStage && (
        <CookModeView
          recipeTitle={data.title}
          versionNumber={activeVer.version_number}
          data={data}
          stage={cookStage}
          onStageChange={handleChangeCookStage}
          miseEnPlaceEnabled={miseEnPlaceEnabled}
          onToggleMiseEnPlace={handleToggleMiseEnPlace}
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
          onClose={handleCloseCookMode}
        />
      )}

      <div className="space-y-6">
        {/* Top Navigation & Actions */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <Link
            to="/"
            className="inline-flex items-center gap-1 text-xs font-medium text-[#6B6056] hover:text-[#1F1B18]"
          >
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
                  v{v.version_number}
                  {v.label ? ` — ${v.label}` : ''}
                  {v.id === detail.current_version_id ? ' (Active)' : ''}
                </option>
              ))}
            </select>
          </div>
          {data.description && (
            <p className="max-w-2xl text-sm text-[#6B6056]">{data.description}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleOpenCookMode}
            className="inline-flex items-center gap-2 rounded-xl bg-[#3D6B56] px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-[#2E5443]"
          >
            <ChefHat className="h-4 w-4" />
            {miseEnPlaceEnabled
              ? 'Prepare & Cook'
              : hasCookbookSteps
              ? 'Start Cooking'
              : 'Start Cooking (Prep as You Go)'}
          </button>

          <button
            type="button"
            onClick={() => openUpdatePage()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#C8553D] px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-[#A9422D]"
          >
            <Plus className="h-4 w-4" /> New Version
          </button>

          {activeVer.diff_from_parent && (
            <button
              type="button"
              aria-expanded={showInlineDiff}
              onClick={() => setShowInlineDiff((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-medium transition ${
                showInlineDiff
                  ? 'border-[#C8553D] bg-[#FDF1EE] text-[#C8553D]'
                  : 'border-[#E5DDD2] bg-white text-[#1F1B18] hover:bg-[#F2ECE3]'
              }`}
            >
              <GitBranch className="h-4 w-4" />
              {showInlineDiff ? 'Hide Changes' : 'Show Changes'}
            </button>
          )}

          {detail.versions.length >= 2 && (
            <button
              type="button"
              onClick={() => {
                const first = detail.versions[0];
                const last = detail.versions[detail.versions.length - 1];
                handleOpenCompare(first.id, last.id);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5DDD2] bg-white px-3 py-2 text-sm font-medium text-[#1F1B18] hover:bg-[#F2ECE3]"
            >
              <GitCompare className="h-4 w-4" /> Compare
            </button>
          )}

          <button
            type="button"
            onClick={handleDeleteRecipe}
            className="rounded-xl border border-[#E5DDD2] bg-white p-2 text-[#6B6056] hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
            title="Delete recipe"
            aria-label="Delete recipe"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {error}
        </div>
      )}

      {/* Compare Any Two Versions Panel */}
      {compareOpen && (
        <div
          ref={compareContainerRef}
          className="space-y-4 rounded-2xl border border-[#E5DDD2] bg-white p-5 shadow-md"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5DDD2] pb-3">
            <div className="flex flex-wrap items-center gap-2">
              <GitCompare className="h-4 w-4 text-[#C8553D]" />
              <span className="font-display text-lg font-semibold">Compare Versions</span>
              <select
                aria-label="From version"
                value={compareFromId}
                onChange={(e) => handleOpenCompare(e.target.value, compareToId)}
                className="rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-2.5 py-1 font-mono text-xs"
              >
                {detail.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.version_number} {v.label ? `(${v.label})` : ''}
                  </option>
                ))}
              </select>
              <span className="text-xs text-[#6B6056]">to</span>
              <select
                aria-label="To version"
                value={compareToId}
                onChange={(e) => handleOpenCompare(compareFromId, e.target.value)}
                className="rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-2.5 py-1 font-mono text-xs"
              >
                {detail.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.version_number} {v.label ? `(${v.label})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => setCompareOpen(false)}
              className="rounded-lg p-1 text-[#6B6056] hover:bg-[#F2ECE3]"
              aria-label="Close comparison"
            >
              <X className="h-4 w-4" />
            </button>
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
        </div>
      )}

      {/* Main Two-Column Workspace */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Recipe Content */}
        <div className="space-y-6 lg:col-span-7">
          <input
            ref={photoFileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            className="hidden"
            aria-label="Upload recipe photo"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) {
                void handleUploadThumbnailFile(file);
              }
            }}
          />

          {/* Cover Thumbnail */}
          {detail.image_url && !thumbLoadFailed ? (
            <div className="group relative overflow-hidden rounded-2xl border border-[#E5DDD2] bg-[#F2ECE3] shadow-2xs">
              <img
                src={detail.image_url}
                alt={data.title}
                onError={() => setThumbLoadFailed(true)}
                className="h-56 w-full object-cover sm:h-64"
              />
              <div
                className={`absolute right-3 top-3 flex items-center gap-1.5 transition ${
                  updatingThumb
                    ? 'opacity-100'
                    : 'opacity-95 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-within:opacity-100'
                }`}
              >
                <button
                  type="button"
                  onClick={() => photoFileInputRef.current?.click()}
                  disabled={updatingThumb}
                  title="Upload a new photo"
                  aria-label="Upload a new recipe photo"
                  className="inline-flex items-center gap-1 rounded-lg border border-white/60 bg-[#FAF7F2]/90 px-2.5 py-1 text-xs font-medium text-[#1F1B18] shadow-xs backdrop-blur-xs hover:bg-white disabled:opacity-50"
                >
                  {thumbAction === 'upload' ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Upload className="h-3 w-3" />
                  )}
                  Change
                </button>
                {safeSourceUrl && (
                  <button
                    type="button"
                    onClick={() => void handleFetchThumbnail()}
                    disabled={updatingThumb}
                    title="Refresh thumbnail from source URL"
                    aria-label="Refresh recipe thumbnail"
                    className="inline-flex items-center gap-1 rounded-lg border border-white/60 bg-[#FAF7F2]/90 px-2.5 py-1 text-xs font-medium text-[#1F1B18] shadow-xs backdrop-blur-xs hover:bg-white disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${thumbAction === 'source' ? 'animate-spin' : ''}`}
                    />
                    Refresh
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleRemoveThumbnail}
                  disabled={updatingThumb}
                  title="Remove thumbnail"
                  aria-label="Remove recipe thumbnail"
                  className="inline-flex items-center gap-1 rounded-lg border border-white/60 bg-[#FAF7F2]/90 px-2.5 py-1 text-xs font-medium text-[#6B6056] shadow-xs backdrop-blur-xs hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                >
                  {thumbAction === 'remove' ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <X className="h-3.5 w-3.5" />
                  )}
                  Remove
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5 rounded-2xl border border-dashed border-[#DFD5C7] bg-white/70 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#6B6056]">
                  <ImagePlus className="h-3.5 w-3.5 text-[#C8553D]" />
                  {detail.image_url && thumbLoadFailed
                    ? 'Dish photo unavailable — upload a new one or remove it'
                    : 'Add a dish photo for your cookbook'}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => photoFileInputRef.current?.click()}
                    disabled={updatingThumb}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1 text-xs font-medium text-[#1F1B18] hover:bg-[#FAF7F2] disabled:opacity-50"
                  >
                    {thumbAction === 'upload' ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Upload className="h-3 w-3 text-[#C8553D]" />
                    )}
                    Upload photo
                  </button>
                  {safeSourceUrl && (
                    <button
                      type="button"
                      onClick={() => void handleFetchThumbnail()}
                      disabled={updatingThumb}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1 text-xs font-medium text-[#1F1B18] hover:bg-[#FAF7F2] disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3 w-3 text-[#3D6B56] ${
                          thumbAction === 'source' ? 'animate-spin' : ''
                        }`}
                      />
                      Grab from source
                    </button>
                  )}
                  <button
                    type="button"
                    aria-expanded={showPhotoUrlInput}
                    onClick={() => setShowPhotoUrlInput((v) => !v)}
                    disabled={updatingThumb}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1 text-xs font-medium text-[#6B6056] hover:bg-[#FAF7F2] hover:text-[#1F1B18] disabled:opacity-50"
                  >
                    <Link2 className="h-3 w-3" />
                    From URL
                  </button>
                  {detail.image_url && thumbLoadFailed && (
                    <button
                      type="button"
                      onClick={handleRemoveThumbnail}
                      disabled={updatingThumb}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1 text-xs font-medium text-[#6B6056] hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                    >
                      {thumbAction === 'remove' ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <X className="h-3 w-3" />
                      )}
                      Remove
                    </button>
                  )}
                </div>
              </div>

              {showPhotoUrlInput && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleFetchThumbnail(photoUrlInput);
                  }}
                  className="flex flex-wrap items-center gap-2 pt-1"
                >
                  <input
                    type="url"
                    required
                    aria-label="Recipe webpage or direct image URL"
                    value={photoUrlInput}
                    onChange={(e) => setPhotoUrlInput(e.target.value)}
                    disabled={updatingThumb}
                    placeholder="https://... (recipe page, Reel, or direct image URL)"
                    className="min-w-0 flex-1 rounded-lg border border-[#E5DDD2] bg-white px-3 py-1.5 text-xs focus:border-[#C8553D] focus:outline-none disabled:opacity-50"
                  />
                  <button
                    type="submit"
                    disabled={updatingThumb || !photoUrlInput.trim()}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#C8553D] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#A9422D] disabled:opacity-50"
                  >
                    {thumbAction === 'url' ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                    Grab
                  </button>
                  <button
                    type="button"
                    onClick={handleCancelPhotoUrlInput}
                    className="rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1.5 text-xs font-medium text-[#6B6056] hover:bg-[#F2ECE3]"
                  >
                    Cancel
                  </button>
                </form>
              )}
            </div>
          )}

          {/* Metadata Bar */}
          {hasMetadata && (
            <div className="flex flex-wrap items-center gap-4 rounded-2xl border border-[#E5DDD2] bg-white px-5 py-3.5 text-sm">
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
            </div>
          )}

          {/* Inline Diff vs Parent */}
          {showInlineDiff && activeVer.diff_from_parent && (
            <div className="rounded-2xl border border-[#C8553D]/30 bg-white p-5 shadow-2xs">
              <DiffViewer
                diff={activeVer.diff_from_parent}
                fromLabel={parentVer ? `v${parentVer.version_number}` : 'Previous'}
                toLabel={`v${activeVer.version_number}`}
                changeSummary={activeVer.change_summary}
              />
            </div>
          )}

          {/* Ingredients */}
          <section className="space-y-4 rounded-2xl border border-[#E5DDD2] bg-white p-6 shadow-2xs">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xl font-semibold text-[#1F1B18]">Ingredients</h2>
              <span className="font-mono text-xs text-[#6B6056]">
                {data.ingredients.length} items
              </span>
            </div>

            {groupedIngredients.map(([group, items]) => (
              <div key={group} className="space-y-2">
                {groupedIngredients.length > 1 && (
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
                    {group}
                  </h3>
                )}
                <ul className="divide-y divide-[#F2ECE3]">
                  {items.map((ing) => {
                    const qty = [ing.amount, ing.unit].filter(Boolean).join(' ');
                    const bowls = prepBowlData.ingredientBowls.get(ing.id) ?? [];
                    return (
                      <li
                        key={ing.id}
                        className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-sm"
                      >
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span>
                            {qty && (
                              <strong className="font-semibold text-[#1F1B18]">{qty} </strong>
                            )}
                            <span className="text-[#1F1B18]">{ing.item}</span>
                          </span>
                          {miseEnPlaceEnabled &&
                            bowls.map((b) => (
                              <span
                                key={b.key}
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${b.theme.pill}`}
                              >
                                <span className={`h-1.5 w-1.5 rounded-full ${b.theme.dot}`} />
                                {b.bowlLetter != null ? `${b.bowlLetter} · ${b.name}` : b.name}
                              </span>
                            ))}
                        </span>
                        {ing.notes && (
                          <span className="text-right text-xs italic text-[#6B6056]">
                            {ing.notes}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </section>

          {/* Prepare First Preview Card (shown only when Mise en Place is On) */}
          {miseEnPlaceEnabled && (
            <section className="space-y-3 rounded-2xl border border-[#3D6B56]/25 bg-[#EFF5F2]/60 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ListChecks className="h-5 w-5 text-[#3D6B56]" />
                  <h2 className="font-display text-lg font-semibold text-[#1F1B18]">
                    Prepare First
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleGenerateAndSaveMiseEnPlace}
                    disabled={generatingPrep || syncingModes}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#3D6B56]/30 bg-white px-2.5 py-1 text-xs font-semibold text-[#2E5443] hover:bg-[#EFF5F2] disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {generatingPrep
                      ? 'Generating...'
                      : data.prep_tasks.length > 0
                      ? 'Regenerate with AI'
                      : 'Generate with AI'}
                  </button>
                  <button
                    type="button"
                    onClick={handleOpenCookMode}
                    className="rounded-lg bg-[#3D6B56] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#2E5443]"
                  >
                    Start Preparing
                  </button>
                </div>
              </div>

              {data.mode_sync_stale === 'mise_en_place' && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
                  <span>
                    Updated in <strong>Cookbook</strong> mode — Prep Bowls &amp; steps may be out of
                    sync.
                  </span>
                  <button
                    type="button"
                    onClick={() => handleSyncStaleMode('cookbook')}
                    disabled={syncingModes || generatingPrep}
                    className="inline-flex items-center gap-1 rounded-lg bg-amber-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {syncingModes ? 'Syncing...' : 'Sync with AI'}
                  </button>
                </div>
              )}

              {data.prep_tasks.length === 0 ? (
                <p className="text-xs text-[#2E5443]">
                  No saved prep tasks yet — click <strong>Generate with AI</strong> or launch{' '}
                  <strong>Prepare &amp; Cook</strong> to prepare from ingredient notes.
                </p>
              ) : prepBowlData.hasBowls ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  {prepBowlData.groups.map((grp) => (
                    <div
                      key={grp.key}
                      className={`overflow-hidden rounded-xl border bg-white ${grp.theme.cardBorder}`}
                    >
                      <div
                        className={`flex items-center justify-between gap-2 px-3 py-2 ${grp.theme.headerBg}`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {grp.bowlLetter != null ? (
                            <span
                              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-bold text-white ${grp.theme.checkFill}`}
                            >
                              {grp.bowlLetter}
                            </span>
                          ) : (
                            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${grp.theme.dot}`} />
                          )}
                          <h3 className={`truncate text-xs font-semibold ${grp.theme.headerText}`}>
                            {grp.name}
                          </h3>
                        </div>
                        <span
                          className={`rounded-full bg-white/75 px-2 py-0.5 font-mono text-[10px] font-semibold ${grp.theme.headerText}`}
                        >
                          {grp.tasks.length}
                        </span>
                      </div>
                      <ul className="space-y-1.5 p-3 text-sm text-[#1F1B18]">
                        {grp.tasks.map((task) => (
                          <li key={task.id} className="flex items-start gap-2">
                            <span
                              className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full ${grp.theme.dot}`}
                            />
                            <span className="leading-snug">{task.text}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              ) : (
                <ol className="space-y-1.5 text-sm text-[#1F1B18]">
                  {data.prep_tasks.map((task, idx) => (
                    <li key={task.id} className="flex items-start gap-2.5">
                      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white font-mono text-[11px] font-semibold text-[#3D6B56]">
                        {idx + 1}
                      </span>
                      <span>{task.text}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          )}

          {/* Steps */}
          <section className="space-y-4 rounded-2xl border border-[#E5DDD2] bg-white p-6 shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-xl font-semibold text-[#1F1B18]">Method</h2>
                {!miseEnPlaceEnabled && !useCookbookProse && (
                  <span className="rounded-full border border-[#3D6B56]/25 bg-[#EFF5F2] px-2.5 py-0.5 text-[11px] font-semibold text-[#2E5443]">
                    Prep as You Go
                  </span>
                )}
              </div>
              {!miseEnPlaceEnabled && (
                <button
                  type="button"
                  onClick={handleGenerateAndSaveMiseEnPlace}
                  disabled={generatingPrep || syncingModes}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#3D6B56]/30 bg-white px-2.5 py-1 text-xs font-semibold text-[#2E5443] hover:bg-[#EFF5F2] disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {generatingPrep
                    ? 'Generating...'
                    : useCookbookProse
                    ? 'Regenerate with AI'
                    : 'Generate Cookbook Mode'}
                </button>
              )}
            </div>

            {useCookbookProse && data.mode_sync_stale === 'cookbook' && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
                <span>
                  Updated in <strong>Prepare</strong> mode — Cookbook prose may be out of sync.
                </span>
                <button
                  type="button"
                  onClick={() => handleSyncStaleMode('mise_en_place')}
                  disabled={syncingModes || generatingPrep}
                  className="inline-flex items-center gap-1 rounded-lg bg-amber-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {syncingModes ? 'Syncing...' : 'Sync with AI'}
                </button>
              </div>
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
                        <span className="inline-flex items-center gap-1 rounded-full border border-[#E5DDD2] bg-[#FAF7F2] px-2 py-0.5 font-mono text-[11px] text-[#6B6056]">
                          <Clock className="h-3 w-3" /> {step.timer_minutes} min
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <>
                {!miseEnPlaceEnabled && data.prep_tasks.length === 0 && (
                  <p className="rounded-xl border border-dashed border-[#3D6B56]/30 bg-[#EFF5F2]/40 px-3.5 py-2.5 text-xs text-[#2E5443]">
                    Click <strong>Generate Cookbook Mode</strong> to create flowing cookbook prose
                    verified against your Prep Bowls.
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
                        <span className="rounded-full bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-[#2E5443]">
                          ~{formatPrepMinutes(prepAsYouGoPlan.upfrontMinutes)} upfront
                        </span>
                      )}
                    </div>

                    <p className="text-xs text-[#2E5443]">
                      Click <strong>Generate Cookbook Mode</strong> above to turn this into flowing
                      cookbook-style steps verified against your ingredients.
                    </p>

                    <div className="space-y-2">
                      {upfrontInlineGroups.map((grp) => {
                        const formattedDuration = formatPrepMinutes(grp.totalMinutes);
                        return (
                          <div
                            key={grp.key}
                            className="rounded-lg border border-white bg-white px-3 py-2 text-sm text-[#1F1B18]"
                          >
                            {grp.bowl ? (
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${grp.bowl.theme.pill}`}
                                  >
                                    <span
                                      className={`h-1.5 w-1.5 rounded-full ${grp.bowl.theme.dot}`}
                                    />
                                    {grp.bowl.name}
                                  </span>
                                  {grp.isAdvance && (
                                    <span className="rounded-full border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                                      Ahead
                                    </span>
                                  )}
                                  {formattedDuration && (
                                    <span className="rounded-full bg-[#F2ECE3] px-1.5 py-0.5 font-mono text-[10px] text-[#6B6056]">
                                      ~{formattedDuration}
                                    </span>
                                  )}
                                </div>
                                <ul className="space-y-0.5 pl-1">
                                  {grp.tasks.map((task) => (
                                    <li
                                      key={task.id}
                                      className="flex items-start gap-2 leading-snug"
                                    >
                                      <span
                                        className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full ${grp.bowl!.theme.dot}`}
                                      />
                                      <span>{task.text}</span>
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="leading-snug">{grp.tasks[0].text}</span>
                                {(grp.isAdvance || formattedDuration) && (
                                  <span className="flex items-center gap-1.5">
                                    {grp.isAdvance && (
                                      <span className="rounded-full border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                                        Ahead
                                      </span>
                                    )}
                                    {formattedDuration && (
                                      <span className="rounded-full bg-[#F2ECE3] px-1.5 py-0.5 font-mono text-[10px] text-[#6B6056]">
                                        ~{formattedDuration}
                                      </span>
                                    )}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <ol className="space-y-4">
                  {data.steps.map((step, idx) => {
                    const inlinePrep = !miseEnPlaceEnabled
                      ? prepAsYouGoPlan.duringStepTasks.get(step.id)
                      : undefined;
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
                            <span className="inline-flex items-center gap-1 rounded-full border border-[#E5DDD2] bg-[#FAF7F2] px-2 py-0.5 font-mono text-[11px] text-[#6B6056]">
                              <Clock className="h-3 w-3" /> {step.timer_minutes} min
                            </span>
                          )}
                          {inlinePrep && inlineGroups.length > 0 && (
                            <div className="space-y-1.5 rounded-xl border border-[#3D6B56]/30 bg-[#EFF5F2]/70 p-3">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <span className="inline-flex items-center gap-1.5 font-semibold text-[#2E5443]">
                                  <Clock className="h-3.5 w-3.5" />
                                  While this runs — prep next
                                </span>
                                <span className="rounded-full bg-white/85 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#2E5443]">
                                  ~{formatPrepMinutes(inlinePrep.totalMinutes)} prep /{' '}
                                  {formatPrepMinutes(inlinePrep.timerMinutes)} gap
                                </span>
                              </div>
                              <div className="space-y-1.5">
                                {inlineGroups.map((grp) => {
                                  const formattedDuration = formatPrepMinutes(grp.totalMinutes);
                                  return (
                                    <div
                                      key={grp.key}
                                      className="rounded-lg border border-white bg-white px-2.5 py-1.5 text-xs text-[#1F1B18]"
                                    >
                                      {grp.bowl ? (
                                        <div className="space-y-1">
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            <span
                                              className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${grp.bowl.theme.pill}`}
                                            >
                                              <span
                                                className={`h-1.5 w-1.5 rounded-full ${grp.bowl.theme.dot}`}
                                              />
                                              {grp.bowl.name}
                                            </span>
                                            {formattedDuration && (
                                              <span className="rounded-full bg-[#F2ECE3] px-1.5 py-0.5 font-mono text-[10px] text-[#6B6056]">
                                                ~{formattedDuration}
                                              </span>
                                            )}
                                          </div>
                                          <ul className="space-y-0.5 pl-1">
                                            {grp.tasks.map((task) => (
                                              <li
                                                key={task.id}
                                                className="flex items-start gap-1.5 leading-snug"
                                              >
                                                <span
                                                  className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${grp.bowl!.theme.dot}`}
                                                />
                                                <span>{task.text}</span>
                                              </li>
                                            ))}
                                          </ul>
                                        </div>
                                      ) : (
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                          <span className="leading-snug">{grp.tasks[0].text}</span>
                                          {formattedDuration && (
                                            <span className="rounded-full bg-[#F2ECE3] px-1.5 py-0.5 font-mono text-[10px] text-[#6B6056]">
                                              ~{formattedDuration}
                                            </span>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </>
            )}
          </section>

          {/* Raw Source Drawer */}
          {detail.source_raw && (
            <div className="rounded-2xl border border-[#E5DDD2] bg-white/70 px-5 py-3">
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
            </div>
          )}
        </div>

        {/* Right: Chef Chat, Cook Notes, Version History */}
        <aside className="lg:col-span-5">
          <div className="sticky top-20 flex flex-col rounded-2xl border border-[#E5DDD2] bg-white p-4 shadow-2xs lg:max-h-[calc(100vh-6rem)]">
            <div className="mb-4 grid shrink-0 grid-cols-3 gap-1 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] p-1">
              {[
                { id: 'chat', label: 'Chef Chat', icon: Bot, count: chatMessages.length },
                { id: 'notes', label: 'Notes', icon: MessageSquareText, count: detail.notes.length },
                { id: 'history', label: 'Versions', icon: History, count: detail.versions.length },
              ].map((t) => {
                const Icon = t.icon;
                const active = rightTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setRightTab(t.id as 'chat' | 'notes' | 'history')}
                    className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                      active
                        ? 'bg-white text-[#1F1B18] shadow-xs'
                        : 'text-[#6B6056] hover:text-[#1F1B18]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{t.label}</span>
                    {t.count > 0 && (
                      <span className="rounded-full bg-[#F2ECE3] px-1.5 py-0.5 font-mono text-[10px]">
                        {t.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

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
                  onAddNote={handleAddNote}
                  onDeleteNote={handleDeleteNote}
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
                    if (verA && verB && verA.version_number > verB.version_number) {
                      handleOpenCompare(bId, aId);
                    } else {
                      handleOpenCompare(aId, bId);
                    }
                  }}
                />
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
    </>
  );
}
