import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Checkbox, Paper, Progress } from '@mantine/core';
import { ChefHat, Sparkles } from 'lucide-react';
import { api } from '../../api/client';
import { queryKeys } from '../../api/queryClient';
import { hasStepBowlRefs } from '../../utils/prepBowls';
import { useMiseEnPlacePreference } from '../../utils/prepModePreference';
import { buildPrepVersionPayload, buildSyncVersionPayload, errMsg, extractParityWarnings, isAbortError } from '../../utils/recipeHelpers';
import { MiseEnPlaceToggle } from '../ui';

interface BackfillProgress {
  running: boolean;
  total: number;
  processed: number;
  updated: number;
  skipped: number;
  currentTitle: string;
  warnings: string[];
  errors: string[];
  cancelled: boolean;
}

function resolveBackfillAction(
  baseData: Awaited<ReturnType<typeof api.getRecipe>>['active_version']['data'],
  includeUpdated: boolean
): 'skip' | 'sync_cookbook' | 'sync_mise' | 'generate' {
  const hasBowlsAndRefs =
    baseData.prep_tasks.some((t) => Boolean(t.bowl?.trim())) && (baseData.steps.length === 0 || hasStepBowlRefs(baseData.steps));
  const hasCookbook = Boolean(baseData.cookbook_steps?.length);
  if (!includeUpdated && hasBowlsAndRefs && hasCookbook && !baseData.mode_sync_stale) return 'skip';
  if (baseData.mode_sync_stale === 'mise_en_place' && hasCookbook) return 'sync_cookbook';
  if (baseData.mode_sync_stale === 'cookbook' && hasBowlsAndRefs) return 'sync_mise';
  return 'generate';
}

async function backfillSingleRecipe(
  recipeId: string,
  includeUpdated: boolean,
  signal: AbortSignal,
  isActive: () => boolean
): Promise<{ status: 'updated' | 'skipped' | 'aborted'; parityWarning?: string[] | null }> {
  const detail = await api.getRecipe(recipeId, undefined, signal);
  if (!isActive()) return { status: 'aborted' };
  const { id: baseVerId, data: baseData } = detail.active_version;
  const action = resolveBackfillAction(baseData, includeUpdated);
  if (action === 'skip') return { status: 'skipped' };

  if (action === 'sync_cookbook' || action === 'sync_mise') {
    const syncSource = action === 'sync_cookbook' ? 'cookbook' : 'mise_en_place';
    const synced = await api.syncModes({ data: baseData, source_mode: syncSource }, signal);
    if (!isActive()) return { status: 'aborted' };
    await api.createVersion(recipeId, buildSyncVersionPayload(baseVerId, syncSource, synced.data), signal);
    return { status: 'updated', parityWarning: extractParityWarnings(synced) };
  }

  const res = await api.generateMiseEnPlace(recipeId, baseVerId, signal);
  if (!isActive()) return { status: 'aborted' };
  if (res.prep_tasks.length === 0 && !res.cookbook_steps?.length) return { status: 'skipped' };
  await api.createVersion(recipeId, buildPrepVersionPayload(baseVerId, baseData, res), signal);
  return { status: 'updated', parityWarning: extractParityWarnings(res) };
}

async function processRecipeBatch(
  recipes: { id: string; title: string }[],
  includeUpdated: boolean,
  signal: AbortSignal,
  isActive: () => boolean,
  onProgress: (next: BackfillProgress) => void
): Promise<{ updated: number; skipped: number; warnings: string[]; errors: string[] }> {
  let updated = 0;
  let skipped = 0;
  const warnings: string[] = [];
  const errors: string[] = [];
  for (let idx = 0; idx < recipes.length; idx += 1) {
    if (!isActive()) break;
    const item = recipes[idx];
    onProgress({ running: true, total: recipes.length, processed: idx, updated, skipped, currentTitle: item.title, warnings: [...warnings], errors: [...errors], cancelled: false });
    try {
      const outcome = await backfillSingleRecipe(item.id, includeUpdated, signal, isActive);
      if (outcome.status === 'aborted') break;
      if (outcome.status === 'updated') {
        updated += 1;
        if (outcome.parityWarning?.length) {
          warnings.push(`${item.title}: saved with parity warning — ${outcome.parityWarning[0]}`);
        }
      } else {
        skipped += 1;
      }
    } catch (err) {
      if (signal.aborted || isAbortError(err)) break;
      errors.push(`${item.title}: ${errMsg(err, 'Failed to update recipe.')}`);
    }
  }
  return { updated, skipped, warnings, errors };
}

function formatDoneSummary(state: BackfillProgress): string {
  const parts = [`Updated ${state.updated} recipe${state.updated === 1 ? '' : 's'}`];
  if (state.skipped > 0) parts.push(`skipped ${state.skipped}`);
  if (state.warnings.length > 0) parts.push(`${state.warnings.length} with parity warning${state.warnings.length === 1 ? '' : 's'}`);
  if (state.errors.length > 0) parts.push(`${state.errors.length} failed`);
  return `${state.cancelled ? 'Cancelled — ' : 'Done — '}${parts.join(', ')}.`;
}

function BackfillStatusBox({ state }: { state: BackfillProgress }) {
  return (
    <div role="status" aria-live="polite" className="space-y-1.5 rounded-xl border border-border-warm bg-cream px-3.5 py-2.5 text-xs">
      {state.running ? (
        <>
          <div className="flex items-center justify-between gap-2 font-medium text-ink">
            <span className="truncate">
              {state.total > 0 ? `Processing ${Math.min(state.processed + 1, state.total)}/${state.total}: ${state.currentTitle}` : state.currentTitle}
            </span>
            <span className="shrink-0 font-mono text-2xs text-sage-dark">{state.updated} updated · {state.skipped} skipped</span>
          </div>
          {state.total > 0 && <Progress aria-label="Updating existing recipes" value={(state.processed / state.total) * 100} color="sage" size="sm" radius="xl" />}
        </>
      ) : (
        <div className="font-medium text-sage-dark">{formatDoneSummary(state)}</div>
      )}
      {state.warnings.length > 0 && (
        <ul className="space-y-0.5 text-2xs text-amber-800">
          {state.warnings.map((m, idx) => <li key={idx}>• {m}</li>)}
        </ul>
      )}
      {state.errors.length > 0 && (
        <ul className="space-y-0.5 text-2xs text-rose-800">
          {state.errors.map((m, idx) => <li key={idx}>• {m}</li>)}
        </ul>
      )}
    </div>
  );
}

export function RecipeBackfillSection() {
  const queryClient = useQueryClient();
  const [miseEnPlaceEnabled, setMiseEnPlaceEnabled] = useMiseEnPlacePreference();
  const [includeUpdated, setIncludeUpdated] = useState(false);
  const [state, setState] = useState<BackfillProgress | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => { abortRef.current?.abort(); }, []);

  const runBackfill = async () => {
    if (state?.running) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const isActive = () => !controller.signal.aborted && abortRef.current === controller;
    setState({ running: true, total: 0, processed: 0, updated: 0, skipped: 0, currentTitle: 'Loading recipes…', warnings: [], errors: [], cancelled: false });

    try {
      const recipes = await api.listRecipes('', '', controller.signal);
      if (abortRef.current !== controller) return;
      if (controller.signal.aborted) { setState((p) => (p ? { ...p, running: false, cancelled: true } : null)); return; }

      const { updated, skipped, warnings, errors } = await processRecipeBatch(recipes, includeUpdated, controller.signal, isActive, setState);

      if (updated > 0) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll });
        void queryClient.invalidateQueries({ queryKey: queryKeys.recipeRoot });
        void queryClient.invalidateQueries({ queryKey: queryKeys.chatRoot });
      }
      if (abortRef.current === controller) {
        setState({
          running: false, total: recipes.length,
          processed: controller.signal.aborted ? updated + skipped + errors.length : recipes.length,
          updated, skipped, currentTitle: '', warnings, errors, cancelled: controller.signal.aborted,
        });
      }
    } catch (err) {
      if (abortRef.current !== controller) return;
      if (controller.signal.aborted || isAbortError(err)) {
        setState((p) => (p ? { ...p, running: false, cancelled: true } : null));
        return;
      }
      setState({ running: false, total: 0, processed: 0, updated: 0, skipped: 0, currentTitle: '', warnings: [], errors: [errMsg(err, 'Failed to load recipes.')], cancelled: false });
    }
  };

  return (
    <Paper withBorder p="lg" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ChefHat className="h-5 w-5 text-sage" />
          <div>
            <h2 className="font-display text-lg font-semibold text-ink">Cooking Workflow</h2>
            <p className="text-xs text-ink-muted">
              Choose whether recipes open in Prepare First mode (lettered prep bowls) or Cookbook mode (flowing cookbook-style steps).
            </p>
          </div>
        </div>
        <MiseEnPlaceToggle enabled={miseEnPlaceEnabled} onChange={setMiseEnPlaceEnabled} />
      </div>

      <p className="text-xs text-ink-muted">
        {miseEnPlaceEnabled
          ? 'Prepare First is active: Cook Mode opens on your color-coded lettered prep bowls (Bowl A, Bowl B…) first, recipe steps highlight matching (Bowl A) tags, and Back from Cook returns to Prepare before returning to the recipe.'
          : 'Cookbook mode is active: recipes render as flowing numbered cookbook-style steps (hiding bowl letters and prep cards), with marinades and prep woven naturally in order.'}
      </p>

      <div className="space-y-2.5 border-t border-sand pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-ink">Update Existing Recipes with Prep Bowls &amp; Cookbook Prose</p>
            <p className="text-2xs text-ink-muted">
              Runs your active AI provider over saved recipes to organize 1-bowl-per-card prep, add inline <code className="font-mono">(Bowl A)</code> references, and generate parity-verified Cookbook prose steps.
            </p>
          </div>
          {state?.running ? (
            <Button variant="outline" color="red" size="xs" onClick={() => abortRef.current?.abort()}>Cancel</Button>
          ) : (
            <Button variant="light" color="sage" size="xs" onClick={() => void runBackfill()} leftSection={<Sparkles className="h-3.5 w-3.5" />}>
              Update Existing Recipes
            </Button>
          )}
        </div>

        <Checkbox
          size="sm"
          color="sage"
          checked={includeUpdated}
          disabled={Boolean(state?.running)}
          onChange={(e) => setIncludeUpdated(e.currentTarget.checked)}
          classNames={{ body: 'items-center min-h-6' }}
          label="Also re-generate recipes that already have Prep Bowls & Cookbook prose"
        />

        {state && <BackfillStatusBox state={state} />}
      </div>
    </Paper>
  );
}
