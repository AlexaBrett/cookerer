import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Paper, Skeleton } from '@mantine/core';
import { Loader2 } from 'lucide-react';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import { RecipeEditor } from '../components/RecipeEditor';
import { UpdateDiffPreviewCard, UpdatePageHeader, UpdateSidebar } from '../components/update/UpdatePageSections';
import { confirmAction, ParityWarningBanner } from '../components/ui';
import { useMountedRef } from '../hooks/useMountedRef';
import { useStreamingChat } from '../hooks/useStreamingChat';
import { useUpdateDraft, type DraftApplyOpts } from '../hooks/useUpdateDraft';
import type { ChatContextSummary, RecipeData, RecipeDetailOut, VersionDetailOut } from '../types/recipe';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';
import { computeNextVersionNumber, errMsg, extractParityWarnings } from '../utils/recipeHelpers';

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

function useAutoInitialDraft(
  ready: boolean,
  applyAiUpdate: (opts: DraftApplyOpts) => Promise<void>
) {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const firedRef = useRef(false);
  const trigger = searchParams.get('draft');

  useEffect(() => {
    const draftSource = parseInitialDraftSource(trigger);
    if (!ready || firedRef.current || draftSource === null) return;
    const timer = window.setTimeout(() => {
      if (firedRef.current) return;
      firedRef.current = true;
      const { instruction, cleanedState } = extractIncomingInstruction(location.state);
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('draft');
      const nextQs = nextParams.toString();
      navigate(`${location.pathname}${nextQs ? `?${nextQs}` : ''}${location.hash}`, { replace: true, state: cleanedState });
      if (draftSource === 'scale' && !instruction) return;
      void applyAiUpdate({ source: draftSource, customInstruction: instruction });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [ready, trigger, applyAiUpdate, searchParams, location, navigate]);
}

function UpdateLoadingFallback({ id, isLoading, error }: { id?: string; isLoading: boolean; error: string | null }) {
  if (isLoading) {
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
      <div className="mt-3 flex items-center gap-4 text-sm">
        {id && <Link to={`/recipes/${encodeURIComponent(id)}`} className="underline">Back to Recipe</Link>}
        <Link to="/" className="underline">Back to Cookbook</Link>
      </div>
    </Alert>
  );
}

function useUnsavedBeforeUnload(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [active]);
}

function deriveUpdateContextSummary(
  chatSummary: ChatContextSummary | null,
  detail: RecipeDetailOut | null,
  activeVer: VersionDetailOut | undefined
): ChatContextSummary | null {
  if (chatSummary) return chatSummary;
  if (!detail || !activeVer) return null;
  return {
    active_version_number: activeVer.version_number,
    versions_count: detail.versions.length,
    diffs_count: detail.versions.filter((v) => v.parent_version_id !== null).length,
    notes_count: detail.notes.length,
  };
}

function resolveUpdateError(actionError: string | null, queryError: unknown): string | null {
  return actionError ?? (queryError ? errMsg(queryError, 'Failed to load recipe.') : null);
}

function resolveUpdateReadyState(
  isPending: boolean,
  detail: RecipeDetailOut | null,
  draftSeedData: RecipeData | null
) {
  const activeVer = detail?.active_version;
  const seedData = draftSeedData ?? activeVer?.data ?? null;
  return !isPending && detail && activeVer && seedData ? { detail, activeVer, seedData } : null;
}

function DraftingStatusBanner({ onCancel }: { onCancel: () => void }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-xl border border-terracotta/30 bg-terracotta-soft px-3 py-2 text-xs text-terracotta-dark">
      <span className="inline-flex items-center gap-2 font-medium">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-terracotta" />
        Updating recipe draft &amp; checking diff...
      </span>
      <Button variant="outline" color="red" size="compact-xs" onClick={onCancel}>Cancel</Button>
    </div>
  );
}

function RecipeUpdateContent({ id, requestedBaseId }: { id: string | undefined; requestedBaseId: string | undefined }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [miseEnPlaceEnabled] = useMiseEnPlacePreference();
  const chat = useStreamingChat();

  const [actionError, setActionError] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<'chat' | 'notes'>('chat');
  const [syncingModes, setSyncingModes] = useState(false);

  const mountedRef = useMountedRef();
  const pendingParityWarningRef = useRef<string[] | null>(null);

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
      if (mountedRef.current) {
        const parityWarning = pendingParityWarningRef.current;
        pendingParityWarningRef.current = null;
        navigate(`/recipes/${encodeURIComponent(targetId)}`, {
          replace: true,
          state: { versionId: created.id, showDiff: true, ...(parityWarning ? { parityWarning } : {}) },
        });
      }
    },
    onError: () => { pendingParityWarningRef.current = null; },
  });

  const savingVersion = saveVersionMutation.isPending;
  const saveOrSyncBusy = savingVersion || syncingModes;
  const draft = useUpdateDraft({
    id,
    activeVer,
    nextVersionNumber,
    savingVersion: saveOrSyncBusy,
    chat,
    setActionError,
    onFocusChatTab: () => setRightTab('chat'),
  });

  const abortAllInFlight = useCallback(() => {
    chat.abort();
    draft.abortDraftAndDiff();
  }, [chat.abort, draft.abortDraftAndDiff]);

  const readyState = resolveUpdateReadyState(recipeQuery.isPending, detail, draft.draftSeedData);
  const error = resolveUpdateError(actionError, recipeQuery.error);

  useUnsavedBeforeUnload(draft.hasUnsavedChanges && !savingVersion);
  useAutoInitialDraft(Boolean(readyState), draft.applyAiUpdate);

  const contextSummary = useMemo(
    () => deriveUpdateContextSummary(chat.contextSummary, detail, activeVer),
    [chat.contextSummary, detail, activeVer]
  );
  const handleDraftFromUpdateChat = useCallback(
    (instruction?: string) => { void draft.applyAiUpdate({ source: 'suggestion', customInstruction: instruction }); },
    [draft.applyAiUpdate]
  );

  const handleBackToRecipe = async () => {
    if (draft.hasUnsavedChanges && !savingVersion) {
      const ok = await confirmAction({
        title: 'Discard unsaved draft?',
        message: 'You have unsaved changes to this recipe update. Discard them and go back?',
        confirmLabel: 'Discard & go back',
        tone: 'danger',
      });
      if (!ok || !mountedRef.current) return;
    }
    navigate(id ? `/recipes/${encodeURIComponent(id)}` : '/');
  };

  if (!readyState) {
    return <UpdateLoadingFallback id={id} isLoading={recipeQuery.isPending} error={error} />;
  }
  const { detail: loadedDetail, activeVer: loadedVer, seedData: loadedSeedData } = readyState;

  const refreshNotesPreserveDraft = async () => {
    if (!id) return;
    await queryClient.invalidateQueries({ queryKey: queryKeys.recipeAll(id) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.chatAll(id), refetchType: 'none' });
    void queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll });
    chat.setContextSummary(null);
  };

  const handleResetDraft = async () => {
    const ok = await confirmAction({
      title: `Reset draft to v${loadedVer.version_number}?`,
      message: `Reset your working draft back to v${loadedVer.version_number}?`,
      confirmLabel: 'Reset draft',
      tone: 'danger',
    });
    if (!ok) return;
    abortAllInFlight();
    draft.resetDraftSeed(loadedVer.data);
  };

  const draftOrSaveBusy = draft.draftingAi || saveOrSyncBusy;

  return (
    <div className="space-y-6">
      <UpdatePageHeader
        title={loadedDetail.title}
        baseVersionNumber={loadedVer.version_number}
        nextVersionNumber={nextVersionNumber}
        hasUnsavedChanges={draft.hasUnsavedChanges}
        diffOpen={draft.diffOpen}
        diffLoading={draft.diffLoading}
        busy={draftOrSaveBusy || chat.isStreaming}
        onBack={() => void handleBackToRecipe()}
        onToggleDiff={() => (draft.diffOpen ? draft.setDiffOpen(false) : void draft.refreshDiff())}
        onReset={() => void handleResetDraft()}
      />

      {error && <Alert color="red" role="alert">{error}</Alert>}

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="min-w-0 space-y-5 lg:col-span-7">
          {draft.diffOpen && (
            <UpdateDiffPreviewCard
              baseVersionNumber={loadedVer.version_number}
              nextVersionNumber={nextVersionNumber}
              diffLoading={draft.diffLoading}
              previewDiff={draft.previewDiff}
              previewSummary={draft.previewSummary}
              onRefresh={() => void draft.refreshDiff()}
              onClose={() => draft.setDiffOpen(false)}
            />
          )}
          <ParityWarningBanner
            notes={draft.draftParityWarning}
            onDismiss={draft.dismissDraftParityWarning}
            heading="Drafted views with parity warnings — please double-check:"
          />
          <Paper withBorder className="p-4 sm:p-6">
            <RecipeEditor
              key={`update-editor-${loadedVer.id}-${draft.editorSession}`}
              initialData={loadedSeedData}
              submitLabel={`Save as v${nextVersionNumber}`}
              submitting={savingVersion}
              disabled={draft.draftingAi}
              showVersionFields
              initialLabel={draft.draftSeedLabel}
              initialChangeSummary={draft.draftSeedSummary}
              defaultEditMode={miseEnPlaceEnabled ? 'mise_en_place' : 'cookbook'}
              onSyncModes={async (draftData, sourceMode, signal) => {
                pendingParityWarningRef.current = null;
                abortAllInFlight();
                setSyncingModes(true);
                try {
                  const res = await api.syncModes({ data: draftData, source_mode: sourceMode }, signal);
                  if (!signal?.aborted) pendingParityWarningRef.current = extractParityWarnings(res);
                  return res.data;
                } finally {
                  setSyncingModes(false);
                }
              }}
              onDraftChange={draft.handleDraftChange}
              onSubmit={async ({ data, label, changeSummary }) => {
                if (!id) return;
                abortAllInFlight();
                setActionError(null);
                await saveVersionMutation.mutateAsync({ targetId: id, parentId: loadedVer.id, data, label, changeSummary });
              }}
              onCancel={() => void handleBackToRecipe()}
            />
          </Paper>
        </div>

        <UpdateSidebar
          rightTab={rightTab}
          onTabChange={setRightTab}
          chatProps={{
            messages: chat.messages,
            contextSummary,
            streamingText: chat.streamingText,
            streamingThought: chat.streamingThought,
            streamingStatus: chat.streamingStatus,
            thoughtsByMessageId: chat.thoughtsByMessageId,
            isStreaming: chat.isStreaming,
            error: chat.error,
            onSend: draft.sendUpdateChat,
            onStop: chat.abort,
            onClear: () => { draft.clearDraftForChatReset(); chat.reset(); },
            onDraftFromChat: handleDraftFromUpdateChat,
            drafting: draftOrSaveBusy,
            inputDisabled: draftOrSaveBusy,
            contextStatusNote: draft.hasUnsavedChanges ? 'Reads unsaved draft · Separate from cooking chat' : 'Separate from cooking chat',
            statusBanner: draft.draftingAi ? <DraftingStatusBanner onCancel={draft.cancelDraft} /> : null,
          }}
          notesProps={{
            notes: loadedDetail.notes,
            activeVersionId: loadedVer.id,
            activeVersionNumber: loadedVer.version_number,
            nextVersionNumber,
            onAddNote: async (payload) => { if (!id) return; await api.createNote(id, payload); await refreshNotesPreserveDraft(); },
            onDeleteNote: async (noteId) => { await api.deleteNote(noteId); await refreshNotesPreserveDraft(); },
            onDraftFromNotes: () => void draft.applyAiUpdate({ source: 'notes' }),
            drafting: draftOrSaveBusy || chat.isStreaming,
          }}
        />
      </div>
    </div>
  );
}

export function RecipeUpdatePage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const requestedBaseId = searchParams.get('base') || undefined;
  return <RecipeUpdateContent key={`${id ?? ''}:${requestedBaseId ?? 'current'}`} id={id} requestedBaseId={requestedBaseId} />;
}
