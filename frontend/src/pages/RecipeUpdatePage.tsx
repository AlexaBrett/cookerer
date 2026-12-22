import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Paper } from '@mantine/core';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import { RecipeEditor } from '../components/RecipeEditor';
import { UpdateDiffPreviewCard, UpdatePageHeader, UpdateSidebar } from '../components/update/UpdatePageSections';
import { confirmAction } from '../components/ui';
import { useLatestRef } from '../hooks/useLatestRef';
import { useStreamingChat } from '../hooks/useStreamingChat';
import { useUpdateDraft, type DraftApplyOpts, type DraftSnapshot } from '../hooks/useUpdateDraft';
import type { ChatContextSummary, RecipeData, RecipeDiff } from '../types/recipe';
import { parseChatMessage } from '../utils/chatActions';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';
import { computeNextVersionNumber, errMsg, toChatTurns } from '../utils/recipeHelpers';

function parseInitialDraftSource(trigger: string | null): DraftApplyOpts['source'] | null {
  if (trigger === 'chat') return 'initial_chat';
  if (trigger === 'notes') return 'notes';
  if (trigger === 'scale') return 'scale';
  return null;
}

function extractIncomingInstruction(state: unknown): { instruction?: string; cleanedState: Record<string, unknown> | null } {
  const raw = state && typeof state === 'object' ? (state as Record<string, unknown>) : null;
  if (!raw) return { cleanedState: null };
  const instruction = typeof raw.draftInstruction === 'string' && raw.draftInstruction.trim() ? raw.draftInstruction.trim() : undefined;
  const { draftInstruction: _ignored, ...rest } = raw;
  return { instruction, cleanedState: Object.keys(rest).length > 0 ? rest : null };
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
    <Alert color="red" role="alert" p="lg">
      <p className="font-medium">{error || 'Recipe not found.'}</p>
      <div className="mt-3 flex items-center gap-4 text-sm">
        {id && <Link to={`/recipes/${encodeURIComponent(id)}`} className="underline">Back to Recipe</Link>}
        <Link to="/" className="underline">Back to Cookbook</Link>
      </div>
    </Alert>
  );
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
  onDraftChange: (snapshot: DraftSnapshot) => void;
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
      <Paper withBorder className="border-border-warm p-4 sm:p-6">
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
      </Paper>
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
  const [rightTab, setRightTab] = useState<'chat' | 'notes'>('chat');

  const mountedRef = useRef(true);
  const seededKeyRef = useRef<string | null>(null);
  const autoDraftFiredRef = useRef(false);
  const activeRecipeIdRef = useLatestRef(id);

  const recipeQuery = useQuery({
    queryKey: queryKeys.recipe(id ?? '', requestedBaseId),
    queryFn: ({ signal }) => api.getRecipe(id!, requestedBaseId, signal),
    enabled: Boolean(id),
  });

  const detail = recipeQuery.data ?? null;
  const activeVer = detail?.active_version;
  const nextVersionNumber = useMemo(() => computeNextVersionNumber(detail?.versions), [detail?.versions]);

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
  const draft = useUpdateDraft({
    id,
    routeKey,
    activeVer,
    nextVersionNumber,
    savingVersion,
    chat,
    setActionError,
    onFocusChatTab: () => setRightTab('chat'),
  });

  const abortAllInFlight = useCallback(() => {
    chat.abort();
    draft.abortDraftAndDiff();
  }, [chat.abort, draft.abortDraftAndDiff]);

  useEffect(() => {
    mountedRef.current = true;
    chat.reset();
    draft.clearForRouteChange();
    seededKeyRef.current = null;
    autoDraftFiredRef.current = false;
    setActionError(null);
    return () => { mountedRef.current = false; };
  }, [routeKey, chat.reset, draft.clearForRouteChange]);

  useEffect(() => {
    if (!detail || !activeVer || detail.id !== id || (requestedBaseId && activeVer.id !== requestedBaseId) || seededKeyRef.current === routeKey) return;
    seededKeyRef.current = routeKey;
    draft.resetDraftSeed(activeVer.data);
  }, [detail, activeVer, id, requestedBaseId, routeKey, draft.resetDraftSeed]);

  useEffect(() => {
    if (!draft.hasUnsavedChanges || savingVersion) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [draft.hasUnsavedChanges, savingVersion]);

  const applyAiUpdateRef = useLatestRef(draft.applyAiUpdate);

  useEffect(() => {
    const draftSource = parseInitialDraftSource(initialDraftTrigger);
    const ready = !recipeQuery.isPending && detail && activeVer && draft.draftSeedData && detail.id === id
      && (!requestedBaseId || activeVer.id === requestedBaseId) && !autoDraftFiredRef.current && draftSource !== null;
    if (!ready) return;
    autoDraftFiredRef.current = true;
    const { instruction, cleanedState } = extractIncomingInstruction(location.state);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('draft');
    const nextQs = nextParams.toString();
    navigate(`${location.pathname}${nextQs ? `?${nextQs}` : ''}${location.hash}`, { replace: true, state: cleanedState });
    if (draftSource === 'scale' && !instruction) return;
    void draft.applyAiUpdate({ source: draftSource, customInstruction: instruction });
  }, [recipeQuery.isPending, detail, activeVer, draft.draftSeedData, draft.applyAiUpdate, id, requestedBaseId, initialDraftTrigger, searchParams, location, navigate]);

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

  const handleBackToRecipe = async () => {
    const targetId = id;
    if (draft.hasUnsavedChanges && !savingVersion) {
      const ok = await confirmAction({
        title: 'Discard unsaved draft?',
        message: 'You have unsaved changes to this recipe update. Discard them and go back?',
        confirmLabel: 'Discard & go back',
        tone: 'danger',
      });
      if (!ok || !mountedRef.current || activeRecipeIdRef.current !== targetId) return;
    }
    navigate(targetId ? `/recipes/${encodeURIComponent(targetId)}` : '/');
  };

  const handleSendChat = async (message: string): Promise<boolean> => {
    if (!id || !activeVer || draft.draftingAi || savingVersion) return false;
    const historyForApi = toChatTurns(chat.messagesRef.current);
    return chat.sendTurn(
      id,
      activeVer.id,
      message,
      (handlers, sig) =>
        api.streamUpdateChat(
          id,
          { message, version_id: activeVer.id, draft_data: draft.liveDraftRef.current?.data ?? draft.draftSeedData ?? activeVer.data, history: historyForApi },
          handlers,
          sig
        ),
      (assistantMsg) => {
        const parsed = parseChatMessage(assistantMsg.content, false);
        if (parsed.applyDraftInstruction) {
          void applyAiUpdateRef.current({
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
  const isLoading = recipeQuery.isPending || Boolean(detail && !draft.draftSeedData);
  if (isLoading || !detail || !activeVer || !draft.draftSeedData) {
    return <UpdateLoadingFallback id={id} isLoading={isLoading} error={error} />;
  }

  const refreshNotesPreserveDraft = async () => {
    if (!id || activeRecipeIdRef.current !== id) return;
    await queryClient.invalidateQueries({ queryKey: queryKeys.recipeAll(id) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.chatAll(id), refetchType: 'none' });
    void queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll });
    if (mountedRef.current && activeRecipeIdRef.current === id) chat.setContextSummary(null);
  };

  const handleResetDraft = async () => {
    const targetId = id;
    const ok = await confirmAction({
      title: `Reset draft to v${activeVer.version_number}?`,
      message: `Reset your working draft back to v${activeVer.version_number}?`,
      confirmLabel: 'Reset draft',
      tone: 'danger',
    });
    if (!ok || !mountedRef.current || activeRecipeIdRef.current !== targetId) return;
    abortAllInFlight();
    draft.resetDraftSeed(activeVer.data);
  };

  const editorSubmitting = savingVersion || draft.draftingAi;

  return (
    <div className="space-y-6">
      <UpdatePageHeader
        title={detail.title}
        baseVersionNumber={activeVer.version_number}
        nextVersionNumber={nextVersionNumber}
        hasUnsavedChanges={draft.hasUnsavedChanges}
        diffOpen={draft.diffOpen}
        diffLoading={draft.diffLoading}
        busy={editorSubmitting || chat.isStreaming}
        onBack={() => void handleBackToRecipe()}
        onToggleDiff={() => (draft.diffOpen ? draft.setDiffOpen(false) : void draft.refreshDiff())}
        onReset={() => void handleResetDraft()}
      />

      {error && <Alert color="red" role="alert">{error}</Alert>}

      <div className="grid gap-6 lg:grid-cols-12">
        <UpdateEditorColumn
          baseVersionId={activeVer.id}
          baseVersionNumber={activeVer.version_number}
          nextVersionNumber={nextVersionNumber}
          editorSession={draft.editorSession}
          draftSeedData={draft.draftSeedData}
          draftSeedLabel={draft.draftSeedLabel}
          draftSeedSummary={draft.draftSeedSummary}
          miseEnPlaceEnabled={miseEnPlaceEnabled}
          submitting={editorSubmitting}
          diffOpen={draft.diffOpen}
          diffLoading={draft.diffLoading}
          previewDiff={draft.previewDiff}
          previewSummary={draft.previewSummary}
          onRefreshDiff={() => void draft.refreshDiff()}
          onCloseDiff={() => draft.setDiffOpen(false)}
          onSyncModes={async (draftData, sourceMode, signal) => {
            draft.cancelDraft();
            return (await api.syncModes({ data: draftData, source_mode: sourceMode }, signal)).data;
          }}
          onDraftChange={draft.handleDraftChange}
          onSubmit={async ({ data, label, changeSummary }) => {
            if (!id) return;
            abortAllInFlight();
            setActionError(null);
            await saveVersionMutation.mutateAsync({ targetId: id, parentId: activeVer.id, data, label, changeSummary });
          }}
          onCancel={() => void handleBackToRecipe()}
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
          hasUnsavedChanges={draft.hasUnsavedChanges}
          draftingAi={draft.draftingAi}
          savingVersion={savingVersion}
          onSendChat={handleSendChat}
          onStopChat={chat.abort}
          onClearChat={async () => {
            draft.clearDraftForChatReset();
            chat.reset();
          }}
          onApplySuggestion={(instruction) => void draft.applyAiUpdate({ source: 'suggestion', customInstruction: instruction })}
          onCancelDraft={draft.cancelDraft}
          onAddNote={async (payload) => { if (id) { await api.createNote(id, payload); await refreshNotesPreserveDraft(); } }}
          onDeleteNote={async (noteId) => { if (id) { await api.deleteNote(noteId); await refreshNotesPreserveDraft(); } }}
          onDraftFromNotes={() => void draft.applyAiUpdate({ source: 'notes' })}
        />
      </div>
    </div>
  );
}
