import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Bot, GitBranch, Loader2, MessageSquareText, RefreshCw, RotateCcw, X } from 'lucide-react';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import { ChatPanel } from '../components/ChatPanel';
import { DiffViewer } from '../components/DiffViewer';
import { NotesPanel } from '../components/NotesPanel';
import { RecipeEditor } from '../components/RecipeEditor';
import { Alert, Badge, Button, Card, SegmentedTabs } from '../components/ui';
import { useStreamingChat } from '../hooks/useStreamingChat';
import type { ChatContextSummary, ChatMessageOut, ChatTurn, RecipeData, RecipeDiff } from '../types/recipe';
import { parseChatMessage } from '../utils/chatActions';
import { formatDraftUpdateMessage } from '../utils/formatDraftSummary';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';
import { errMsg, isAbortError, toChatTurns } from '../utils/recipeHelpers';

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
  const queryClient = useQueryClient();
  const [miseEnPlaceEnabled] = useMiseEnPlacePreference();
  const chat = useStreamingChat();

  const requestedBaseId = searchParams.get('base') || undefined;
  const initialDraftTrigger = searchParams.get('draft');
  const routeKey = `${id ?? ''}:${requestedBaseId ?? 'current'}`;

  const [actionError, setActionError] = useState<string | null>(null);
  const [draftSeed, setDraftSeed] = useState<{ routeKey: string; data: RecipeData } | null>(null);
  const draftSeedData = draftSeed?.routeKey === routeKey ? draftSeed.data : null;
  const [draftSeedLabel, setDraftSeedLabel] = useState('');
  const [draftSeedSummary, setDraftSeedSummary] = useState('');
  const [editorSession, setEditorSession] = useState(0);
  const [editorDirty, setEditorDirty] = useState(false);
  const [aiDraftApplied, setAiDraftApplied] = useState(false);
  const aiDraftAppliedRef = useRef(false);
  aiDraftAppliedRef.current = aiDraftApplied;

  const liveDraftRef = useRef<{ data: RecipeData; label: string; changeSummary: string; isDirty: boolean } | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [previewDiff, setPreviewDiff] = useState<RecipeDiff | null>(null);
  const [previewSummary, setPreviewSummary] = useState('');
  const diffSeqRef = useRef(0);

  const [rightTab, setRightTab] = useState<'chat' | 'notes'>('chat');
  const [draftingAi, setDraftingAi] = useState(false);

  const mountedRef = useRef(true);
  const seededKeyRef = useRef<string | null>(null);
  const draftAbortRef = useRef<AbortController | null>(null);
  const diffAbortRef = useRef<AbortController | null>(null);
  const pendingReplaceMsgIdRef = useRef<string | null>(null);
  const lastAutoLabelRef = useRef('');
  const activeRecipeIdRef = useRef(id);
  activeRecipeIdRef.current = id;
  const autoDraftFiredRef = useRef(false);

  const recipeQuery = useQuery({
    queryKey: queryKeys.recipe(id ?? '', requestedBaseId),
    queryFn: ({ signal }) => api.getRecipe(id!, requestedBaseId, signal),
    enabled: Boolean(id),
  });

  const detail = recipeQuery.data ?? null;
  const activeVer = detail?.active_version;

  const clearPendingReplaceMessage = useCallback(() => {
    const pendingId = pendingReplaceMsgIdRef.current;
    if (!pendingId) return;
    pendingReplaceMsgIdRef.current = null;
    chat.setMessages((prev) => prev.filter((m) => m.id !== pendingId));
  }, [chat.setMessages]);

  const resetDraftSeed = useCallback((baseData: RecipeData) => {
    lastAutoLabelRef.current = '';
    setDraftSeed({ routeKey, data: baseData });
    setDraftSeedLabel('');
    setDraftSeedSummary('');
    setEditorSession((s) => s + 1);
    setEditorDirty(false);
    setAiDraftApplied(false);
    setPreviewDiff(null);
    setPreviewSummary('');
    setDiffOpen(false);
    liveDraftRef.current = { data: baseData, label: '', changeSummary: '', isDirty: false };
  }, [routeKey]);

  const abortAllInFlight = useCallback(() => {
    chat.abort();
    draftAbortRef.current?.abort();
    diffAbortRef.current?.abort();
    diffSeqRef.current += 1;
    clearPendingReplaceMessage();
    setDraftingAi(false);
    setDiffLoading(false);
  }, [chat.abort, clearPendingReplaceMessage]);

  useEffect(() => {
    mountedRef.current = true;
    abortAllInFlight();
    chat.reset();
    seededKeyRef.current = null;
    lastAutoLabelRef.current = '';
    autoDraftFiredRef.current = false;
    setDraftSeed(null);
    setActionError(null);
    return () => {
      mountedRef.current = false;
      draftAbortRef.current?.abort();
      diffAbortRef.current?.abort();
    };
  }, [routeKey, abortAllInFlight, chat.reset]);

  useEffect(() => {
    if (!detail || !activeVer || detail.id !== id || (requestedBaseId && activeVer.id !== requestedBaseId) || seededKeyRef.current === routeKey) return;
    seededKeyRef.current = routeKey;
    resetDraftSeed(activeVer.data);
  }, [detail, activeVer, id, requestedBaseId, routeKey, resetDraftSeed]);

  const saveVersionMutation = useMutation({
    mutationFn: ({ targetId, parentId, data, label, changeSummary }: { targetId: string; parentId: string; data: RecipeData; label: string; changeSummary: string }) =>
      api.createVersion(targetId, { parent_version_id: parentId, label, change_summary: changeSummary, data, set_as_current: true }),
    onSuccess: (created, { targetId }) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll });
      void queryClient.invalidateQueries({ queryKey: queryKeys.recipeAll(targetId), refetchType: 'none' });
      void queryClient.invalidateQueries({ queryKey: queryKeys.chatAll(targetId), refetchType: 'none' });
      if (mountedRef.current && activeRecipeIdRef.current === targetId) {
        navigate(`/recipes/${encodeURIComponent(targetId)}`, { replace: true, state: { versionId: created.id, showDiff: true } });
      }
    },
  });

  const savingVersion = saveVersionMutation.isPending;
  const savingVersionRef = useRef(false);
  savingVersionRef.current = savingVersion;

  const hasUnsavedChanges = editorDirty || aiDraftApplied;

  const contextSummary: ChatContextSummary | null = useMemo(() => {
    if (chat.contextSummary) return chat.contextSummary;
    if (!detail || !activeVer) return null;
    return {
      active_version_number: activeVer.version_number,
      versions_count: detail.versions.length,
      diffs_count: detail.versions.filter((v) => v.parent_version_id !== null).length,
      notes_count: detail.notes.length,
    };
  }, [chat.contextSummary, detail, activeVer]);

  const nextVersionNumber = useMemo(
    () => (detail?.versions.length ? Math.max(...detail.versions.map((v) => v.version_number), 0) + 1 : 2),
    [detail]
  );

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
      const res = await api.previewVersionDiff(id, { base_version_id: activeVer.id, proposed_data: proposedData }, controller.signal);
      if (controller.signal.aborted || seq !== diffSeqRef.current) return;
      setPreviewDiff(res.diff);
      setPreviewSummary(snapshot ? snapshot.changeSummary : draftSeedSummary);
    } catch (err) {
      if (!isAbortError(err) && seq === diffSeqRef.current) setActionError(errMsg(err, 'Could not compute diff preview.'));
    } finally {
      if (seq === diffSeqRef.current) setDiffLoading(false);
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

      const targetId = id;
      const snapshot = liveDraftRef.current;
      const workingData = snapshot?.data ?? draftSeedData ?? activeVer.data;
      const draftHasChanges = aiDraftAppliedRef.current || Boolean(snapshot?.isDirty);
      const instruction =
        opts.customInstruction?.trim() ||
        (opts.source === 'notes'
          ? 'Incorporate the cook notes into an improved next version of this recipe.'
          : 'Incorporate our recent chat discussion and cook notes into an improved next version of this recipe.');

      const useUpdateChatHistory = opts.source === 'update_chat' || opts.source === 'suggestion';
      const updateChatHistory: ChatTurn[] | null = useUpdateChatHistory
        ? (opts.historyOverride ?? toChatTurns(chat.messagesRef.current.filter((m) => m.id !== opts.replaceMessageId))).slice(-20)
        : null;

      setRightTab('chat');
      setDraftingAi(true);
      setActionError(null);
      chat.setError(null);
      try {
        const draft = await api.draftNextVersion(
          targetId,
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
        if (controller.signal.aborted || activeRecipeIdRef.current !== targetId) return;

        const latest = liveDraftRef.current;
        const currentLabel = (latest !== null ? latest.label : draftSeedLabel).trim();
        const userCustomizedLabel = currentLabel.length > 0 && currentLabel !== lastAutoLabelRef.current;
        const nextLabel = userCustomizedLabel ? currentLabel : (draft.suggested_label ?? '').trim() || currentLabel;
        if (!userCustomizedLabel) lastAutoLabelRef.current = nextLabel;
        const nextSummary = draft.change_summary || latest?.changeSummary || '';

        setDraftSeed({ routeKey, data: draft.proposed_data });
        setDraftSeedLabel(nextLabel);
        setDraftSeedSummary(nextSummary);
        setEditorSession((s) => s + 1);
        setEditorDirty(false);
        setAiDraftApplied(true);
        setPreviewDiff(draft.diff);
        setPreviewSummary(nextSummary);
        setDiffOpen(true);
        liveDraftRef.current = { data: draft.proposed_data, label: nextLabel, changeSummary: nextSummary, isDirty: false };

        const explanationMsg: ChatMessageOut = {
          id: `update-summary-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          recipe_id: targetId,
          version_id: activeVer.id,
          role: 'assistant',
          content: formatDraftUpdateMessage({
            changeSummary: nextSummary,
            diff: draft.incremental_diff ?? draft.diff,
            baseVersionNumber: activeVer.version_number,
            nextVersionNumber,
            isInitialDraft: !draftHasChanges,
          }),
          model_used: '',
          created_at: new Date().toISOString(),
        };
        const replaceId = opts.replaceMessageId;
        pendingReplaceMsgIdRef.current = null;
        chat.setMessages((prev) =>
          replaceId && prev.some((m) => m.id === replaceId)
            ? prev.map((m) => (m.id === replaceId ? explanationMsg : m))
            : [...prev, explanationMsg]
        );
      } catch (err) {
        if (!isAbortError(err) && !controller.signal.aborted && activeRecipeIdRef.current === targetId) {
          clearPendingReplaceMessage();
          const msg = errMsg(err, 'Could not draft update with AI.');
          setActionError(msg);
          chat.setError(msg);
        }
      } finally {
        if (draftAbortRef.current === controller) setDraftingAi(false);
      }
    },
    [id, routeKey, activeVer, draftSeedData, draftSeedLabel, nextVersionNumber, clearPendingReplaceMessage, chat.messagesRef, chat.setError, chat.setMessages]
  );

  const handleApplyAiUpdateRef = useRef(handleApplyAiUpdate);
  handleApplyAiUpdateRef.current = handleApplyAiUpdate;

  // Auto-run AI draft once when arriving via ?draft=chat or ?draft=notes
  useEffect(() => {
    if (
      recipeQuery.isPending || !detail || !activeVer || !draftSeedData || detail.id !== id ||
      (requestedBaseId && activeVer.id !== requestedBaseId) ||
      autoDraftFiredRef.current || (initialDraftTrigger !== 'chat' && initialDraftTrigger !== 'notes')
    ) return;
    autoDraftFiredRef.current = true;

    const rawState = location.state && typeof location.state === 'object' ? (location.state as Record<string, unknown>) : null;
    const incomingInstruction = typeof rawState?.draftInstruction === 'string' && rawState.draftInstruction.trim()
      ? rawState.draftInstruction.trim() : undefined;

    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('draft');
    const nextQs = nextParams.toString();
    let nextState: Record<string, unknown> | null = null;
    if (rawState) {
      const { draftInstruction: _ignored, ...rest } = rawState;
      if (Object.keys(rest).length > 0) nextState = rest;
    }
    navigate(`${location.pathname}${nextQs ? `?${nextQs}` : ''}${location.hash}`, { replace: true, state: nextState });
    void handleApplyAiUpdate({ source: initialDraftTrigger === 'notes' ? 'notes' : 'initial_chat', customInstruction: incomingInstruction });
  }, [recipeQuery.isPending, detail, activeVer, draftSeedData, id, requestedBaseId, initialDraftTrigger, searchParams, location, navigate, handleApplyAiUpdate]);

  const handleSaveNewVersion = async ({ data, label, changeSummary }: { data: RecipeData; label: string; changeSummary: string }) => {
    if (!id || !activeVer) return;
    abortAllInFlight();
    setActionError(null);
    await saveVersionMutation.mutateAsync({ targetId: id, parentId: activeVer.id, data, label, changeSummary });
  };

  const handleBackToRecipe = () => {
    if (hasUnsavedChanges && !savingVersion && !window.confirm('You have unsaved changes to this recipe update. Discard them and go back?')) return;
    navigate(id ? `/recipes/${encodeURIComponent(id)}` : '/');
  };

  const handleSendChat = async (message: string) => {
    if (!id || !activeVer || draftingAi || savingVersion) return;
    const historyForApi = toChatTurns(chat.messagesRef.current);
    await chat.sendTurn(
      id,
      activeVer.id,
      message,
      (handlers, sig) =>
        api.streamUpdateChat(
          id,
          { message, version_id: activeVer.id, draft_data: liveDraftRef.current?.data ?? draftSeedData ?? activeVer.data, history: historyForApi },
          handlers,
          sig
        ),
      (assistantMsg) => {
        const parsed = parseChatMessage(assistantMsg.content, false);
        if (parsed.applyDraftInstruction) {
          void handleApplyAiUpdateRef.current({
            source: 'update_chat',
            customInstruction: parsed.applyDraftInstruction,
            replaceMessageId: assistantMsg.id,
            historyOverride: [...historyForApi, { role: 'user' as const, content: message.trim().slice(0, 8000) }].slice(-20),
          });
        }
      }
    );
  };

  const error = actionError ?? (recipeQuery.error ? errMsg(recipeQuery.error, 'Failed to load recipe.') : null);

  if (recipeQuery.isPending || (detail && !draftSeedData)) {
    return (
      <div className="space-y-4">
        <div className="h-10 w-64 animate-pulse rounded-xl bg-[#E5DDD2]/60" />
        <div className="h-96 animate-pulse rounded-2xl border border-[#E5DDD2] bg-white" />
      </div>
    );
  }

  if (!detail || !activeVer || !draftSeedData) {
    return (
      <Alert tone="error" size="lg">
        <p className="font-medium">{error || 'Recipe not found.'}</p>
        <div className="mt-3 flex items-center gap-4 text-sm">
          {id && <Link to={`/recipes/${encodeURIComponent(id)}`} className="underline">Back to Recipe</Link>}
          <Link to="/" className="underline">Back to Cookbook</Link>
        </div>
      </Alert>
    );
  }

  const refreshNotesPreserveDraft = async () => {
    const targetId = id;
    if (!targetId || activeRecipeIdRef.current !== targetId) return;
    await queryClient.invalidateQueries({ queryKey: queryKeys.recipeAll(targetId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.chatAll(targetId), refetchType: 'none' });
    void queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll });
    if (mountedRef.current && activeRecipeIdRef.current === targetId) chat.setContextSummary(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <button type="button" onClick={handleBackToRecipe} className="inline-flex items-center gap-1 text-xs font-medium text-[#6B6056] hover:text-[#1F1B18]">
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Recipe
          </button>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-semibold text-[#1F1B18] sm:text-3xl">Update: {detail.title}</h1>
            <Badge tone="terracotta" size="md" mono>v{activeVer.version_number} → v{nextVersionNumber}</Badge>
            {hasUnsavedChanges && <Badge tone="amber">Unsaved draft</Badge>}
          </div>
          <p className="text-xs text-[#6B6056]">
            Discuss changes with AI on the right, tweak the recipe directly on the left, and commit as <strong>v{nextVersionNumber}</strong> when ready.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant={diffOpen ? 'softTerracotta' : 'secondary'} aria-expanded={diffOpen} onClick={() => (diffOpen ? setDiffOpen(false) : void handleRefreshDiff())} disabled={diffLoading} icon={<GitBranch className="h-4 w-4" />}>
            {diffLoading ? 'Checking...' : diffOpen ? 'Hide Diff' : 'Preview Diff'}
          </Button>
          {hasUnsavedChanges && (
            <Button
              variant="secondary"
              disabled={savingVersion || draftingAi || chat.isStreaming}
              onClick={() => {
                if (!window.confirm(`Reset your working draft back to v${activeVer.version_number}?`)) return;
                abortAllInFlight();
                resetDraftSeed(activeVer.data);
              }}
              icon={<RotateCcw className="h-4 w-4" />}
            >
              Reset
            </Button>
          )}
        </div>
      </div>

      {error && <Alert tone="error">{error}</Alert>}

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="min-w-0 space-y-5 lg:col-span-7">
          {diffOpen && (
            <Card tone="terracotta" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5DDD2] pb-2.5">
                <span className="text-xs font-semibold uppercase tracking-wider text-[#6B6056]">Diff Preview vs v{activeVer.version_number}</span>
                <div className="flex items-center gap-2">
                  <Button variant="secondary" size="xs" onClick={() => void handleRefreshDiff()} disabled={diffLoading} icon={<RefreshCw className={`h-3 w-3 ${diffLoading ? 'animate-spin' : ''}`} />}>
                    Refresh
                  </Button>
                  <Button variant="ghost" size="icon" onClick={() => setDiffOpen(false)} aria-label="Close diff preview" icon={<X className="h-4 w-4" />} />
                </div>
              </div>
              {diffLoading && !previewDiff ? (
                <div className="h-20 animate-pulse rounded-xl bg-[#FAF7F2]" />
              ) : previewDiff ? (
                <DiffViewer diff={previewDiff} fromLabel={`v${activeVer.version_number}`} toLabel={`Draft v${nextVersionNumber}`} changeSummary={previewSummary} compact />
              ) : null}
            </Card>
          )}

          <Card padding="none" className="p-4 sm:p-6">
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
                return (await api.syncModes({ data: draftData, source_mode: sourceMode }, signal)).data;
              }}
              onDraftChange={(snapshot) => { liveDraftRef.current = snapshot; setEditorDirty(snapshot.isDirty); }}
              onSubmit={handleSaveNewVersion}
              onCancel={handleBackToRecipe}
            />
          </Card>
        </div>

        <aside className="min-w-0 lg:col-span-5">
          <Card padding="sm" className="sticky top-20 flex flex-col lg:h-[calc(100vh-6rem)]">
            <SegmentedTabs
              className="mb-3 shrink-0"
              value={rightTab}
              onChange={setRightTab}
              items={[
                { id: 'chat', label: 'Update Chat', icon: <Bot className="h-3.5 w-3.5" />, count: chat.messages.length },
                { id: 'notes', label: 'Notes', icon: <MessageSquareText className="h-3.5 w-3.5" />, count: detail.notes.length },
              ]}
            />
            {rightTab === 'chat' ? (
              <div className="flex h-[500px] min-h-0 flex-1 flex-col overflow-hidden lg:h-full">
                <ChatPanel
                  messages={chat.messages}
                  contextSummary={contextSummary}
                  streamingText={chat.streamingText}
                  isStreaming={chat.isStreaming}
                  error={chat.error}
                  onSend={handleSendChat}
                  onClear={async () => {
                    draftAbortRef.current?.abort();
                    pendingReplaceMsgIdRef.current = null;
                    setDraftingAi(false);
                    chat.reset();
                  }}
                  onDraftFromChat={(instruction) => void handleApplyAiUpdate({ source: 'suggestion', customInstruction: instruction })}
                  showHeaderDraftButton={false}
                  draftSuggestionTitle="Suggested edit for your draft"
                  draftSuggestionActionLabel="Apply to Draft"
                  drafting={draftingAi || savingVersion}
                  inputDisabled={draftingAi || savingVersion}
                  starterPrompts={UPDATE_STARTER_PROMPTS}
                  emptyStateText="Dedicated update chat (separate from cooking chat). Discuss tweaks freely — the draft only changes when you explicitly ask me to update it."
                  placeholder="Discuss changes, or ask AI to update the draft... (Enter to send)"
                  clearConfirmText="Clear this update chat session? Your recipe & cooking chat stays untouched."
                  contextStatusNote={hasUnsavedChanges ? 'Reads unsaved draft · Separate from cooking chat' : 'Separate from cooking chat'}
                  statusBanner={draftingAi ? (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-[#C8553D]/30 bg-[#FDF1EE] px-3 py-2 text-xs text-[#A9422D]">
                      <span className="inline-flex items-center gap-2 font-medium">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#C8553D]" />
                        Updating recipe draft &amp; checking diff...
                      </span>
                      <Button variant="danger" size="xs" onClick={() => { draftAbortRef.current?.abort(); clearPendingReplaceMessage(); setDraftingAi(false); }}>
                        Cancel
                      </Button>
                    </div>
                  ) : null}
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
                  onAddNote={async (payload) => { if (id) { await api.createNote(id, payload); await refreshNotesPreserveDraft(); } }}
                  onDeleteNote={async (noteId) => { if (id) { await api.deleteNote(noteId); await refreshNotesPreserveDraft(); } }}
                  onDraftFromNotes={() => void handleApplyAiUpdate({ source: 'notes' })}
                  drafting={draftingAi || savingVersion || chat.isStreaming}
                />
              </div>
            )}
          </Card>
        </aside>
      </div>
    </div>
  );
}
