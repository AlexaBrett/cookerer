import { Paper } from '@mantine/core';
import { api } from '../../api/client';
import type { useRecipeDetailActions } from '../../hooks/useRecipeDetailActions';
import type { RecipeData, RecipeDetailOut, VersionDetailOut, VersionSummaryOut } from '../../types/recipe';
import type { buildPrepAsYouGoPlan, groupInlinePrepTasks, groupPrepTasksByBowl } from '../../utils/prepBowls';
import type { groupIngredients } from '../../utils/recipeHelpers';
import { DiffViewer } from '../DiffViewer';
import { RecipePhotoCard } from '../RecipePhotoCard';
import { RecipeIngredientsCard, RecipeMetadataBar } from './RecipeIngredientsCard';
import { PrepareFirstCard, RecipeMethodCard } from './RecipeMethodCard';

export function RecipeDetailLeftColumn({
  detail, activeVer, parentVer, safeSourceUrl, derived, scale, view, actions,
}: {
  detail: RecipeDetailOut;
  activeVer: VersionDetailOut;
  parentVer: VersionSummaryOut | null;
  safeSourceUrl: string | null;
  derived: {
    scaledData: RecipeData;
    groupedIngredients: ReturnType<typeof groupIngredients>;
    prepBowlData: ReturnType<typeof groupPrepTasksByBowl>;
    prepAsYouGoPlan: ReturnType<typeof buildPrepAsYouGoPlan>;
    upfrontInlineGroups: ReturnType<typeof groupInlinePrepTasks>;
  };
  scale: { factor: number; onChange: (factor: number) => void; onDraft: (instruction: string) => void };
  view: { miseEnPlaceEnabled: boolean; useCookbookProse: boolean; showInlineDiff: boolean; showRawSource: boolean; onToggleRawSource: () => void };
  actions: {
    thumbAction: ReturnType<typeof useRecipeDetailActions>['thumbAction'];
    generatingPrep: boolean;
    syncingModes: boolean;
    onSetActionError: (msg: string | null) => void;
    onRunThumbAction: ReturnType<typeof useRecipeDetailActions>['runThumbAction'];
    onAbortThumbnail: () => void;
    onGeneratePrep: () => void;
    onSyncStaleMode: (source: 'cookbook' | 'mise_en_place') => void;
    onOpenCookMode: () => void;
  };
}) {
  const baseData = activeVer.data;
  const data = derived.scaledData;
  return (
    <div className="space-y-6 lg:col-span-7">
      <RecipePhotoCard
        imageUrl={detail.image_url ?? null}
        alt={data.title}
        resetKey={detail.id}
        busyAction={actions.thumbAction}
        canFetchFromSource={Boolean(safeSourceUrl)}
        onValidationError={(msg) => actions.onSetActionError(msg)}
        onUploadFile={(file) => void actions.onRunThumbAction('upload', (sig) => api.uploadRecipeThumbnail(detail.id, file, sig), 'Could not upload recipe photo.')}
        onFetchFromSource={() => void actions.onRunThumbAction('source', (sig) => api.fetchRecipeThumbnail(detail.id, {}, sig), 'Could not fetch recipe photo.')}
        onFetchFromUrl={(url) => void actions.onRunThumbAction('url', (sig) => api.fetchRecipeThumbnail(detail.id, { source_url: url }, sig), 'Could not fetch recipe photo.')}
        onCancelUrlFetch={actions.onAbortThumbnail}
        onRemove={() => void actions.onRunThumbAction('remove', (sig) => api.deleteRecipeThumbnail(detail.id, sig), 'Could not remove recipe photo.')}
      />

      <RecipeMetadataBar
        data={data}
        baseServingsText={baseData.servings}
        scaleFactor={scale.factor}
        onResetScale={() => scale.onChange(1)}
        safeSourceUrl={safeSourceUrl}
      />

      {view.showInlineDiff && activeVer.diff_from_parent && (
        <Paper withBorder p="md" className="border-terracotta/30">
          <DiffViewer
            diff={activeVer.diff_from_parent}
            fromLabel={parentVer ? `v${parentVer.version_number}` : 'Previous'}
            toLabel={`v${activeVer.version_number}`}
            changeSummary={activeVer.change_summary}
          />
        </Paper>
      )}

      <RecipeIngredientsCard
        baseServings={baseData.servings}
        scaleFactor={scale.factor}
        onScaleChange={scale.onChange}
        totalCount={data.ingredients.length}
        groupedIngredients={derived.groupedIngredients}
        ingredientBowls={derived.prepBowlData.ingredientBowls}
        miseEnPlaceEnabled={view.miseEnPlaceEnabled}
        onDraftScaled={scale.onDraft}
      />

      {view.miseEnPlaceEnabled && (
        <PrepareFirstCard
          data={data}
          groups={derived.prepBowlData.groups}
          hasBowls={derived.prepBowlData.hasBowls}
          scaleFactor={scale.factor}
          generatingPrep={actions.generatingPrep}
          syncingModes={actions.syncingModes}
          onGenerate={actions.onGeneratePrep}
          onSyncFromCookbook={() => actions.onSyncStaleMode('cookbook')}
          onOpenCookMode={actions.onOpenCookMode}
        />
      )}

      <RecipeMethodCard
        data={data}
        scaleFactor={scale.factor}
        miseEnPlaceEnabled={view.miseEnPlaceEnabled}
        useCookbookProse={view.useCookbookProse}
        bowlByLetter={derived.prepBowlData.bowlByLetter}
        prepAsYouGoPlan={derived.prepAsYouGoPlan}
        upfrontInlineGroups={derived.upfrontInlineGroups}
        generatingPrep={actions.generatingPrep}
        syncingModes={actions.syncingModes}
        onGenerate={actions.onGeneratePrep}
        onSyncFromPrep={() => actions.onSyncStaleMode('mise_en_place')}
      />

      {detail.source_raw && (
        <Paper withBorder className="bg-white/75 px-5 py-3">
          <button type="button" aria-expanded={view.showRawSource} onClick={view.onToggleRawSource} className="rounded-sm text-xs font-semibold text-ink-muted hover:text-ink focus-ring">
            {view.showRawSource ? 'Hide original pasted source' : 'View original pasted source'}
          </button>
          {view.showRawSource && (
            <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap rounded-xl bg-cream p-3 text-xs text-ink-muted">
              {detail.source_raw}
            </pre>
          )}
        </Paper>
      )}
    </div>
  );
}
