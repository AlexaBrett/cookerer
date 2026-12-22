import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { ChatMessageOut, ChatTurn, RecipeData, RecipeDiff, VersionDetailOut } from '../types/recipe';
import { parseChatMessage } from '../utils/chatActions';
import { formatDraftUpdateMessage } from '../utils/formatDraftSummary';
import { errMsg, isAbortError, toChatTurns } from '../utils/recipeHelpers';
import { useLatestRef } from './useLatestRef';
import type { useStreamingChat } from './useStreamingChat';

export interface DraftApplyOpts {
  source: 'initial_chat' | 'notes' | 'scale' | 'update_chat' | 'suggestion';
  customInstruction?: string;
  replaceMessageId?: string;
  historyOverride?: ChatTurn[];
}

export interface DraftSnapshot {
  data: RecipeData;
  label: string;
  changeSummary: string;
  isDirty: boolean;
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

function buildUpdateChatHistory(opts: DraftApplyOpts, messages: ChatMessageOut[]): ChatTurn[] | null {
  if (opts.source !== 'update_chat' && opts.source !== 'suggestion') return null;
  return (opts.historyOverride ?? toChatTurns(messages.filter((m) => m.id !== opts.replaceMessageId))).slice(-20);
}

function upsertExplanationMessage(prev: ChatMessageOut[], explanationMsg: ChatMessageOut, replaceId?: string): ChatMessageOut[] {
  return replaceId && prev.some((m) => m.id === replaceId)
    ? prev.map((m) => (m.id === replaceId ? explanationMsg : m))
    : [...prev, explanationMsg];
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
    content: formatDraftUpdateMessage(opts),
    model_used: '',
    created_at: new Date().toISOString(),
  };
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

function buildWorkingDraftMeta(
  snapshot: DraftSnapshot | null,
  draftSeedData: RecipeData | null,
  activeVerData: RecipeData,
  aiDraftApplied: boolean
) {
  return {
    workingData: snapshot?.data ?? draftSeedData ?? activeVerData,
    draftHasChanges: aiDraftApplied || Boolean(snapshot?.isDirty),
  };
}

interface UseUpdateDraftArgs {
  id: string | undefined;
  activeVer: VersionDetailOut | undefined;
  nextVersionNumber: number;
  savingVersion: boolean;
  chat: ReturnType<typeof useStreamingChat>;
  setActionError: (err: string | null) => void;
  onFocusChatTab: () => void;
}

export function useUpdateDraft({
  id, activeVer, nextVersionNumber, savingVersion, chat, setActionError, onFocusChatTab,
}: UseUpdateDraftArgs) {
  const [draftSeedData, setDraftSeedData] = useState<RecipeData | null>(null);
  const [draftSeedLabel, setDraftSeedLabel] = useState('');
  const [draftSeedSummary, setDraftSeedSummary] = useState('');
  const [editorSession, setEditorSession] = useState(0);
  const [editorDirty, setEditorDirty] = useState(false);
  const [aiDraftApplied, setAiDraftApplied] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [previewDiff, setPreviewDiff] = useState<RecipeDiff | null>(null);
  const [previewSummary, setPreviewSummary] = useState('');
  const [draftingAi, setDraftingAi] = useState(false);

  const aiDraftAppliedRef = useLatestRef(aiDraftApplied);
  const savingVersionRef = useLatestRef(savingVersion);
  const onFocusChatTabRef = useLatestRef(onFocusChatTab);

  const liveDraftRef = useRef<DraftSnapshot | null>(null);
  const diffSeqRef = useRef(0);
  const draftAbortRef = useRef<AbortController | null>(null);
  const diffAbortRef = useRef<AbortController | null>(null);
  const pendingReplaceMsgIdRef = useRef<string | null>(null);
  const lastAutoLabelRef = useRef('');

  const clearPendingReplaceMessage = useCallback(() => {
    const pendingId = pendingReplaceMsgIdRef.current;
    if (!pendingId) return;
    pendingReplaceMsgIdRef.current = null;
    chat.setMessages((prev) => prev.filter((m) => m.id !== pendingId));
  }, [chat.setMessages]);

  const resetDraftSeed = useCallback((baseData: RecipeData) => {
    lastAutoLabelRef.current = '';
    setDraftSeedData(baseData);
    setDraftSeedLabel('');
    setDraftSeedSummary('');
    setEditorSession((s) => s + 1);
    setEditorDirty(false);
    setAiDraftApplied(false);
    setPreviewDiff(null);
    setPreviewSummary('');
    setDiffOpen(false);
    liveDraftRef.current = { data: baseData, label: '', changeSummary: '', isDirty: false };
  }, []);

  const abortDraftAndDiff = useCallback(() => {
    draftAbortRef.current?.abort();
    diffAbortRef.current?.abort();
    diffSeqRef.current += 1;
    clearPendingReplaceMessage();
    setDraftingAi(false);
    setDiffLoading(false);
  }, [clearPendingReplaceMessage]);

  const cancelDraft = useCallback(() => {
    draftAbortRef.current?.abort();
    clearPendingReplaceMessage();
    setDraftingAi(false);
  }, [clearPendingReplaceMessage]);

  const clearDraftForChatReset = useCallback(() => {
    draftAbortRef.current?.abort();
    pendingReplaceMsgIdRef.current = null;
    setDraftingAi(false);
  }, []);

  useEffect(() => () => {
    draftAbortRef.current?.abort();
    diffAbortRef.current?.abort();
  }, []);

  const refreshDiff = useCallback(async () => {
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
  }, [id, activeVer, draftSeedData, draftSeedSummary, setActionError]);

  const applyAiUpdate = useCallback(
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

      const { workingData, draftHasChanges } = buildWorkingDraftMeta(
        liveDraftRef.current, draftSeedData, activeVer.data, aiDraftAppliedRef.current
      );

      onFocusChatTabRef.current();
      setDraftingAi(true);
      setActionError(null);
      chat.setError(null);
      try {
        const draft = await api.draftNextVersion(
          id,
          buildDraftRequest(activeVer.id, opts, workingData, draftHasChanges, chat.messagesRef.current),
          controller.signal
        );
        if (controller.signal.aborted) return;

        const latest = liveDraftRef.current;
        const { nextLabel, newAutoLabel } = resolveNextDraftLabel(latest?.label ?? draftSeedLabel, lastAutoLabelRef.current, draft.suggested_label);
        lastAutoLabelRef.current = newAutoLabel;
        const nextSummary = draft.change_summary || latest?.changeSummary || '';

        setDraftSeedData(draft.proposed_data);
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
          recipeId: id,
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
        if (!isAbortError(err) && !controller.signal.aborted) {
          clearPendingReplaceMessage();
          const msg = errMsg(err, 'Could not draft update with AI.');
          setActionError(msg);
          chat.setError(msg);
        }
      } finally {
        if (draftAbortRef.current === controller) setDraftingAi(false);
      }
    },
    [
      id, activeVer, draftSeedData, draftSeedLabel, nextVersionNumber,
      clearPendingReplaceMessage, chat.messagesRef, chat.setError, chat.setMessages,
      setActionError, aiDraftAppliedRef, savingVersionRef, onFocusChatTabRef,
    ]
  );

  const applyAiUpdateRef = useLatestRef(applyAiUpdate);

  const sendUpdateChat = useCallback(async (message: string): Promise<boolean> => {
    if (!id || !activeVer || draftingAi || savingVersionRef.current) return false;
    const historyForApi = toChatTurns(chat.messagesRef.current);
    return chat.sendTurn(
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
          void applyAiUpdateRef.current({
            source: 'update_chat',
            customInstruction: parsed.applyDraftInstruction,
            replaceMessageId: assistantMsg.id,
            historyOverride: [...historyForApi, { role: 'user' as const, content: message.trim().slice(0, 8000) }].slice(-20),
          });
        }
      }
    );
  }, [id, activeVer, draftingAi, draftSeedData, chat, savingVersionRef, applyAiUpdateRef]);

  const handleDraftChange = useCallback((snapshot: DraftSnapshot) => {
    liveDraftRef.current = snapshot;
    setEditorDirty(snapshot.isDirty);
  }, []);

  return {
    draftSeedData, draftSeedLabel, draftSeedSummary, editorSession,
    hasUnsavedChanges: editorDirty || aiDraftApplied,
    liveDraftRef, diffOpen, setDiffOpen, diffLoading, previewDiff, previewSummary, draftingAi,
    resetDraftSeed, abortDraftAndDiff, cancelDraft, clearDraftForChatReset, refreshDiff, applyAiUpdate, sendUpdateChat, handleDraftChange,
  };
}
