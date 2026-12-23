import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { queryKeys } from '../../api/queryClient';
import type { RecipeDetailOut, VersionDetailOut, VersionSummaryOut } from '../../types/recipe';
import { buildPrepAsYouGoPlanWithGroups, groupInlinePrepTasks, groupPrepTasksByBowl } from '../../utils/prepBowls';
import { computeNextVersionNumber, errMsg, getSafeExternalUrl, groupIngredients } from '../../utils/recipeHelpers';
import { scaleRecipeData } from '../../utils/recipeScaler';

export function readNavState(state: unknown) {
  const raw = state && typeof state === 'object' ? (state as Record<string, unknown>) : null;
  const parityRaw = Array.isArray(raw?.parityWarning) ? raw.parityWarning.filter((n): n is string => typeof n === 'string' && n.trim().length > 0) : [];
  return {
    versionId: typeof raw?.versionId === 'string' && raw.versionId ? raw.versionId : undefined,
    showDiff: raw?.showDiff === true,
    parityWarning: parityRaw.length > 0 ? parityRaw : null,
  };
}

function findLatestVersionCreatedAt(versions: VersionSummaryOut[] | undefined): string | null {
  if (!versions?.length) return null;
  let latest: string | null = null;
  let latestMs = -Infinity;
  for (const v of versions) {
    const ms = Date.parse(v.created_at);
    if (Number.isFinite(ms) && ms > latestMs) { latestMs = ms; latest = v.created_at; }
  }
  return latest;
}

export function orderComparePair(versions: VersionSummaryOut[], aId: string, bId: string): [string, string] {
  const verA = versions.find((v) => v.id === aId);
  const verB = versions.find((v) => v.id === bId);
  return verA && verB && verA.version_number > verB.version_number ? [bId, aId] : [aId, bId];
}

export function resolveRecipeError(
  actionError: string | null,
  recipeError: unknown,
  hasCompare: boolean,
  compareError: unknown
): string | null {
  if (actionError) return actionError;
  if (recipeError) return errMsg(recipeError, 'Failed to load recipe.');
  return hasCompare && compareError ? errMsg(compareError, 'Failed to compare versions.') : null;
}

export function useRecipeQueries(
  id: string | undefined,
  viewedVersionId: string | undefined,
  comparePair: { fromId: string; toId: string } | null
) {
  const recipeQuery = useQuery({
    queryKey: queryKeys.recipe(id ?? '', viewedVersionId),
    queryFn: ({ signal }) => api.getRecipe(id!, viewedVersionId, signal),
    enabled: Boolean(id),
    placeholderData: (prev) => (prev?.id === id ? prev : undefined),
  });
  const chatQuery = useQuery({
    queryKey: queryKeys.chat(id ?? '', viewedVersionId),
    queryFn: ({ signal }) => api.getChatHistory(id!, viewedVersionId, signal),
    enabled: Boolean(id),
  });
  const compareQuery = useQuery({
    queryKey: queryKeys.compare(id ?? '', comparePair?.fromId ?? '', comparePair?.toId ?? ''),
    queryFn: ({ signal }) => api.compareVersions(id!, comparePair!.fromId, comparePair!.toId, signal),
    enabled: Boolean(id && comparePair),
  });
  return { recipeQuery, chatQuery, compareQuery };
}

export function useRecipeDetailDerived(
  detail: RecipeDetailOut | null,
  activeVer: VersionDetailOut | undefined,
  scaleFactor: number
) {
  const nextVersionNumber = useMemo(() => computeNextVersionNumber(detail?.versions), [detail?.versions]);
  const latestVersionCreatedAt = useMemo(() => findLatestVersionCreatedAt(detail?.versions), [detail?.versions]);
  const parentVer = useMemo(
    () => (detail && activeVer?.parent_version_id ? detail.versions.find((v) => v.id === activeVer.parent_version_id) ?? null : null),
    [detail, activeVer]
  );
  const scaledData = useMemo(() => (activeVer ? scaleRecipeData(activeVer.data, scaleFactor) : null), [activeVer, scaleFactor]);
  const groupedIngredients = useMemo(() => (scaledData ? groupIngredients(scaledData.ingredients) : []), [scaledData]);
  const prepBowlData = useMemo(() => groupPrepTasksByBowl(scaledData?.prep_tasks ?? [], scaledData?.ingredients), [scaledData]);
  const prepAsYouGoPlan = useMemo(
    () => buildPrepAsYouGoPlanWithGroups(scaledData?.prep_tasks ?? [], scaledData?.steps ?? [], prepBowlData.hasBowls, prepBowlData.groups),
    [scaledData, prepBowlData.hasBowls, prepBowlData.groups]
  );
  const upfrontInlineGroups = useMemo(() => groupInlinePrepTasks(prepAsYouGoPlan.upfrontTasks, prepAsYouGoPlan.bowlBadgeByTaskId), [prepAsYouGoPlan]);
  const safeSourceUrl = useMemo(() => getSafeExternalUrl(detail?.source_url), [detail?.source_url]);
  const savedNoteContents = useMemo(
    () => new Set((detail?.notes ?? []).filter((n) => n.version_id === activeVer?.id).map((n) => n.content.trim())),
    [detail?.notes, activeVer?.id]
  );
  return {
    scaledData, groupedIngredients, prepBowlData, prepAsYouGoPlan, upfrontInlineGroups,
    nextVersionNumber, latestVersionCreatedAt, parentVer, safeSourceUrl, savedNoteContents,
  };
}
