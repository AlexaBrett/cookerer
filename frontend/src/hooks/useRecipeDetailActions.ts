import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import type { PhotoAction } from '../components/RecipePhotoCard';
import type { useStreamingChat } from './useStreamingChat';
import type { ChatHistoryOut, CookModeContext, GeneratedPrepPayload, RecipeData, RecipeDetailOut, VersionSummaryOut } from '../types/recipe';
import {
  buildPrepVersionPayload,
  buildSyncVersionPayload,
  errMsg,
  extractParityWarnings,
} from '../utils/recipeHelpers';
import { isScaled } from '../utils/recipeScaler';
import { useAbortableTask, type TaskResult } from './useAbortableTask';
import { useLatestRef } from './useLatestRef';
import { useMountedRef } from './useMountedRef';

interface UseRecipeDetailActionsArgs {
  id: string | undefined;
  detail: RecipeDetailOut | null;
  viewedVersionId: string | undefined;
  scaleFactor?: number;
  chat: ReturnType<typeof useStreamingChat>;
  setViewedVersionId: (versionId: string | undefined) => void;
  setActionError: (err: string | null) => void;
  setParityWarning: (notes: string[] | null) => void;
  setShowInlineDiff: (show: boolean) => void;
  setComparePair: Dispatch<SetStateAction<{ fromId: string; toId: string } | null>>;
  onResetScale: () => void;
  onDeletedRecipe: () => void;
}

export function useRecipeDetailActions({
  id, detail, viewedVersionId, scaleFactor = 1, chat,
  setViewedVersionId, setActionError, setParityWarning, setShowInlineDiff, setComparePair, onResetScale, onDeletedRecipe,
}: UseRecipeDetailActionsArgs) {
  const queryClient = useQueryClient();
  const prepTask = useAbortableTask();
  const syncTask = useAbortableTask();
  const thumbTask = useAbortableTask();
  const [thumbAction, setThumbAction] = useState<PhotoAction>(null);
  const thumbActionRef = useRef<PhotoAction>(null);
  const clearingChatRef = useRef(false);

  const mountedRef = useMountedRef();
  const rawViewedRef = useLatestRef(viewedVersionId);
  const activeVersionIdRef = useLatestRef(viewedVersionId ?? detail?.active_version.id);

  const abortInFlightRecipeTasks = useCallback(() => {
    chat.abort();
    prepTask.abort();
    syncTask.abort();
  }, [chat.abort, prepTask.abort, syncTask.abort]);

  const abortThumbnail = useCallback(() => {
    thumbTask.abort();
    thumbActionRef.current = null;
    setThumbAction(null);
  }, [thumbTask.abort]);

  const invalidateRecipe = useCallback((targetId: string, alsoCookbook = false, refetchType: 'active' | 'none' = 'active') =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.recipeAll(targetId), refetchType }),
      queryClient.invalidateQueries({ queryKey: queryKeys.chatAll(targetId), refetchType }),
      ...(alsoCookbook ? [queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll })] : []),
    ]), [queryClient]);

  const activateVersionMutation = useMutation({
    mutationFn: ({ targetId, versionId }: { targetId: string; versionId: string }) => api.activateVersion(targetId, versionId),
    onSuccess: (_, { targetId, versionId }) => {
      if (!mountedRef.current) {
        void invalidateRecipe(targetId, true, 'none');
        return;
      }
      const switchingKey = rawViewedRef.current !== versionId;
      void invalidateRecipe(targetId, true, switchingKey ? 'none' : 'active');
      if (switchingKey) onResetScale();
      setViewedVersionId(versionId);
    },
    onError: (err) => setActionError(errMsg(err, 'Failed to set active version.')),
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
      if (!mountedRef.current) {
        void invalidateRecipe(targetId, true, 'none');
        return;
      }
      const deletingViewed = activeVersionIdRef.current === ver.id;
      const nextViewedId = rawViewedRef.current === undefined ? undefined : (res.current_version_id ?? undefined);
      const switchingKey = deletingViewed && nextViewedId !== rawViewedRef.current;
      setComparePair((prev) => (prev && (prev.fromId === ver.id || prev.toId === ver.id) ? null : prev));
      if (deletingViewed) {
        abortInFlightRecipeTasks();
        setShowInlineDiff(false);
        onResetScale();
        if (switchingKey) setViewedVersionId(nextViewedId);
      }
      void invalidateRecipe(targetId, true, switchingKey ? 'none' : 'active');
    },
    onError: (err) => setActionError(errMsg(err, 'Failed to delete recipe version.')),
  });

  const deleteRecipeMutation = useMutation({
    mutationFn: (targetId: string) => api.deleteRecipe(targetId),
    onSuccess: (_, targetId) => {
      queryClient.removeQueries({ queryKey: queryKeys.recipeAll(targetId) });
      queryClient.removeQueries({ queryKey: queryKeys.chatAll(targetId) });
      queryClient.removeQueries({ queryKey: queryKeys.compareAll(targetId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll });
      if (mountedRef.current) onDeletedRecipe();
    },
    onError: (err) => setActionError(errMsg(err, 'Failed to delete recipe.')),
  });

  const savePrepMutation = useMutation({
    mutationFn: ({ targetId, baseVersionId, baseData, payload }: {
      targetId: string;
      baseVersionId: string;
      baseData: RecipeData;
      payload: GeneratedPrepPayload;
    }) =>
      api.createVersion(targetId, buildPrepVersionPayload(baseVersionId, baseData, payload)),
    onSuccess: (created, { targetId }) => {
      void invalidateRecipe(targetId, true, 'none');
      if (mountedRef.current) {
        chat.abort();
        setViewedVersionId(created.id);
      }
    },
  });

  const clearChatMutation = useMutation({
    mutationFn: (targetId: string) => api.clearChatHistory(targetId),
    onMutate: () => {
      chat.abort();
      chat.setError(null);
    },
    onSuccess: (_, targetId) => {
      chat.setMessages([]);
      queryClient.setQueriesData<ChatHistoryOut>(
        { queryKey: queryKeys.chatAll(targetId) },
        (prev) => (prev ? { ...prev, messages: [] } : prev)
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.chatAll(targetId), refetchType: 'none' });
    },
    onError: (err) => chat.setError(errMsg(err, 'Failed to clear chat history.')),
    onSettled: () => {
      clearingChatRef.current = false;
    },
  });

  const runAiVersionUpdate = async (
    kind: 'prep' | 'sync',
    fn: (targetId: string, signal: AbortSignal) => Promise<string | null>,
    fallbackMsg: string
  ) => {
    if (!id || !detail) return;
    (kind === 'prep' ? syncTask : prepTask).abort();
    setActionError(null);
    setParityWarning(null);
    const res = await (kind === 'prep' ? prepTask : syncTask).run(
      (sig) => fn(id, sig),
      { onError: (err) => setActionError(errMsg(err, fallbackMsg)) }
    );
    if (!res.aborted && res.ok && res.value) {
      void invalidateRecipe(id, true, 'none');
      chat.abort();
      setViewedVersionId(res.value);
    }
  };

  const handleGenerateMiseEnPlaceForCookMode = async (): Promise<TaskResult<GeneratedPrepPayload>> => {
    if (!id || !detail) return { aborted: true };
    return prepTask.run((sig) => api.generateMiseEnPlace(id, detail.active_version.id, sig));
  };

  const handleSaveMiseEnPlaceTasks = async (payload: GeneratedPrepPayload) => {
    if (!id || !detail || (payload.prep_tasks.length === 0 && !payload.cookbook_steps?.length)) return;
    await savePrepMutation.mutateAsync({
      targetId: id,
      baseVersionId: detail.active_version.id,
      baseData: detail.active_version.data,
      payload,
    });
  };

  const handleGenerateAndSaveMiseEnPlace = () => {
    if (!detail) return;
    const { id: baseVerId, data: baseData } = detail.active_version;
    return runAiVersionUpdate(
      'prep',
      async (targetId, sig) => {
        const res = await api.generateMiseEnPlace(targetId, baseVerId, sig);
        if (sig.aborted) return null;
        if (res.prep_tasks.length === 0 && !res.cookbook_steps?.length) {
          setActionError('AI did not return any prep tasks for this recipe.');
          return null;
        }
        const created = await api.createVersion(targetId, buildPrepVersionPayload(baseVerId, baseData, res), sig);
        if (!sig.aborted) setParityWarning(extractParityWarnings(res));
        return created.id;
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
        if (sig.aborted) return null;
        const created = await api.createVersion(targetId, buildSyncVersionPayload(baseVerId, sourceMode, res.data), sig);
        if (!sig.aborted) setParityWarning(extractParityWarnings(res));
        return created.id;
      },
      'Failed to sync views with AI.'
    );
  };

  const runThumbAction = async (
    action: Exclude<PhotoAction, null>,
    fn: (signal: AbortSignal) => Promise<RecipeDetailOut>,
    fallbackMsg: string
  ) => {
    if (!id || !detail || thumbActionRef.current !== null) return;
    thumbActionRef.current = action;
    setThumbAction(action);
    setActionError(null);
    const res = await thumbTask.run(fn, {
      onError: (err) => setActionError(errMsg(err, fallbackMsg)),
      onFinally: () => {
        thumbActionRef.current = null;
        setThumbAction(null);
      },
    });
    if (!res.aborted && res.ok) {
      queryClient.setQueriesData<RecipeDetailOut>(
        { queryKey: queryKeys.recipeAll(id) },
        (prev) => (prev ? { ...prev, image_url: res.value.image_url, updated_at: res.value.updated_at } : prev)
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll });
    }
  };

  const uploadThumbnail = (file: File) =>
    id ? runThumbAction('upload', (sig) => api.uploadRecipeThumbnail(id, file, sig), 'Could not upload recipe photo.') : Promise.resolve();
  const fetchSourceThumbnail = () =>
    id ? runThumbAction('source', (sig) => api.fetchRecipeThumbnail(id, {}, sig), 'Could not fetch recipe photo.') : Promise.resolve();
  const fetchUrlThumbnail = (url: string) =>
    id ? runThumbAction('url', (sig) => api.fetchRecipeThumbnail(id, { source_url: url }, sig), 'Could not fetch recipe photo.') : Promise.resolve();
  const removeThumbnail = () =>
    id ? runThumbAction('remove', (sig) => api.deleteRecipeThumbnail(id, sig), 'Could not remove recipe photo.') : Promise.resolve();

  const addNote = useCallback(async (payload: { version_id: string; content: string; rating?: number | null; cooked_at?: string | null }) => {
    if (!id) return;
    await api.createNote(id, payload);
    await invalidateRecipe(id, true);
  }, [id, invalidateRecipe]);

  const deleteNote = async (noteId: string) => {
    if (!id) return;
    await api.deleteNote(noteId);
    await invalidateRecipe(id, true);
  };

  const handleSendChat = async (message: string, cookContext?: CookModeContext): Promise<boolean> => {
    if (!id || !detail) return false;
    const completed = await chat.sendTurn(
      id,
      detail.active_version.id,
      message,
      (handlers, sig) =>
        api.streamChat(
          id,
          {
            message,
            version_id: detail.active_version.id,
            ...(cookContext ? { cook_context: cookContext } : {}),
            ...(isScaled(scaleFactor) ? { scale_factor: scaleFactor } : {}),
          },
          handlers,
          sig
        ),
      (assistantMsg, userMsg, summary) => {
        const currentKey = queryKeys.chat(id, viewedVersionId);
        queryClient.setQueriesData<ChatHistoryOut>({ queryKey: queryKeys.chatAll(id) }, (prev) => {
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
    void queryClient.invalidateQueries({ queryKey: queryKeys.chatAll(id), refetchType: 'none' });
    return completed;
  };

  const handleClearChat = () => {
    if (!id || clearingChatRef.current || clearChatMutation.isPending) return;
    clearingChatRef.current = true;
    clearChatMutation.mutate(id);
  };

  return {
    generatingPrep: prepTask.running,
    syncingModes: syncTask.running,
    clearingChat: clearChatMutation.isPending,
    thumbAction,
    abortPrep: prepTask.abort,
    abortInFlightRecipeTasks,
    abortThumbnail,
    invalidateRecipe,
    activateVersionMutation,
    deleteVersionMutation,
    deleteRecipeMutation,
    handleGenerateMiseEnPlaceForCookMode,
    handleSaveMiseEnPlaceTasks,
    handleGenerateAndSaveMiseEnPlace,
    handleSyncStaleMode,
    uploadThumbnail,
    fetchSourceThumbnail,
    fetchUrlThumbnail,
    removeThumbnail,
    addNote,
    deleteNote,
    handleSendChat,
    handleClearChat,
  };
}
