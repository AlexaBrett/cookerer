import type {
  ChatMessageOut, ChatTurn, GeneratedPrepPayload, IngredientItem, RecipeData, VersionSummaryOut,
} from '../types/recipe';

export type { GeneratedPrepPayload };

export function extractParityWarnings(res: { parity_verified?: boolean; parity_notes?: string[] }): string[] | null {
  if (res.parity_verified !== false) return null;
  const cleaned = (res.parity_notes ?? []).map((n) => n.trim()).filter(Boolean);
  return cleaned.length > 0
    ? cleaned
    : ['Automatic parity check could not verify all steps — please double-check both views.'];
}

export const isAbortError = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'name' in err && (err as { name?: unknown }).name === 'AbortError';

export const errMsg = (err: unknown, fallback: string): string => (err instanceof Error ? err.message : fallback);

export function parseUrl(raw: string | null | undefined): URL | null {
  const cleaned = raw?.trim();
  if (!cleaned) return null;
  try {
    return new URL(cleaned);
  } catch {
    return null;
  }
}

export function getSafeExternalUrl(raw: string | null | undefined): string | null {
  const parsed = parseUrl(raw);
  return parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:') ? parsed.toString() : null;
}

export function groupIngredients(ingredients: IngredientItem[]): [string, IngredientItem[]][] {
  const map = new Map<string, IngredientItem[]>();
  for (const ing of ingredients) {
    const grp = ing.group.trim() || 'Ingredients';
    map.set(grp, [...(map.get(grp) ?? []), ing]);
  }
  return Array.from(map.entries());
}

export function buildPrepVersionPayload(baseVersionId: string, baseData: RecipeData, res: GeneratedPrepPayload) {
  const hasSteps = Boolean(res.steps?.length);
  const hasCookbook = Boolean(res.cookbook_steps?.length);
  return {
    parent_version_id: baseVersionId,
    label: hasCookbook ? 'Prep Bowls & Cookbook' : 'Prep Bowls',
    change_summary: hasCookbook
      ? 'Updated lettered Prep Bowls, step references, and Cookbook prose method'
      : hasSteps
      ? 'Updated lettered Prep Bowls and step references'
      : 'Updated lettered Prep Bowls',
    data: {
      ...baseData,
      prep_tasks: res.prep_tasks.length > 0 ? res.prep_tasks : baseData.prep_tasks,
      ...(hasSteps ? { steps: res.steps! } : {}),
      ...(hasCookbook ? { cookbook_steps: res.cookbook_steps! } : {}),
      mode_sync_stale: '' as const,
    },
    set_as_current: true,
  };
}

export function buildSyncVersionPayload(
  baseVersionId: string,
  sourceMode: 'cookbook' | 'mise_en_place',
  data: RecipeData
) {
  return {
    parent_version_id: baseVersionId,
    label: sourceMode === 'cookbook' ? 'Synced Prep Bowls' : 'Synced Cookbook',
    change_summary:
      sourceMode === 'cookbook'
        ? 'Synced Prep Bowls & steps to match Cookbook prose'
        : 'Synced Cookbook prose to match Prep Bowls & steps',
    data,
    set_as_current: true,
  };
}

export const toChatTurns = (messages: ChatMessageOut[]): ChatTurn[] =>
  messages
    .slice(-20)
    .map((m) => ({ role: m.role, content: m.content.trim().slice(0, 8000) }))
    .filter((t) => t.content.length > 0);

export function computeNextVersionNumber(versions: VersionSummaryOut[] | undefined): number {
  return versions?.length ? Math.max(...versions.map((v) => v.version_number), 0) + 1 : 2;
}

export function fmtIngredient(ing: IngredientItem): string {
  const qty = [ing.amount, ing.unit].filter(Boolean).join(' ').trim();
  const base = qty ? `${qty} ${ing.item}` : ing.item;
  return ing.notes ? `${base} (${ing.notes})` : base;
}

export function sumDiffStats(stats: Record<string, number>, prefixes: string[]): number {
  return prefixes.reduce(
    (acc, p) =>
      acc +
      (stats[`${p}_added`] ?? 0) +
      (stats[`${p}_removed`] ?? 0) +
      (stats[`${p}_modified`] ?? 0) +
      (stats[`${p}_reordered`] ?? 0),
    0
  );
}
