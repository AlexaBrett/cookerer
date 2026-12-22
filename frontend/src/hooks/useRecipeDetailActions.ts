import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import type { PhotoAction } from '../components/RecipePhotoCard';
import type { useStreamingChat } from './useStreamingChat';
import type { ChatHistoryOut, CookModeContext, RecipeDetailOut, VersionSummaryOut } from '../types/recipe';
import {
  buildPrepVersionPayload,
  buildSyncVersionPayload,
  errMsg,
  isAbortError,
  type GeneratedPrepPayload,
} from '../utils/recipeHelpers';
import { isScaled } from '../utils/recipeScaler';
import { useLatestRef } from './useLatestRef';

interface UseRecipeDetailActionsArgs {
  id: string | undefined;
  detail: RecipeDetailOut | null;
  viewedVersionId: string | undefined;
  scaleFactor?: number;
  chat: ReturnType<typeof useStreamingChat>;
  setViewedVersionId: (versionId: string | undefined) => void;
  setActionError: (err: string | null) => void;
  setShowInlineDiff: (show: boolean) => void;
  setComparePair: Dispatch<SetStateAction<{ fromId: string; toId: string } | null>>;
  onResetScale: () => void;
  onDeletedRecipe: () => void;
}

export function useRecipeDetailActions({
  id, detail, viewedVersionId, scaleFactor = 1, chat,
  setViewedVersionId, setActionError, setShowInlineDiff, setComparePair, onResetScale, onDeletedRecipe,
}: UseRecipeDetailActionsArgs) {
  const queryClient = useQueryClient();
  const [generatingPrep, setGeneratingPrep] = useState(false);
  const [syncingModes, setSyncingModes] = useState(false);
  const [thumbAction, setThumbAction] = useState<PhotoAction>(null);

  const mountedRef = useRef(true);
  const prepAbortRef = useRef<AbortController | null>(null);
  const syncAbortRef = useRef<AbortController | null>(null);
  const thumbAbortRef = useRef<AbortController | null>(null);
  const rawViewedRef = useLatestRef(viewedVersionId);
  const activeVersionIdRef = useLatestRef(viewedVersionId ?? detail?.active_version.id);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      prepAbortRef.current?.abort();
      syncAbortRef.current?.abort();
      thumbAbortRef.current?.abort();
    };
  }, []);

  const abortPrep = useCallback(() => {
    prepAbortRef.current?.abort();
    setGeneratingPrep(false);
  }, []);

  const abortInFlightRecipeTasks = useCallback(() => {
    chat.abort();
    prepAbortRef.current?.abort();
    syncAbortRef.current?.abort();
    setGeneratingPrep(false);
    setSyncingModes(false);
  }, [chat.abort]);

  const abortThumbnail = useCallback(() => {
    thumbAbortRef.current?.abort();
    thumbAbortRef.current = null;
    setThumbAction(null);
  }, []);

  const invalidateRecipe = useCallback((targetId: string, alsoCookbook = false, refetchType: 'active' | 'none' = 'active') =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.recipeAll(targetId), refetchType }),
      queryClient.invalidateQueries({ queryKey: queryKeys.chatAll(targetId), refetchType }),
      ...(alsoCookbook ? [queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll })] : []),
    ]), [queryClient]);

  const activateVersionMutation = useMutation({
    mutationFn: ({ targetId, versionId }: { targetId: string; versionId: string }) => api.activateVersion(targetId, versionId),
    onSuccess: (_, { targetId, versionId }) => {
      const switchingKey = mountedRef.current && rawViewedRef.current !== versionId;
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
      const deletingViewed = mountedRef.current && activeVersionIdRef.current === ver.id;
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
    mutationFn: ({ targetId, payload }: { targetId: string; payload: GeneratedPrepPayload }) =>
      api.createVersion(targetId, buildPrepVersionPayload(detail!.active_version.id, detail!.active_version.data, payload)),
    onSuccess: (created, { targetId }) => {
      void invalidateRecipe(targetId, true, 'none');
      chat.abort();
      setViewedVersionId(created.id);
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
  });

  const runAiVersionUpdate = async (
    kind: 'prep' | 'sync',
    fn: (targetId: string, signal: AbortSignal) => Promise<string | null>,
    fallbackMsg: string
  ) => {
    if (!id || !detail) return;
    prepAbortRef.current?.abort();
    syncAbortRef.current?.abort();
    setGeneratingPrep(kind === 'prep');
    setSyncingModes(kind === 'sync');
    const controller = new AbortController();
    const ref = kind === 'prep' ? prepAbortRef : syncAbortRef;
    ref.current = controller;
    setActionError(null);
    try {
      const createdId = await fn(id, controller.signal);
      if (!createdId || controller.signal.aborted) return;
      void invalidateRecipe(id, true, 'none');
      chat.abort();
      setViewedVersionId(createdId);
    } catch (err) {
      if (!isAbortError(err) && !controller.signal.aborted) setActionError(errMsg(err, fallbackMsg));
    } finally {
      if (ref.current === controller) (kind === 'prep' ? setGeneratingPrep : setSyncingModes)(false);
    }
  };

  const handleGenerateMiseEnPlaceForCookMode = async (): Promise<GeneratedPrepPayload | null> => {
    if (!id || !detail) return null;
    prepAbortRef.current?.abort();
    const controller = new AbortController();
    prepAbortRef.current = controller;
    setGeneratingPrep(true);
    try {
      const res = await api.generateMiseEnPlace(id, detail.active_version.id, controller.signal);
      return controller.signal.aborted ? null : res;
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return null;
      throw err;
    } finally {
      if (prepAbortRef.current === controller) setGeneratingPrep(false);
    }
  };

  const handleSaveMiseEnPlaceTasks = async (payload: GeneratedPrepPayload) => {
    if (!id || !detail || (payload.prep_tasks.length === 0 && !payload.cookbook_steps?.length)) return;
    await savePrepMutation.mutateAsync({ targetId: id, payload });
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
        return (await api.createVersion(targetId, buildPrepVersionPayload(baseVerId, baseData, res), sig)).id;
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
        return (await api.createVersion(targetId, buildSyncVersionPayload(baseVerId, sourceMode, res.data), sig)).id;
      },
      'Failed to sync views with AI.'
    );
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
    setThumbAction(action);
    setActionError(null);
    try {
      const updated = await fn(controller.signal);
      if (controller.signal.aborted) return;
      queryClient.setQueriesData<RecipeDetailOut>(
        { queryKey: queryKeys.recipeAll(id) },
        (prev) => (prev ? { ...prev, image_url: updated.image_url, updated_at: updated.updated_at } : prev)
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll });
    } catch (err) {
      if (!isAbortError(err) && !controller.signal.aborted) setActionError(errMsg(err, fallbackMsg));
    } finally {
      if (thumbAbortRef.current === controller) {
        thumbAbortRef.current = null;
        setThumbAction(null);
      }
    }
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

  const handleClearChat = async () => {
    if (id) await clearChatMutation.mutateAsync(id).catch(() => {});
  };

  return {
    generatingPrep,
    syncingModes,
    thumbAction,
    abortPrep,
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
    runThumbAction,
    handleSendChat,
    handleClearChat,
  };
}
