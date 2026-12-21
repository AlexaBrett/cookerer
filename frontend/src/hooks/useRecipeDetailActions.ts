import { useCallback, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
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

interface UseRecipeDetailActionsArgs {
  id: string | undefined;
  detail: RecipeDetailOut | null;
  viewedVersionId: string | undefined;
  scaleFactor?: number;
  chat: ReturnType<typeof useStreamingChat>;
  mountedRef: MutableRefObject<boolean>;
  activeRecipeIdRef: MutableRefObject<string | undefined>;
  viewedVersionIdRef: MutableRefObject<string | undefined>;
  rawViewedVersionIdRef: MutableRefObject<string | undefined>;
  setViewedVersionId: (versionId: string | undefined) => void;
  setActionError: (err: string | null) => void;
  setShowInlineDiff: (show: boolean) => void;
  setCompareState: Dispatch<SetStateAction<{ recipeId: string | undefined; fromId: string; toId: string } | null>>;
  onResetScale: () => void;
  onDeletedRecipe: () => void;
}

export function useRecipeDetailActions({
  id, detail, viewedVersionId, scaleFactor = 1, chat, mountedRef, activeRecipeIdRef, viewedVersionIdRef,
  rawViewedVersionIdRef, setViewedVersionId, setActionError, setShowInlineDiff, setCompareState, onResetScale, onDeletedRecipe,
}: UseRecipeDetailActionsArgs) {
  const queryClient = useQueryClient();
  const [generatingPrep, setGeneratingPrep] = useState(false);
  const [syncingModes, setSyncingModes] = useState(false);
  const [thumbAction, setThumbAction] = useState<PhotoAction>(null);

  const prepAbortRef = useRef<AbortController | null>(null);
  const syncAbortRef = useRef<AbortController | null>(null);
  const thumbAbortRef = useRef<AbortController | null>(null);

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
      const switchingKey = mountedRef.current && activeRecipeIdRef.current === targetId && rawViewedVersionIdRef.current !== versionId;
      void invalidateRecipe(targetId, true, switchingKey ? 'none' : 'active');
      if (mountedRef.current && activeRecipeIdRef.current === targetId) {
        if (switchingKey) onResetScale();
        setViewedVersionId(versionId);
      }
    },
    onError: (err, { targetId }) => {
      if (mountedRef.current && activeRecipeIdRef.current === targetId) setActionError(errMsg(err, 'Failed to set active version.'));
    },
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
      const isCurrentRecipe = mountedRef.current && activeRecipeIdRef.current === targetId;
      const deletingViewed = isCurrentRecipe && viewedVersionIdRef.current === ver.id;
      const nextViewedId = rawViewedVersionIdRef.current === undefined ? undefined : (res.current_version_id ?? undefined);
      const switchingKey = deletingViewed && nextViewedId !== rawViewedVersionIdRef.current;
      if (isCurrentRecipe) {
        setCompareState((prev) => (prev && (prev.fromId === ver.id || prev.toId === ver.id) ? null : prev));
        if (deletingViewed) {
          abortInFlightRecipeTasks();
          setShowInlineDiff(false);
          onResetScale();
          if (switchingKey) setViewedVersionId(nextViewedId);
        }
      }
      void invalidateRecipe(targetId, true, switchingKey ? 'none' : 'active');
    },
    onError: (err, { targetId }) => {
      if (mountedRef.current && activeRecipeIdRef.current === targetId) setActionError(errMsg(err, 'Failed to delete recipe version.'));
    },
  });

  const deleteRecipeMutation = useMutation({
    mutationFn: (targetId: string) => api.deleteRecipe(targetId),
    onSuccess: (_, targetId) => {
      queryClient.removeQueries({ queryKey: queryKeys.recipeAll(targetId) });
      queryClient.removeQueries({ queryKey: queryKeys.chatAll(targetId) });
      queryClient.removeQueries({ queryKey: queryKeys.compareAll(targetId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll });
      if (mountedRef.current && activeRecipeIdRef.current === targetId) onDeletedRecipe();
    },
    onError: (err, targetId) => {
      if (mountedRef.current && activeRecipeIdRef.current === targetId) setActionError(errMsg(err, 'Failed to delete recipe.'));
    },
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
    const targetId = id;
    setActionError(null);
    try {
      const createdId = await fn(targetId, controller.signal);
      if (!createdId || controller.signal.aborted) return;
      void invalidateRecipe(targetId, true, 'none');
      if (!mountedRef.current || activeRecipeIdRef.current !== targetId) return;
      chat.abort();
      setViewedVersionId(createdId);
    } catch (err) {
      if (!isAbortError(err) && !controller.signal.aborted && activeRecipeIdRef.current === targetId) {
        setActionError(errMsg(err, fallbackMsg));
      }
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
    const targetId = id;
    const created = await api.createVersion(targetId, buildPrepVersionPayload(detail.active_version.id, detail.active_version.data, payload));
    void invalidateRecipe(targetId, true, 'none');
    if (mountedRef.current && activeRecipeIdRef.current === targetId) {
      chat.abort();
      setViewedVersionId(created.id);
    }
  };

  const handleGenerateAndSaveMiseEnPlace = () => {
    if (!detail) return;
    const { id: baseVerId, data: baseData } = detail.active_version;
    return runAiVersionUpdate(
      'prep',
      async (targetId, sig) => {
        const res = await api.generateMiseEnPlace(targetId, baseVerId, sig);
        if (sig.aborted || activeRecipeIdRef.current !== targetId) return null;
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
        if (sig.aborted || activeRecipeIdRef.current !== targetId) return null;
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
    const targetId = id;
    setThumbAction(action);
    setActionError(null);
    try {
      const updated = await fn(controller.signal);
      if (controller.signal.aborted || activeRecipeIdRef.current !== targetId) return;
      queryClient.setQueriesData<RecipeDetailOut>(
        { queryKey: queryKeys.recipeAll(targetId) },
        (prev) => (prev ? { ...prev, image_url: updated.image_url, updated_at: updated.updated_at } : prev)
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll });
    } catch (err) {
      if (!isAbortError(err) && !controller.signal.aborted && activeRecipeIdRef.current === targetId) {
        setActionError(errMsg(err, fallbackMsg));
      }
    } finally {
      if (thumbAbortRef.current === controller) {
        thumbAbortRef.current = null;
        setThumbAction(null);
      }
    }
  };

  const handleSendChat = async (message: string, cookContext?: CookModeContext): Promise<boolean> => {
    if (!id || !detail) return false;
    const targetId = id;
    const completed = await chat.sendTurn(
      targetId,
      detail.active_version.id,
      message,
      (handlers, sig) =>
        api.streamChat(
          targetId,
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
        const currentKey = queryKeys.chat(targetId, viewedVersionId);
        queryClient.setQueriesData<ChatHistoryOut>({ queryKey: queryKeys.chatAll(targetId) }, (prev) => {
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
    void queryClient.invalidateQueries({ queryKey: queryKeys.chatAll(targetId), refetchType: 'none' });
    return completed;
  };

  const handleClearChat = async () => {
    if (!id) return;
    const targetId = id;
    chat.abort();
    chat.setError(null);
    try {
      await api.clearChatHistory(targetId);
      if (activeRecipeIdRef.current === targetId) chat.setMessages([]);
      queryClient.setQueriesData<ChatHistoryOut>(
        { queryKey: queryKeys.chatAll(targetId) },
        (prev) => (prev ? { ...prev, messages: [] } : prev)
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.chatAll(targetId), refetchType: 'none' });
    } catch (err) {
      if (activeRecipeIdRef.current === targetId) chat.setError(errMsg(err, 'Failed to clear chat history.'));
    }
  };

  return {
    generatingPrep,
    syncingModes,
    thumbAction,
    prepAbortRef,
    syncAbortRef,
    thumbAbortRef,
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
