import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import { RecipeEditor } from '../components/RecipeEditor';
import { UpdateDiffPreviewCard, UpdatePageHeader, UpdateSidebar } from '../components/update/UpdatePageSections';
import { Alert, Card } from '../components/ui';
import { useStreamingChat } from '../hooks/useStreamingChat';
import type { ChatContextSummary, ChatMessageOut, ChatTurn, RecipeData, RecipeDiff } from '../types/recipe';
import { parseChatMessage } from '../utils/chatActions';
import { formatDraftUpdateMessage } from '../utils/formatDraftSummary';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';
import { errMsg, isAbortError, toChatTurns } from '../utils/recipeHelpers';

interface DraftApplyOpts {
  source: 'initial_chat' | 'notes' | 'scale' | 'update_chat' | 'suggestion';
  customInstruction?: string;
  replaceMessageId?: string;
  historyOverride?: ChatTurn[];
}

function parseInitialDraftSource(trigger: string | null): DraftApplyOpts['source'] | null {
  if (trigger === 'chat') return 'initial_chat';
  if (trigger === 'notes') return 'notes';
  if (trigger === 'scale') return 'scale';
  return null;
}

function resolveDraftInstruction(opts: DraftApplyOpts): string {
  const custom = opts.customInstruction?.trim();
  if (custom) return custom;
  if (opts.source === 'scale') {
    return 'Scale this recipe to the requested batch size while keeping method steps and prep tasks consistent.';
  }
  return opts.source === 'notes'
    ? 'Incorporate the cook notes into an improved next version of this recipe.'
    : 'Incorporate our recent chat discussion and cook notes into an improved next version of this recipe.';
}

function resolveNextDraftLabel(currentLabel: string, lastAutoLabel: string, suggestedLabel?: string): { nextLabel: string; newAutoLabel: string } {
  const trimmed = currentLabel.trim();
  const userCustomized = trimmed.length > 0 && trimmed !== lastAutoLabel;
  const nextLabel = userCustomized ? trimmed : (suggestedLabel ?? '').trim() || trimmed;
  return { nextLabel, newAutoLabel: userCustomized ? lastAutoLabel : nextLabel };
}

function extractIncomingInstruction(state: unknown): { instruction?: string; cleanedState: Record<string, unknown> | null } {
  const raw = state && typeof state === 'object' ? (state as Record<string, unknown>) : null;
  if (!raw) return { cleanedState: null };
  const instruction = typeof raw.draftInstruction === 'string' && raw.draftInstruction.trim() ? raw.draftInstruction.trim() : undefined;
  const { draftInstruction: _ignored, ...rest } = raw;
  return { instruction, cleanedState: Object.keys(rest).length > 0 ? rest : null };
}

function buildUpdateExplanationMessage(opts: {
  recipeId: string;
  versionId: string;
  changeSummary: string;
  diff: RecipeDiff;
  baseVersionNumber: number;
  nextVersionNumber: number;
  isInitialDraft: boolean;
}): ChatMessageOut {
  return {
    id: `update-summary-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    recipe_id: opts.recipeId,
    version_id: opts.versionId,
    role: 'assistant',
    content: formatDraftUpdateMessage({
      changeSummary: opts.changeSummary,
      diff: opts.diff,
      baseVersionNumber: opts.baseVersionNumber,
      nextVersionNumber: opts.nextVersionNumber,
      isInitialDraft: opts.isInitialDraft,
    }),
    model_used: '',
    created_at: new Date().toISOString(),
  };
}

function buildUpdateChatHistory(
  opts: DraftApplyOpts,
  messages: ChatMessageOut[]
): ChatTurn[] | null {
  if (opts.source !== 'update_chat' && opts.source !== 'suggestion') return null;
  const turns = opts.historyOverride ?? toChatTurns(messages.filter((m) => m.id !== opts.replaceMessageId));
  return turns.slice(-20);
}

function UpdateLoadingFallback({ id, isLoading, error }: { id?: string; isLoading: boolean; error: string | null }) {
  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="h-10 w-64 animate-pulse rounded-xl bg-border-warm/60" />
        <div className="h-96 animate-pulse rounded-2xl border border-border-warm bg-white" />
      </div>
    );
  }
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

function upsertExplanationMessage(prev: ChatMessageOut[], explanationMsg: ChatMessageOut, replaceId?: string): ChatMessageOut[] {
  if (replaceId && prev.some((m) => m.id === replaceId)) {
    return prev.map((m) => (m.id === replaceId ? explanationMsg : m));
  }
  return [...prev, explanationMsg];
}

function buildDraftRequest(
  baseVersionId: string,
  opts: DraftApplyOpts,
  workingData: RecipeData,
  draftHasChanges: boolean,
  messages: ChatMessageOut[]
) {
  return {
    base_version_id: baseVersionId,
    instruction: resolveDraftInstruction(opts),
    include_notes: opts.source !== 'scale',
    include_chat: opts.source === 'initial_chat',
    draft_data: draftHasChanges ? workingData : null,
    chat_history: buildUpdateChatHistory(opts, messages),
  };
}

function shouldReportDraftError(err: unknown, signal: AbortSignal, isCurrentRecipe: boolean): boolean {
  return !isAbortError(err) && !signal.aborted && isCurrentRecipe;
}

function buildWorkingDraftMeta(
  snapshot: { data: RecipeData; label: string; changeSummary: string; isDirty: boolean } | null,
  draftSeedData: RecipeData | null,
  activeVerData: RecipeData,
  aiDraftApplied: boolean
) {
  return {
    workingData: snapshot?.data ?? draftSeedData ?? activeVerData,
    draftHasChanges: aiDraftApplied || Boolean(snapshot?.isDirty),
  };
}

function getUpdateRouteState(id: string | undefined, searchParams: URLSearchParams) {
  const requestedBaseId = searchParams.get('base') || undefined;
  return {
    requestedBaseId,
    initialDraftTrigger: searchParams.get('draft'),
    routeKey: `${id ?? ''}:${requestedBaseId ?? 'current'}`,
  };
}

function resolveUpdateError(actionError: string | null, queryError: unknown): string | null {
  return actionError ?? (queryError ? errMsg(queryError, 'Failed to load recipe.') : null);
}

function UpdateEditorColumn({
  baseVersionId, baseVersionNumber, nextVersionNumber, editorSession, draftSeedData,
  draftSeedLabel, draftSeedSummary, miseEnPlaceEnabled, submitting,
  diffOpen, diffLoading, previewDiff, previewSummary,
  onRefreshDiff, onCloseDiff, onSyncModes, onDraftChange, onSubmit, onCancel,
}: {
  baseVersionId: string; baseVersionNumber: number; nextVersionNumber: number; editorSession: number;
  draftSeedData: RecipeData; draftSeedLabel: string; draftSeedSummary: string;
  miseEnPlaceEnabled: boolean; submitting: boolean;
  diffOpen: boolean; diffLoading: boolean; previewDiff: RecipeDiff | null; previewSummary: string;
  onRefreshDiff: () => void; onCloseDiff: () => void;
  onSyncModes: (data: RecipeData, sourceMode: 'cookbook' | 'mise_en_place', signal?: AbortSignal) => Promise<RecipeData>;
  onDraftChange: (snapshot: { data: RecipeData; label: string; changeSummary: string; isDirty: boolean }) => void;
  onSubmit: (payload: { data: RecipeData; label: string; changeSummary: string }) => Promise<void>;
  onCancel: () => void;
}) {
  return (
    <div className="min-w-0 space-y-5 lg:col-span-7">
      {diffOpen && (
        <UpdateDiffPreviewCard
          baseVersionNumber={baseVersionNumber}
          nextVersionNumber={nextVersionNumber}
          diffLoading={diffLoading}
          previewDiff={previewDiff}
          previewSummary={previewSummary}
          onRefresh={onRefreshDiff}
          onClose={onCloseDiff}
        />
      )}
      <Card padding="none" className="p-4 sm:p-6">
        <RecipeEditor
          key={`update-editor-${baseVersionId}-${editorSession}`}
          initialData={draftSeedData}
          submitLabel={`Save as v${nextVersionNumber}`}
          submitting={submitting}
          showVersionFields
          initialLabel={draftSeedLabel}
          initialChangeSummary={draftSeedSummary}
          defaultEditMode={miseEnPlaceEnabled ? 'mise_en_place' : 'cookbook'}
          onSyncModes={onSyncModes}
          onDraftChange={onDraftChange}
          onSubmit={onSubmit}
          onCancel={onCancel}
        />
      </Card>
    </div>
  );
}

export function RecipeUpdatePage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [miseEnPlaceEnabled] = useMiseEnPlacePreference();
  const chat = useStreamingChat();

  const { requestedBaseId, initialDraftTrigger, routeKey } = getUpdateRouteState(id, searchParams);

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
  const nextVersionNumber = useMemo(
    () => (detail?.versions.length ? Math.max(...detail.versions.map((v) => v.version_number), 0) + 1 : 2),
    [detail]
  );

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
    async (opts: DraftApplyOpts) => {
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
      const { workingData, draftHasChanges } = buildWorkingDraftMeta(
        liveDraftRef.current, draftSeedData, activeVer.data, aiDraftAppliedRef.current
      );

      setRightTab('chat');
      setDraftingAi(true);
      setActionError(null);
      chat.setError(null);
      try {
        const req = buildDraftRequest(activeVer.id, opts, workingData, draftHasChanges, chat.messagesRef.current);
        const draft = await api.draftNextVersion(targetId, req, controller.signal);
        if (controller.signal.aborted || activeRecipeIdRef.current !== targetId) return;

        const latest = liveDraftRef.current;
        const { nextLabel, newAutoLabel } = resolveNextDraftLabel(latest?.label ?? draftSeedLabel, lastAutoLabelRef.current, draft.suggested_label);
        lastAutoLabelRef.current = newAutoLabel;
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

        const explanationMsg = buildUpdateExplanationMessage({
          recipeId: targetId,
          versionId: activeVer.id,
          changeSummary: nextSummary,
          diff: draft.incremental_diff ?? draft.diff,
          baseVersionNumber: activeVer.version_number,
          nextVersionNumber,
          isInitialDraft: !draftHasChanges,
        });
        pendingReplaceMsgIdRef.current = null;
        chat.setMessages((prev) => upsertExplanationMessage(prev, explanationMsg, opts.replaceMessageId));
      } catch (err) {
        if (shouldReportDraftError(err, controller.signal, activeRecipeIdRef.current === targetId)) {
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

  // Auto-run AI draft once when arriving via ?draft=chat, ?draft=notes, or ?draft=scale
  useEffect(() => {
    const draftSource = parseInitialDraftSource(initialDraftTrigger);
    const ready = !recipeQuery.isPending && detail && activeVer && draftSeedData && detail.id === id
      && (!requestedBaseId || activeVer.id === requestedBaseId) && !autoDraftFiredRef.current && draftSource !== null;
    if (!ready) return;
    autoDraftFiredRef.current = true;
    const { instruction, cleanedState } = extractIncomingInstruction(location.state);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('draft');
    const nextQs = nextParams.toString();
    navigate(`${location.pathname}${nextQs ? `?${nextQs}` : ''}${location.hash}`, { replace: true, state: cleanedState });
    if (draftSource === 'scale' && !instruction) return;
    void handleApplyAiUpdate({ source: draftSource, customInstruction: instruction });
  }, [recipeQuery.isPending, detail, activeVer, draftSeedData, id, requestedBaseId, initialDraftTrigger, searchParams, location, navigate, handleApplyAiUpdate]);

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

  const error = resolveUpdateError(actionError, recipeQuery.error);
  const isLoading = recipeQuery.isPending || Boolean(detail && !draftSeedData);
  if (isLoading || !detail || !activeVer || !draftSeedData) {
    return <UpdateLoadingFallback id={id} isLoading={isLoading} error={error} />;
  }

  const refreshNotesPreserveDraft = async () => {
    if (!id || activeRecipeIdRef.current !== id) return;
    await queryClient.invalidateQueries({ queryKey: queryKeys.recipeAll(id) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.chatAll(id), refetchType: 'none' });
    void queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll });
    if (mountedRef.current && activeRecipeIdRef.current === id) chat.setContextSummary(null);
  };

  const editorSubmitting = savingVersion || draftingAi;

  return (
    <div className="space-y-6">
      <UpdatePageHeader
        title={detail.title}
        baseVersionNumber={activeVer.version_number}
        nextVersionNumber={nextVersionNumber}
        hasUnsavedChanges={hasUnsavedChanges}
        diffOpen={diffOpen}
        diffLoading={diffLoading}
        busy={editorSubmitting || chat.isStreaming}
        onBack={handleBackToRecipe}
        onToggleDiff={() => (diffOpen ? setDiffOpen(false) : void handleRefreshDiff())}
        onReset={() => {
          if (!window.confirm(`Reset your working draft back to v${activeVer.version_number}?`)) return;
          abortAllInFlight();
          resetDraftSeed(activeVer.data);
        }}
      />

      {error && <Alert tone="error">{error}</Alert>}

      <div className="grid gap-6 lg:grid-cols-12">
        <UpdateEditorColumn
          baseVersionId={activeVer.id}
          baseVersionNumber={activeVer.version_number}
          nextVersionNumber={nextVersionNumber}
          editorSession={editorSession}
          draftSeedData={draftSeedData}
          draftSeedLabel={draftSeedLabel}
          draftSeedSummary={draftSeedSummary}
          miseEnPlaceEnabled={miseEnPlaceEnabled}
          submitting={editorSubmitting}
          diffOpen={diffOpen}
          diffLoading={diffLoading}
          previewDiff={previewDiff}
          previewSummary={previewSummary}
          onRefreshDiff={() => void handleRefreshDiff()}
          onCloseDiff={() => setDiffOpen(false)}
          onSyncModes={async (draftData, sourceMode, signal) => {
            draftAbortRef.current?.abort();
            clearPendingReplaceMessage();
            setDraftingAi(false);
            return (await api.syncModes({ data: draftData, source_mode: sourceMode }, signal)).data;
          }}
          onDraftChange={(snapshot) => { liveDraftRef.current = snapshot; setEditorDirty(snapshot.isDirty); }}
          onSubmit={async ({ data, label, changeSummary }) => {
            if (!id) return;
            abortAllInFlight();
            setActionError(null);
            await saveVersionMutation.mutateAsync({ targetId: id, parentId: activeVer.id, data, label, changeSummary });
          }}
          onCancel={handleBackToRecipe}
        />

        <UpdateSidebar
          rightTab={rightTab}
          onTabChange={setRightTab}
          messages={chat.messages}
          contextSummary={contextSummary}
          streamingText={chat.streamingText}
          streamingStatus={chat.streamingStatus}
          isStreaming={chat.isStreaming}
          chatError={chat.error}
          notes={detail.notes}
          activeVersionId={activeVer.id}
          activeVersionNumber={activeVer.version_number}
          nextVersionNumber={nextVersionNumber}
          hasUnsavedChanges={hasUnsavedChanges}
          draftingAi={draftingAi}
          savingVersion={savingVersion}
          onSendChat={handleSendChat}
          onClearChat={async () => {
            draftAbortRef.current?.abort();
            pendingReplaceMsgIdRef.current = null;
            setDraftingAi(false);
            chat.reset();
          }}
          onApplySuggestion={(instruction) => void handleApplyAiUpdate({ source: 'suggestion', customInstruction: instruction })}
          onCancelDraft={() => { draftAbortRef.current?.abort(); clearPendingReplaceMessage(); setDraftingAi(false); }}
          onAddNote={async (payload) => { if (id) { await api.createNote(id, payload); await refreshNotesPreserveDraft(); } }}
          onDeleteNote={async (noteId) => { if (id) { await api.deleteNote(noteId); await refreshNotesPreserveDraft(); } }}
          onDraftFromNotes={() => void handleApplyAiUpdate({ source: 'notes' })}
        />
      </div>
    </div>
  );
}
