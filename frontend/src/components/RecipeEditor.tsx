import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm, type UseFormGetValues, type UseFormWatch } from 'react-hook-form';
import { Alert, Button, Checkbox, SegmentedControl, Textarea, TextInput } from '@mantine/core';
import { BookOpen, ListChecks, Loader2, Sparkles } from 'lucide-react';
import { useAbortableTask } from '../hooks/useAbortableTask';
import { useLatestRef } from '../hooks/useLatestRef';
import type { DraftSnapshot } from '../hooks/useUpdateDraft';
import type { RecipeData, RecipeEditMode } from '../types/recipe';
import { stripStepBowlRefs } from '../utils/prepBowls';
import { errMsg } from '../utils/recipeHelpers';
import { IngredientsEditorSection } from './editor/IngredientsEditorSection';
import { PrepTasksEditorSection } from './editor/PrepTasksEditorSection';
import {
  buildCleanedParts,
  createInitialSnaps,
  resolveAuthoritativeMode,
  resolveModeSyncPlan,
  toDefaultFormValues,
  type EditorInitialSnaps,
  type RecipeEditorFormValues,
} from './editor/recipeEditorHelpers';
import { StepListEditor } from './editor/StepListEditor';

interface RecipeEditorProps {
  initialData: RecipeData;
  submitLabel: string;
  submitting?: boolean;
  disabled?: boolean;
  showVersionFields?: boolean;
  initialLabel?: string;
  initialChangeSummary?: string;
  defaultEditMode?: RecipeEditMode;
  defaultSyncOtherMode?: boolean;
  onSyncModes?: (data: RecipeData, sourceMode: RecipeEditMode, signal?: AbortSignal) => Promise<RecipeData>;
  onDraftChange?: (snapshot: DraftSnapshot) => void;
  onSubmit: (payload: { data: RecipeData; label: string; changeSummary: string }) => Promise<void> | void;
  onCancel?: () => void;
}

const MODE_TABS = [
  { value: 'cookbook', label: <span className="inline-flex items-center gap-1.5"><BookOpen className="h-3.5 w-3.5" aria-hidden="true" />Cookbook Prose</span> },
  { value: 'mise_en_place', label: <span className="inline-flex items-center gap-1.5"><ListChecks className="h-3.5 w-3.5" aria-hidden="true" />Prepare &amp; Bowls</span> },
];

function EditorSyncFooter({
  hasSync, editedBothModes, syncOtherMode, onToggleSync, authoritativeMode, busy, syncingModes, submitting, submitLabel, onCancel,
}: {
  hasSync: boolean; editedBothModes: boolean; syncOtherMode: boolean; onToggleSync: (v: boolean) => void;
  authoritativeMode: RecipeEditMode; busy: boolean; syncingModes: boolean; submitting: boolean; submitLabel: string; onCancel?: () => void;
}) {
  const buttonText = syncingModes ? 'Syncing & verifying...' : submitting ? 'Saving...' : submitLabel;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-warm pt-4">
      <div className="min-w-0 flex-1">
        {hasSync && (editedBothModes ? (
          <p className="text-xs text-ink-muted">Both views edited manually — saving both as written.</p>
        ) : (
          <Checkbox
            size="sm"
            color="sage"
            checked={syncOtherMode}
            onChange={(e) => onToggleSync(e.currentTarget.checked)}
            disabled={busy}
            classNames={{ body: 'items-center min-h-6' }}
            label={
              <span className="inline-flex items-center gap-1 text-xs font-medium text-ink">
                <Sparkles className="h-3.5 w-3.5 text-sage" />
                Keep <strong>{authoritativeMode === 'cookbook' ? 'Prepare & Bowls' : 'Cookbook Prose'}</strong> in sync with AI on save
              </span>
            }
          />
        ))}
      </div>
      <div className="flex items-center gap-3">
        {onCancel && <Button variant="default" onClick={onCancel} disabled={busy}>Cancel</Button>}
        <Button
          type="submit"
          size="md"
          disabled={busy}
          aria-busy={(syncingModes || submitting) || undefined}
          leftSection={syncingModes || submitting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : undefined}
        >
          {buttonText}
        </Button>
      </div>
    </div>
  );
}

function EditorModePanel({
  editMode, onChangeEditMode, showMissingCookbookNotice, disabled, control, register, getValues, setValue,
}: {
  editMode: RecipeEditMode;
  onChangeEditMode: (m: RecipeEditMode) => void;
  showMissingCookbookNotice: boolean;
  disabled: boolean;
  control: ReturnType<typeof useForm<RecipeEditorFormValues>>['control'];
  register: ReturnType<typeof useForm<RecipeEditorFormValues>>['register'];
  getValues: ReturnType<typeof useForm<RecipeEditorFormValues>>['getValues'];
  setValue: ReturnType<typeof useForm<RecipeEditorFormValues>>['setValue'];
}) {
  return (
    <div className="space-y-4 rounded-2xl border border-border-warm bg-cream/70 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          size="xs"
          color={editMode === 'cookbook' ? 'terracotta' : 'sage'}
          value={editMode}
          onChange={(v) => onChangeEditMode(v as RecipeEditMode)}
          disabled={disabled}
          aria-label="Recipe editor view mode"
          data={MODE_TABS}
          classNames={{ root: 'bg-white' }}
        />
        <p className="text-xs text-ink-muted">
          {editMode === 'cookbook' ? 'Edit flowing cookbook steps — no bowl tags needed.' : 'Edit prep bowls and bowl-annotated cooking steps.'}
        </p>
      </div>

      {editMode === 'cookbook' ? (
        <div key="cookbook" className="space-y-2.5">
          {showMissingCookbookNotice && (
            <Alert color="sage" role="note" p="sm" className="text-xs">
              No Cookbook Prose steps saved yet. Leave this blank and save with AI sync enabled to generate them from your existing Prepare &amp; Bowls steps, or write your own below.
            </Alert>
          )}
          <StepListEditor
            key="cookbookSteps" heading="Cookbook Method" itemLabelPrefix="Cookbook step" name="cookbookSteps" control={control} register={register}
            placeholder="Write this step in natural cookbook prose (including marinating, chopping, or prep done while simmering)..."
          />
        </div>
      ) : (
        <div key="mise" className="space-y-5">
          <PrepTasksEditorSection control={control} register={register} getValues={getValues} setValue={setValue} />
          <StepListEditor
            key="steps" heading="Method Steps" itemLabelPrefix="Step" name="steps" control={control} register={register}
            placeholder="Describe this cooking step (e.g. Add the whole spices (Bowl B) and sizzle 30 seconds)..."
          />
        </div>
      )}
    </div>
  );
}

function useEditorDraftSync(
  watch: UseFormWatch<RecipeEditorFormValues>,
  getValues: UseFormGetValues<RecipeEditorFormValues>,
  initialData: RecipeData,
  hadInitialCookbookSteps: boolean,
  initialSnaps: EditorInitialSnaps,
  onDraftChange?: (snapshot: DraftSnapshot) => void
): { cookbookChanged: boolean; miseChanged: boolean } {
  const onDraftChangeRef = useLatestRef(onDraftChange);
  const [modeFlags, setModeFlags] = useState({ cookbookChanged: false, miseChanged: false });

  useEffect(() => {
    const syncNow = () => {
      const cleaned = buildCleanedParts(getValues(), initialData, hadInitialCookbookSteps, initialSnaps);
      setModeFlags((prev) =>
        prev.cookbookChanged === cleaned.cookbookChanged && prev.miseChanged === cleaned.miseChanged
          ? prev
          : { cookbookChanged: cleaned.cookbookChanged, miseChanged: cleaned.miseChanged }
      );
      onDraftChangeRef.current?.(cleaned.snapshot);
    };
    syncNow();
    const subscription = watch((_, info) => {
      const name = info.name;
      const touchesModes = !name || name.startsWith('cookbookSteps') || name.startsWith('steps') || name.startsWith('prepTasks');
      if (touchesModes || onDraftChangeRef.current) syncNow();
    });
    return () => subscription.unsubscribe();
  }, [watch, getValues, initialData, hadInitialCookbookSteps, initialSnaps, onDraftChangeRef]);

  return modeFlags;
}

export function RecipeEditor({
  initialData, submitLabel, submitting = false, disabled = false, showVersionFields = false,
  initialLabel = '', initialChangeSummary = '', defaultEditMode = 'mise_en_place',
  defaultSyncOtherMode, onSyncModes, onDraftChange, onSubmit, onCancel,
}: RecipeEditorProps) {
  const syncTask = useAbortableTask();

  const hadInitialCookbookSteps = Boolean(initialData.cookbook_steps?.some((s) => stripStepBowlRefs(s.text).trim()));
  const hadInitialMiseSteps = initialData.steps.some((s) => s.text.trim());
  const [editMode, setEditMode] = useState<RecipeEditMode>(!hadInitialCookbookSteps && hadInitialMiseSteps ? 'mise_en_place' : defaultEditMode);
  const [syncOtherMode, setSyncOtherMode] = useState(Boolean(onSyncModes) && (defaultSyncOtherMode ?? true));
  const [error, setError] = useState<string | null>(null);

  const defaultValues = useMemo(
    () => toDefaultFormValues(initialData, initialLabel, initialChangeSummary),
    [initialData, initialLabel, initialChangeSummary]
  );
  const initialSnaps = useMemo(() => createInitialSnaps(initialData), [initialData]);

  const { control, register, handleSubmit, getValues, setValue, watch } = useForm<RecipeEditorFormValues>({ defaultValues });
  const { cookbookChanged, miseChanged } = useEditorDraftSync(
    watch, getValues, initialData, hadInitialCookbookSteps, initialSnaps, onDraftChange
  );

  const editedBothModes = cookbookChanged && miseChanged;
  const authoritativeMode = resolveAuthoritativeMode(
    cookbookChanged, miseChanged, hadInitialCookbookSteps, hadInitialMiseSteps, editMode
  );

  const runModeSync = async (draft: RecipeData, sourceMode: RecipeEditMode): Promise<RecipeData | null> => {
    if (!onSyncModes) return draft;
    const res = await syncTask.run(
      (sig) => onSyncModes(draft, sourceMode, sig),
      { onError: (err) => setError(`${errMsg(err, 'Failed to sync other mode with AI.')} Uncheck AI sync below to save your edits without syncing.`) }
    );
    return !res.aborted && res.ok ? res.value : null;
  };

  const submitInFlightRef = useRef(false);

  const onValidSubmit = handleSubmit(async (formValues) => {
    if (submitInFlightRef.current || submitting || disabled || syncTask.running) return;
    setError(null);
    if (!formValues.title.trim()) { setError('Recipe title is required.'); return; }

    submitInFlightRef.current = true;
    try {
      const submitted = buildCleanedParts(formValues, initialData, hadInitialCookbookSteps, initialSnaps);
      const plan = resolveModeSyncPlan({
        cleaned: submitted,
        initialStale: initialData.mode_sync_stale ?? '',
        hadInitialCookbookSteps,
        hadInitialMiseSteps,
        editMode,
        hasSyncHandler: Boolean(onSyncModes),
        syncOtherMode,
      });

      let finalData: RecipeData = { ...submitted.snapshot.data, title: formValues.title.trim(), mode_sync_stale: plan.modeSyncStale };
      if (plan.shouldAutoSync) {
        const synced = await runModeSync(finalData, plan.authoritativeMode);
        if (!synced) return;
        finalData = synced;
      }

      await onSubmit({ data: finalData, label: submitted.snapshot.label, changeSummary: submitted.snapshot.changeSummary });
    } catch (err) {
      setError(errMsg(err, 'Failed to save recipe.'));
    } finally {
      submitInFlightRef.current = false;
    }
  });

  const busy = submitting || disabled || syncTask.running;

  return (
    <form onSubmit={onValidSubmit} className="space-y-6">
      {error && <Alert color="red" role="alert">{error}</Alert>}

      <fieldset disabled={busy} className="min-w-0 space-y-6 disabled:opacity-75">
        {showVersionFields && (
          <div className="grid gap-4 rounded-2xl border border-terracotta/25 bg-terracotta-soft/60 p-4 sm:grid-cols-2">
            <TextInput id="editor-version-label" label="Version Label (optional)" placeholder="e.g. More garlic & chili oil" {...register('label')} />
            <TextInput id="editor-change-summary" label="What changed & why?" placeholder="e.g. Doubled garlic based on v1 note, simmered 10m longer" {...register('changeSummary')} />
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput id="editor-title" label="Title" size="md" placeholder="Spicy Chili Garlic Noodles" required className="sm:col-span-2" classNames={{ input: 'font-medium' }} {...register('title')} />
          <Textarea id="editor-description" label="Short Description" rows={2} placeholder="Quick weeknight noodles with aromatic chili oil..." className="sm:col-span-2" {...register('description')} />
          <div className="grid grid-cols-3 gap-3 sm:col-span-2">
            <TextInput id="editor-servings" label="Servings" placeholder="2-4" {...register('servings')} />
            <TextInput id="editor-prep-time" label="Prep (min)" type="number" min={0} step="any" placeholder="15" {...register('prepTime')} />
            <TextInput id="editor-cook-time" label="Cook (min)" type="number" min={0} step="any" placeholder="20" {...register('cookTime')} />
          </div>
          <TextInput id="editor-tags" label="Tags (comma separated)" placeholder="noodles, spicy, weeknight" className="sm:col-span-2" {...register('tagsText')} />
        </div>

        <IngredientsEditorSection control={control} register={register} />

        <EditorModePanel
          editMode={editMode}
          onChangeEditMode={setEditMode}
          showMissingCookbookNotice={!hadInitialCookbookSteps && hadInitialMiseSteps && !cookbookChanged}
          disabled={busy}
          control={control}
          register={register}
          getValues={getValues}
          setValue={setValue}
        />
      </fieldset>

      <EditorSyncFooter
        hasSync={Boolean(onSyncModes)}
        editedBothModes={editedBothModes}
        syncOtherMode={syncOtherMode}
        onToggleSync={setSyncOtherMode}
        authoritativeMode={authoritativeMode}
        busy={busy}
        syncingModes={syncTask.running}
        submitting={submitting}
        submitLabel={submitLabel}
        onCancel={onCancel}
      />
    </form>
  );
}
