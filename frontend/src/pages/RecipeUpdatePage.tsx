import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bot,
  GitBranch,
  Loader2,
  MessageSquareText,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { ChatPanel } from '../components/ChatPanel';
import { DiffViewer } from '../components/DiffViewer';
import { NotesPanel } from '../components/NotesPanel';
import { RecipeEditor } from '../components/RecipeEditor';
import type {
  ChatContextSummary,
  ChatMessageOut,
  ChatTurn,
  RecipeData,
  RecipeDetailOut,
  RecipeDiff,
} from '../types/recipe';
import { parseChatMessage } from '../utils/chatActions';
import { formatDraftUpdateMessage } from '../utils/formatDraftSummary';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';

function toChatTurns(messages: ChatMessageOut[]): ChatTurn[] {
  return messages
    .slice(-20)
    .map((m) => ({
      role: m.role,
      content: m.content.trim().slice(0, 8000),
    }))
    .filter((t) => t.content.length > 0);
}

const UPDATE_STARTER_PROMPTS = [
  'Review this recipe — what is one thing worth improving?',
  'Update the recipe to scale servings and adjust timings if needed',
  'Suggest a flavor tweak I could test in this version',
];

export function RecipeUpdatePage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [miseEnPlaceEnabled] = useMiseEnPlacePreference();

  const requestedBaseId = searchParams.get('base') || undefined;
  const initialDraftTrigger = searchParams.get('draft');

  const [detail, setDetail] = useState<RecipeDetailOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Working draft state
  const [draftSeedData, setDraftSeedData] = useState<RecipeData | null>(null);
  const [draftSeedLabel, setDraftSeedLabel] = useState('');
  const [draftSeedSummary, setDraftSeedSummary] = useState('');
  const [editorSession, setEditorSession] = useState(0);
  const [editorDirty, setEditorDirty] = useState(false);
  const [aiDraftApplied, setAiDraftApplied] = useState(false);
  const aiDraftAppliedRef = useRef(false);
  aiDraftAppliedRef.current = aiDraftApplied;
  const [savingVersion, setSavingVersion] = useState(false);
  const savingVersionRef = useRef(false);
  savingVersionRef.current = savingVersion;

  // Latest live snapshot from RecipeEditor (for draft-aware Chat, AI Apply, and Live Diff)
  const liveDraftRef = useRef<{
    data: RecipeData;
    label: string;
    changeSummary: string;
    isDirty: boolean;
  } | null>(null);

  // Diff Preview state
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [previewDiff, setPreviewDiff] = useState<RecipeDiff | null>(null);
  const [previewSummary, setPreviewSummary] = useState('');
  const diffSeqRef = useRef(0);

  // Right Panel: Dedicated Update Chat (isolated from cooking/recipe chat) + Cook Notes
  const [rightTab, setRightTab] = useState<'chat' | 'notes'>('chat');
  const [draftingAi, setDraftingAi] = useState(false);

  const [chatMessages, setChatMessages] = useState<ChatMessageOut[]>([]);
  const chatMessagesRef = useRef<ChatMessageOut[]>([]);
  chatMessagesRef.current = chatMessages;
  const [serverContextSummary, setServerContextSummary] = useState<ChatContextSummary | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);
  const chatAbortRef = useRef<AbortController | null>(null);
  const draftAbortRef = useRef<AbortController | null>(null);
  const diffAbortRef = useRef<AbortController | null>(null);
  const pendingReplaceMsgIdRef = useRef<string | null>(null);
  const lastAutoLabelRef = useRef('');
  const activeRecipeIdRef = useRef(id);
  activeRecipeIdRef.current = id;
  const autoDraftFiredRef = useRef(false);

  const loadRecipe = useCallback(
    async (targetVersionId?: string, opts?: { preserveWorkingDraft?: boolean }) => {
      if (!id) return;
      const seq = ++loadSeqRef.current;
      try {
        const res = await api.getRecipe(id, targetVersionId);
        if (seq !== loadSeqRef.current) return;
        setDetail(res);
        if (!opts?.preserveWorkingDraft) {
          lastAutoLabelRef.current = '';
          setDraftSeedData(res.active_version.data);
          setDraftSeedLabel('');
          setDraftSeedSummary('');
          setEditorSession((s) => s + 1);
          setEditorDirty(false);
          setAiDraftApplied(false);
          setPreviewDiff(null);
          setPreviewSummary('');
          setDiffOpen(false);
          liveDraftRef.current = {
            data: res.active_version.data,
            label: '',
            changeSummary: '',
            isDirty: false,
          };
        }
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

  useEffect(() => {
    chatAbortRef.current?.abort();
    draftAbortRef.current?.abort();
    diffAbortRef.current?.abort();
    diffSeqRef.current += 1;
    pendingReplaceMsgIdRef.current = null;
    lastAutoLabelRef.current = '';
    autoDraftFiredRef.current = false;
    setDetail(null);
    setDraftSeedData(null);
    setError(null);
    setDraftingAi(false);
    setDiffLoading(false);
    savingVersionRef.current = false;
    setSavingVersion(false);
    setChatMessages([]);
    setServerContextSummary(null);
    setChatError(null);
    setIsStreaming(false);
    setStreamingText('');
    setLoading(true);
    loadRecipe(requestedBaseId);

    return () => {
      chatAbortRef.current?.abort();
      draftAbortRef.current?.abort();
      diffAbortRef.current?.abort();
    };
  }, [id, requestedBaseId, loadRecipe]);

  const activeVer = detail?.active_version;
  const hasUnsavedChanges = editorDirty || aiDraftApplied;

  const contextSummary: ChatContextSummary | null = useMemo(() => {
    if (serverContextSummary) return serverContextSummary;
    if (!detail || !activeVer) return null;
    return {
      active_version_number: activeVer.version_number,
      versions_count: detail.versions.length,
      diffs_count: detail.versions.filter((v) => v.parent_version_id !== null).length,
      notes_count: detail.notes.length,
    };
  }, [serverContextSummary, detail, activeVer]);

  const nextVersionNumber = useMemo(() => {
    if (!detail || detail.versions.length === 0) return 2;
    return Math.max(...detail.versions.map((v) => v.version_number), 0) + 1;
  }, [detail]);

  const clearPendingReplaceMessage = useCallback(() => {
    const pendingId = pendingReplaceMsgIdRef.current;
    if (!pendingId) return;
    pendingReplaceMsgIdRef.current = null;
    setChatMessages((prev) => prev.filter((m) => m.id !== pendingId));
  }, []);

  const handleRefreshDiff = useCallback(async () => {
    if (!id || !activeVer) return;
    const snapshot = liveDraftRef.current;
    const proposedData = snapshot?.data ?? draftSeedData ?? activeVer.data;

    diffAbortRef.current?.abort();
    const controller = new AbortController();
    diffAbortRef.current = controller;
    const seq = ++diffSeqRef.current;

    setDiffOpen(true);
    setDiffLoading(true);
    try {
      const res = await api.previewVersionDiff(
        id,
        {
          base_version_id: activeVer.id,
          proposed_data: proposedData,
        },
        controller.signal
      );
      if (controller.signal.aborted || seq !== diffSeqRef.current) return;
      setPreviewDiff(res.diff);
      setPreviewSummary(snapshot ? snapshot.changeSummary : draftSeedSummary);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (seq === diffSeqRef.current) {
        setError(err instanceof Error ? err.message : 'Could not compute diff preview.');
      }
    } finally {
      if (seq === diffSeqRef.current) {
        setDiffLoading(false);
      }
    }
  }, [id, activeVer, draftSeedData, draftSeedSummary]);

  const handleApplyAiUpdate = useCallback(
    async (opts: {
      source: 'initial_chat' | 'notes' | 'update_chat' | 'suggestion';
      customInstruction?: string;
      replaceMessageId?: string;
      historyOverride?: ChatTurn[];
    }) => {
      if (!id || !activeVer || savingVersionRef.current) return;
      draftAbortRef.current?.abort();
      diffAbortRef.current?.abort();
      diffSeqRef.current += 1;
      setDiffLoading(false);
      clearPendingReplaceMessage();
      const controller = new AbortController();
      draftAbortRef.current = controller;
      pendingReplaceMsgIdRef.current = opts.replaceMessageId ?? null;

      const targetRecipeId = id;
      const snapshot = liveDraftRef.current;
      const workingData = snapshot?.data ?? draftSeedData ?? activeVer.data;
      const draftHasChanges = aiDraftAppliedRef.current || Boolean(snapshot?.isDirty);
      const isInitialDraft = !draftHasChanges;

      const trimmedCustom = opts.customInstruction?.trim() ?? '';
      const instruction =
        trimmedCustom ||
        (opts.source === 'notes'
          ? 'Incorporate the cook notes into an improved next version of this recipe.'
          : 'Incorporate our recent chat discussion and cook notes into an improved next version of this recipe.');

      const useUpdateChatHistory =
        opts.source === 'update_chat' || opts.source === 'suggestion';
      const updateChatHistory: ChatTurn[] | null = useUpdateChatHistory
        ? (opts.historyOverride ??
            toChatTurns(chatMessagesRef.current.filter((m) => m.id !== opts.replaceMessageId)))
            .slice(-20)
        : null;

      setRightTab('chat');
      setDraftingAi(true);
      setError(null);
      setChatError(null);
      try {
        const draft = await api.draftNextVersion(
          targetRecipeId,
          {
            base_version_id: activeVer.id,
            instruction,
            include_notes: true,
            include_chat: opts.source === 'initial_chat',
            draft_data: draftHasChanges ? workingData : null,
            chat_history: updateChatHistory,
          },
          controller.signal
        );
        if (controller.signal.aborted || activeRecipeIdRef.current !== targetRecipeId) return;

        const latestSnapshot = liveDraftRef.current;
        const currentLabel = (
          latestSnapshot !== null ? latestSnapshot.label : draftSeedLabel
        ).trim();
        const userCustomizedLabel =
          currentLabel.length > 0 && currentLabel !== lastAutoLabelRef.current;
        const suggestedLabel = (draft.suggested_label ?? '').trim();
        const nextLabel = userCustomizedLabel
          ? currentLabel
          : suggestedLabel || currentLabel;
        if (!userCustomizedLabel) {
          lastAutoLabelRef.current = nextLabel;
        }
        const nextSummary = draft.change_summary || latestSnapshot?.changeSummary || '';

        setDraftSeedData(draft.proposed_data);
        setDraftSeedLabel(nextLabel);
        setDraftSeedSummary(nextSummary);
        setEditorSession((s) => s + 1);
        setEditorDirty(false);
        setAiDraftApplied(true);
        setPreviewDiff(draft.diff);
        setPreviewSummary(nextSummary);
        setDiffOpen(true);
        liveDraftRef.current = {
          data: draft.proposed_data,
          label: nextLabel,
          changeSummary: nextSummary,
          isDirty: false,
        };

        const explanationMsg: ChatMessageOut = {
          id: `update-summary-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          recipe_id: targetRecipeId,
          version_id: activeVer.id,
          role: 'assistant',
          content: formatDraftUpdateMessage({
            changeSummary: nextSummary,
            diff: draft.incremental_diff ?? draft.diff,
            baseVersionNumber: activeVer.version_number,
            nextVersionNumber,
            isInitialDraft,
          }),
          model_used: '',
          created_at: new Date().toISOString(),
        };

        const replaceId = opts.replaceMessageId;
        pendingReplaceMsgIdRef.current = null;
        setChatMessages((prev) => {
          if (replaceId && prev.some((m) => m.id === replaceId)) {
            return prev.map((m) => (m.id === replaceId ? explanationMsg : m));
          }
          return [...prev, explanationMsg];
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!controller.signal.aborted && activeRecipeIdRef.current === targetRecipeId) {
          clearPendingReplaceMessage();
          const msg = err instanceof Error ? err.message : 'Could not draft update with AI.';
          setError(msg);
          setChatError(msg);
        }
      } finally {
        if (draftAbortRef.current === controller) {
          setDraftingAi(false);
        }
      }
    },
    [
      id,
      activeVer,
      draftSeedData,
      draftSeedLabel,
      nextVersionNumber,
      clearPendingReplaceMessage,
    ]
  );

  const handleApplyAiUpdateRef = useRef(handleApplyAiUpdate);
  handleApplyAiUpdateRef.current = handleApplyAiUpdate;

  // Auto-run AI draft once when arriving via ?draft=chat or ?draft=notes (only after target recipe/base loads)
  useEffect(() => {
    if (
      loading ||
      !detail ||
      !activeVer ||
      detail.id !== id ||
      (requestedBaseId && activeVer.id !== requestedBaseId) ||
      autoDraftFiredRef.current ||
      (initialDraftTrigger !== 'chat' && initialDraftTrigger !== 'notes')
    ) {
      return;
    }
    autoDraftFiredRef.current = true;

    const rawState =
      location.state && typeof location.state === 'object'
        ? (location.state as Record<string, unknown>)
        : null;
    const incomingInstruction =
      typeof rawState?.draftInstruction === 'string' && rawState.draftInstruction.trim()
        ? rawState.draftInstruction.trim()
        : undefined;

    // Strip ?draft= and draftInstruction state so refreshing the page never re-triggers an AI draft
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('draft');
    const nextQs = nextParams.toString();
    let nextState: Record<string, unknown> | null = null;
    if (rawState) {
      const { draftInstruction: _ignored, ...rest } = rawState;
      if (Object.keys(rest).length > 0) {
        nextState = rest;
      }
    }
    navigate(`${location.pathname}${nextQs ? `?${nextQs}` : ''}${location.hash}`, {
      replace: true,
      state: nextState,
    });

    handleApplyAiUpdate({
      source: initialDraftTrigger === 'notes' ? 'notes' : 'initial_chat',
      customInstruction: incomingInstruction,
    });
  }, [
    loading,
    detail,
    activeVer,
    id,
    requestedBaseId,
    initialDraftTrigger,
    searchParams,
    location.pathname,
    location.hash,
    location.state,
    navigate,
    handleApplyAiUpdate,
  ]);

  const handleSaveNewVersion = async ({
    data,
    label,
    changeSummary,
  }: {
    data: RecipeData;
    label: string;
    changeSummary: string;
  }) => {
    if (!id || !activeVer) return;
    const targetRecipeId = id;
    chatAbortRef.current?.abort();
    draftAbortRef.current?.abort();
    diffAbortRef.current?.abort();
    diffSeqRef.current += 1;
    clearPendingReplaceMessage();
    setIsStreaming(false);
    setStreamingText('');
    setDraftingAi(false);
    setDiffLoading(false);
    savingVersionRef.current = true;
    setSavingVersion(true);
    setError(null);
    try {
      const created = await api.createVersion(targetRecipeId, {
        parent_version_id: activeVer.id,
        label,
        change_summary: changeSummary,
        data,
        set_as_current: true,
      });
      if (activeRecipeIdRef.current !== targetRecipeId) return;
      navigate(`/recipes/${encodeURIComponent(targetRecipeId)}`, {
        replace: true,
        state: { versionId: created.id, showDiff: true },
      });
    } finally {
      if (activeRecipeIdRef.current === targetRecipeId) {
        savingVersionRef.current = false;
        setSavingVersion(false);
      }
    }
  };

  const handleBackToRecipe = () => {
    if (
      hasUnsavedChanges &&
      !savingVersion &&
      !window.confirm('You have unsaved changes to this recipe update. Discard them and go back?')
    ) {
      return;
    }
    if (id) {
      navigate(`/recipes/${encodeURIComponent(id)}`);
    } else {
      navigate('/');
    }
  };

  const handleResetDraft = () => {
    if (!activeVer) return;
    if (!window.confirm(`Reset your working draft back to v${activeVer.version_number}?`)) return;
    chatAbortRef.current?.abort();
    draftAbortRef.current?.abort();
    diffAbortRef.current?.abort();
    diffSeqRef.current += 1;
    clearPendingReplaceMessage();
    setIsStreaming(false);
    setStreamingText('');
    setDraftingAi(false);
    setDiffLoading(false);
    lastAutoLabelRef.current = '';
    setDraftSeedData(activeVer.data);
    setDraftSeedLabel('');
    setDraftSeedSummary('');
    setEditorSession((s) => s + 1);
    setEditorDirty(false);
    setAiDraftApplied(false);
    setPreviewDiff(null);
    setPreviewSummary('');
    setDiffOpen(false);
    liveDraftRef.current = {
      data: activeVer.data,
      label: '',
      changeSummary: '',
      isDirty: false,
    };
  };

  const handleSendChat = async (message: string) => {
    if (!id || !activeVer || draftingAi || savingVersion) return;
    chatAbortRef.current?.abort();
    const controller = new AbortController();
    chatAbortRef.current = controller;

    setChatError(null);
    setIsStreaming(true);
    setStreamingText('');

    const historyForApi: ChatTurn[] = toChatTurns(chatMessagesRef.current);

    const optimisticId = `temp-${Date.now()}`;
    const optimisticUser: ChatMessageOut = {
      id: optimisticId,
      recipe_id: id,
      version_id: activeVer.id,
      role: 'user',
      content: message,
      model_used: '',
      created_at: new Date().toISOString(),
    };
    setChatMessages((prev) => [...prev, optimisticUser]);
    let confirmedUser = false;

    const workingDraft = liveDraftRef.current?.data ?? draftSeedData ?? activeVer.data;

    try {
      await api.streamUpdateChat(
        id,
        {
          message,
          version_id: activeVer.id,
          draft_data: workingDraft,
          history: historyForApi,
        },
        {
          onStart: (userMsg, summary) => {
            if (controller.signal.aborted) return;
            confirmedUser = true;
            setServerContextSummary(summary);
            setChatMessages((prev) => prev.map((m) => (m.id === optimisticId ? userMsg : m)));
          },
          onToken: (tok) => {
            if (controller.signal.aborted) return;
            setStreamingText((prev) => prev + tok);
          },
          onDone: (assistantMsg) => {
            if (controller.signal.aborted) return;
            const parsed = parseChatMessage(assistantMsg.content, false);
            setChatMessages((prev) => [...prev, assistantMsg]);
            if (parsed.applyDraftInstruction) {
              void handleApplyAiUpdateRef.current({
                source: 'update_chat',
                customInstruction: parsed.applyDraftInstruction,
                replaceMessageId: assistantMsg.id,
                historyOverride: [
                  ...historyForApi,
                  { role: 'user' as const, content: message.trim().slice(0, 8000) },
                ].slice(-20),
              });
            }
          },
          onError: (errMsg) => {
            if (controller.signal.aborted) return;
            if (!confirmedUser) {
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
    chatAbortRef.current?.abort();
    draftAbortRef.current?.abort();
    pendingReplaceMsgIdRef.current = null;
    setDraftingAi(false);
    setIsStreaming(false);
    setStreamingText('');
    setChatError(null);
    setChatMessages([]);
  };

  const handleAddNote = async (payload: {
    version_id: string;
    content: string;
    rating: number | null;
    cooked_at: string | null;
  }) => {
    if (!id || !activeVer) return;
    const targetRecipeId = id;
    await api.createNote(targetRecipeId, payload);
    if (activeRecipeIdRef.current !== targetRecipeId) return;
    await loadRecipe(activeVer.id, { preserveWorkingDraft: true });
    setServerContextSummary(null);
  };

  const handleDeleteNote = async (noteId: string) => {
    if (!id || !activeVer) return;
    const targetRecipeId = id;
    await api.deleteNote(noteId);
    if (activeRecipeIdRef.current !== targetRecipeId) return;
    await loadRecipe(activeVer.id, { preserveWorkingDraft: true });
    setServerContextSummary(null);
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-10 w-64 animate-pulse rounded-xl bg-[#E5DDD2]/60" />
        <div className="h-96 animate-pulse rounded-2xl border border-[#E5DDD2] bg-white" />
      </div>
    );
  }

  if (!detail || !activeVer || !draftSeedData) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-rose-900">
        <p className="font-medium">{error || 'Recipe not found.'}</p>
        <div className="mt-3 flex items-center gap-4 text-sm">
          {id && (
            <Link to={`/recipes/${encodeURIComponent(id)}`} className="underline">
              Back to Recipe
            </Link>
          )}
          <Link to="/" className="underline">
            Back to Cookbook
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <button
            type="button"
            onClick={handleBackToRecipe}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#6B6056] hover:text-[#1F1B18]"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Recipe
          </button>

          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-semibold text-[#1F1B18] sm:text-3xl">
              Update: {detail.title}
            </h1>
            <span className="rounded-xl border border-[#C8553D]/30 bg-[#FDF1EE] px-2.5 py-1 font-mono text-xs font-semibold text-[#C8553D]">
              v{activeVer.version_number} → v{nextVersionNumber}
            </span>
            {hasUnsavedChanges && (
              <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
                Unsaved draft
              </span>
            )}
          </div>
          <p className="text-xs text-[#6B6056]">
            Discuss changes with AI on the right, tweak the recipe directly on the left, and commit
            as <strong>v{nextVersionNumber}</strong> when ready.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-expanded={diffOpen}
            onClick={() => {
              if (diffOpen) {
                setDiffOpen(false);
              } else {
                handleRefreshDiff();
              }
            }}
            disabled={diffLoading}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-medium transition ${
              diffOpen
                ? 'border-[#C8553D] bg-[#FDF1EE] text-[#C8553D]'
                : 'border-[#E5DDD2] bg-white text-[#1F1B18] hover:bg-[#F2ECE3]'
            }`}
          >
            <GitBranch className="h-4 w-4" />
            {diffLoading ? 'Checking...' : diffOpen ? 'Hide Diff' : 'Preview Diff'}
          </button>

          {hasUnsavedChanges && (
            <button
              type="button"
              onClick={handleResetDraft}
              disabled={savingVersion || draftingAi || isStreaming}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5DDD2] bg-white px-3 py-2 text-sm font-medium text-[#6B6056] hover:bg-[#F2ECE3] hover:text-[#1F1B18] disabled:opacity-50"
            >
              <RotateCcw className="h-4 w-4" />
              Reset
            </button>
          )}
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

      {/* Two-Column Update Studio */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Diff Preview + Recipe Editor */}
        <div className="min-w-0 space-y-5 lg:col-span-7">
          {diffOpen && (
            <div className="space-y-3 rounded-2xl border border-[#C8553D]/30 bg-white p-5 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5DDD2] pb-2.5">
                <span className="text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
                  Diff Preview vs v{activeVer.version_number}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleRefreshDiff}
                    disabled={diffLoading}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-2.5 py-1 text-xs font-medium text-[#1F1B18] hover:bg-[#F2ECE3] disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${diffLoading ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                  <button
                    type="button"
                    onClick={() => setDiffOpen(false)}
                    aria-label="Close diff preview"
                    className="rounded-lg p-1 text-[#6B6056] hover:bg-[#F2ECE3]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {diffLoading && !previewDiff ? (
                <div className="h-20 animate-pulse rounded-xl bg-[#FAF7F2]" />
              ) : previewDiff ? (
                <DiffViewer
                  diff={previewDiff}
                  fromLabel={`v${activeVer.version_number}`}
                  toLabel={`Draft v${nextVersionNumber}`}
                  changeSummary={previewSummary}
                  compact
                />
              ) : null}
            </div>
          )}

          <div className="rounded-2xl border border-[#E5DDD2] bg-white p-4 shadow-2xs sm:p-6">
            <RecipeEditor
              key={`update-editor-${activeVer.id}-${editorSession}`}
              initialData={draftSeedData}
              submitLabel={`Save as v${nextVersionNumber}`}
              submitting={savingVersion || draftingAi}
              showVersionFields
              initialLabel={draftSeedLabel}
              initialChangeSummary={draftSeedSummary}
              defaultEditMode={miseEnPlaceEnabled ? 'mise_en_place' : 'cookbook'}
              onSyncModes={async (draftData, sourceMode, signal) => {
                draftAbortRef.current?.abort();
                clearPendingReplaceMessage();
                setDraftingAi(false);
                const res = await api.syncModes(
                  { data: draftData, source_mode: sourceMode },
                  signal
                );
                return res.data;
              }}
              onDraftChange={(snapshot) => {
                liveDraftRef.current = snapshot;
                setEditorDirty(snapshot.isDirty);
              }}
              onSubmit={handleSaveNewVersion}
              onCancel={handleBackToRecipe}
            />
          </div>
        </div>

        {/* Right: Sticky AI Update Assistant + Cook Notes */}
        <aside className="min-w-0 lg:col-span-5">
          <div className="sticky top-20 flex flex-col rounded-2xl border border-[#E5DDD2] bg-white p-4 shadow-2xs lg:h-[calc(100vh-6rem)]">
            <div className="mb-3 grid shrink-0 grid-cols-2 gap-1 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] p-1">
              <button
                type="button"
                aria-pressed={rightTab === 'chat'}
                onClick={() => setRightTab('chat')}
                className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                  rightTab === 'chat'
                    ? 'bg-white text-[#1F1B18] shadow-xs'
                    : 'text-[#6B6056] hover:text-[#1F1B18]'
                }`}
              >
                <Bot className="h-3.5 w-3.5" />
                <span>Update Chat</span>
                {chatMessages.length > 0 && (
                  <span className="rounded-full bg-[#F2ECE3] px-1.5 py-0.5 font-mono text-[10px]">
                    {chatMessages.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                aria-pressed={rightTab === 'notes'}
                onClick={() => setRightTab('notes')}
                className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                  rightTab === 'notes'
                    ? 'bg-white text-[#1F1B18] shadow-xs'
                    : 'text-[#6B6056] hover:text-[#1F1B18]'
                }`}
              >
                <MessageSquareText className="h-3.5 w-3.5" />
                <span>Notes</span>
                {detail.notes.length > 0 && (
                  <span className="rounded-full bg-[#F2ECE3] px-1.5 py-0.5 font-mono text-[10px]">
                    {detail.notes.length}
                  </span>
                )}
              </button>
            </div>

            {rightTab === 'chat' ? (
              <div className="flex h-[500px] min-h-0 flex-1 flex-col overflow-hidden lg:h-full">
                <ChatPanel
                  messages={chatMessages}
                  contextSummary={contextSummary}
                  streamingText={streamingText}
                  isStreaming={isStreaming}
                  error={chatError}
                  onSend={handleSendChat}
                  onClear={handleClearChat}
                  onDraftFromChat={(instruction) =>
                    handleApplyAiUpdate({
                      source: 'suggestion',
                      customInstruction: instruction,
                    })
                  }
                  showHeaderDraftButton={false}
                  draftSuggestionTitle="Suggested edit for your draft"
                  draftSuggestionActionLabel="Apply to Draft"
                  drafting={draftingAi || savingVersion}
                  inputDisabled={draftingAi || savingVersion}
                  starterPrompts={UPDATE_STARTER_PROMPTS}
                  emptyStateText="Dedicated update chat (separate from cooking chat). Discuss tweaks freely — the draft only changes when you explicitly ask me to update it."
                  placeholder="Discuss changes, or ask AI to update the draft... (Enter to send)"
                  clearConfirmText="Clear this update chat session? Your recipe & cooking chat stays untouched."
                  contextStatusNote={
                    hasUnsavedChanges
                      ? 'Reads unsaved draft · Separate from cooking chat'
                      : 'Separate from cooking chat'
                  }
                  statusBanner={
                    draftingAi ? (
                      <div className="flex items-center justify-between gap-2 rounded-xl border border-[#C8553D]/30 bg-[#FDF1EE] px-3 py-2 text-xs text-[#A9422D]">
                        <span className="inline-flex items-center gap-2 font-medium">
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#C8553D]" />
                          Updating recipe draft &amp; checking diff...
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            draftAbortRef.current?.abort();
                            clearPendingReplaceMessage();
                            setDraftingAi(false);
                          }}
                          className="rounded-md border border-rose-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-rose-800 hover:bg-rose-50"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : null
                  }
                  fillHeight
                />
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <NotesPanel
                  notes={detail.notes}
                  activeVersionId={activeVer.id}
                  activeVersionNumber={activeVer.version_number}
                  nextVersionNumber={nextVersionNumber}
                  onAddNote={handleAddNote}
                  onDeleteNote={handleDeleteNote}
                  onDraftFromNotes={() => handleApplyAiUpdate({ source: 'notes' })}
                  drafting={draftingAi || savingVersion || isStreaming}
                />
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
