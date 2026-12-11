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
  Sparkles,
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
  RecipeData,
  RecipeDetailOut,
  RecipeDiff,
} from '../types/recipe';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';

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
  const [savingVersion, setSavingVersion] = useState(false);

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

  // Right Panel: AI Update Chat + Cook Notes
  const [rightTab, setRightTab] = useState<'chat' | 'notes'>(
    initialDraftTrigger === 'notes' ? 'notes' : 'chat'
  );
  const [aiInstruction, setAiInstruction] = useState('');
  const [draftingAi, setDraftingAi] = useState(false);

  const [chatMessages, setChatMessages] = useState<ChatMessageOut[]>([]);
  const [contextSummary, setContextSummary] = useState<ChatContextSummary | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const isStreamingRef = useRef(false);
  isStreamingRef.current = isStreaming;
  const [chatError, setChatError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);
  const chatLoadSeqRef = useRef(0);
  const chatAbortRef = useRef<AbortController | null>(null);
  const draftAbortRef = useRef<AbortController | null>(null);
  const diffAbortRef = useRef<AbortController | null>(null);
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
    chatAbortRef.current?.abort();
    draftAbortRef.current?.abort();
    diffAbortRef.current?.abort();
    diffSeqRef.current += 1;
    autoDraftFiredRef.current = false;
    setDetail(null);
    setDraftSeedData(null);
    setError(null);
    setDraftingAi(false);
    setDiffLoading(false);
    setSavingVersion(false);
    setChatMessages([]);
    setContextSummary(null);
    setChatError(null);
    setIsStreaming(false);
    setStreamingText('');
    setLoading(true);
    loadRecipe(requestedBaseId);
    loadChat(requestedBaseId);

    return () => {
      chatAbortRef.current?.abort();
      draftAbortRef.current?.abort();
      diffAbortRef.current?.abort();
    };
  }, [id, requestedBaseId, loadRecipe, loadChat]);

  const activeVer = detail?.active_version;
  const hasUnsavedChanges = editorDirty || aiDraftApplied;

  const nextVersionNumber = useMemo(() => {
    if (!detail || detail.versions.length === 0) return 2;
    return Math.max(...detail.versions.map((v) => v.version_number), 0) + 1;
  }, [detail]);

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
      source: 'instruction' | 'chat' | 'notes';
      customInstruction?: string;
      clearInstructionInput?: boolean;
    }) => {
      if (!id || !activeVer || savingVersion) return;
      draftAbortRef.current?.abort();
      diffAbortRef.current?.abort();
      diffSeqRef.current += 1;
      setDiffLoading(false);
      const controller = new AbortController();
      draftAbortRef.current = controller;

      const targetRecipeId = id;
      const snapshot = liveDraftRef.current;
      const workingData = snapshot?.data ?? draftSeedData ?? activeVer.data;

      const trimmedCustom = opts.customInstruction?.trim() ?? '';
      const instruction =
        trimmedCustom ||
        (opts.source === 'notes'
          ? 'Incorporate the cook notes into an improved next version of this recipe.'
          : 'Incorporate our recent chat discussion and cook notes into an improved next version of this recipe.');

      setDraftingAi(true);
      setError(null);
      try {
        const draft = await api.draftNextVersion(
          targetRecipeId,
          {
            base_version_id: activeVer.id,
            instruction,
            include_notes: true,
            include_chat: opts.source !== 'notes',
            draft_data: hasUnsavedChanges ? workingData : null,
          },
          controller.signal
        );
        if (controller.signal.aborted || activeRecipeIdRef.current !== targetRecipeId) return;

        const latestSnapshot = liveDraftRef.current;
        const nextLabel =
          latestSnapshot !== null
            ? latestSnapshot.label || 'AI-refined'
            : draftSeedLabel || 'AI-refined';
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
        if (opts.clearInstructionInput) {
          setAiInstruction('');
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!controller.signal.aborted && activeRecipeIdRef.current === targetRecipeId) {
          setError(err instanceof Error ? err.message : 'Could not draft update with AI.');
        }
      } finally {
        if (draftAbortRef.current === controller) {
          setDraftingAi(false);
        }
      }
    },
    [id, activeVer, draftSeedData, draftSeedLabel, hasUnsavedChanges, savingVersion]
  );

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
      source: incomingInstruction ? 'instruction' : initialDraftTrigger,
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
    draftAbortRef.current?.abort();
    diffAbortRef.current?.abort();
    diffSeqRef.current += 1;
    setDraftingAi(false);
    setDiffLoading(false);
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
      chatAbortRef.current?.abort();
      navigate(`/recipes/${encodeURIComponent(targetRecipeId)}`, {
        replace: true,
        state: { versionId: created.id, showDiff: true },
      });
    } finally {
      if (activeRecipeIdRef.current === targetRecipeId) {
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
    draftAbortRef.current?.abort();
    diffAbortRef.current?.abort();
    diffSeqRef.current += 1;
    setDraftingAi(false);
    setDiffLoading(false);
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
    if (!id || !activeVer) return;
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
      version_id: activeVer.id,
      role: 'user',
      content: message,
      model_used: '',
      created_at: new Date().toISOString(),
    };
    setChatMessages((prev) => [...prev, optimisticUser]);
    let persistedUserConfirmed = false;

    const workingDraft = liveDraftRef.current?.data ?? draftSeedData ?? activeVer.data;

    try {
      await api.streamChat(
        id,
        {
          message,
          version_id: activeVer.id,
          draft_data: workingDraft,
        },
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
    await Promise.all([
      loadRecipe(activeVer.id, { preserveWorkingDraft: true }),
      loadChat(activeVer.id, { preserveMessagesWhileStreaming: true }),
    ]);
  };

  const handleDeleteNote = async (noteId: string) => {
    if (!id || !activeVer) return;
    const targetRecipeId = id;
    await api.deleteNote(noteId);
    if (activeRecipeIdRef.current !== targetRecipeId) return;
    await Promise.all([
      loadRecipe(activeVer.id, { preserveWorkingDraft: true }),
      loadChat(activeVer.id, { preserveMessagesWhileStreaming: true }),
    ]);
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
              disabled={savingVersion || draftingAi}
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

            {rightTab === 'chat' && (
              <div className="mb-3 shrink-0 space-y-2 rounded-xl border border-[#C8553D]/25 bg-[#FDF1EE]/60 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1F1B18]">
                    <Sparkles className="h-3.5 w-3.5 text-[#C8553D]" />
                    Apply AI Edit to Draft
                  </span>
                  {hasUnsavedChanges && (
                    <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-[#2E5443]">
                      Reads your edits
                    </span>
                  )}
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (draftingAi || isStreaming || savingVersion) return;
                    handleApplyAiUpdate({
                      source: aiInstruction.trim() ? 'instruction' : 'chat',
                      customInstruction: aiInstruction,
                      clearInstructionInput: Boolean(aiInstruction.trim()),
                    });
                  }}
                  className="flex gap-1.5"
                >
                  <input
                    type="text"
                    aria-label="Instruction to update recipe draft with AI"
                    value={aiInstruction}
                    onChange={(e) => setAiInstruction(e.target.value)}
                    disabled={draftingAi || isStreaming || savingVersion}
                    placeholder='e.g. "Make it spicier" or leave blank to apply chat'
                    className="min-w-0 flex-1 rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1.5 text-xs focus:border-[#C8553D] focus:outline-none disabled:opacity-50"
                  />
                  {draftingAi ? (
                    <button
                      type="button"
                      onClick={() => {
                        draftAbortRef.current?.abort();
                        setDraftingAi(false);
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100"
                    >
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Cancel
                    </button>
                  ) : (
                    <button
                      type="submit"
                      disabled={isStreaming || savingVersion}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#C8553D] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#A9422D] disabled:opacity-50"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Apply
                    </button>
                  )}
                </form>
              </div>
            )}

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
                      source: instruction ? 'instruction' : 'chat',
                      customInstruction: instruction,
                    })
                  }
                  draftButtonLabel="Apply chat to draft"
                  draftSuggestionTitle="Suggested edit for your draft"
                  draftSuggestionActionLabel="Apply to Draft"
                  drafting={draftingAi || savingVersion}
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
