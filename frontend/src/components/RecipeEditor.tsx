import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { Alert, Button, Checkbox, SegmentedControl, Textarea, TextInput } from '@mantine/core';
import { BookOpen, ListChecks, Sparkles } from 'lucide-react';
import { useLatestRef } from '../hooks/useLatestRef';
import type { RecipeData, RecipeEditMode } from '../types/recipe';
import { stripStepBowlRefs } from '../utils/prepBowls';
import { errMsg, isAbortError } from '../utils/recipeHelpers';
import { IngredientsEditorSection } from './editor/IngredientsEditorSection';
import { PrepTasksEditorSection } from './editor/PrepTasksEditorSection';
import {
  buildCleanedParts,
  createInitialSnaps,
  resolveAuthoritativeMode,
  resolveModeSyncPlan,
  toDefaultFormValues,
  type RecipeEditorFormValues,
} from './editor/recipeEditorHelpers';
import { StepListEditor } from './editor/StepListEditor';

interface RecipeEditorProps {
  initialData: RecipeData;
  submitLabel: string;
  submitting?: boolean;
  showVersionFields?: boolean;
  initialLabel?: string;
  initialChangeSummary?: string;
  defaultEditMode?: RecipeEditMode;
  defaultSyncOtherMode?: boolean;
  onSyncModes?: (data: RecipeData, sourceMode: RecipeEditMode, signal?: AbortSignal) => Promise<RecipeData>;
  onDraftChange?: (snapshot: { data: RecipeData; label: string; changeSummary: string; isDirty: boolean }) => void;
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
            size="xs"
            color="sage"
            checked={syncOtherMode}
            onChange={(e) => onToggleSync(e.currentTarget.checked)}
            disabled={busy}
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
        <Button type="submit" size="md" disabled={busy} loading={syncingModes}>
          {buttonText}
        </Button>
      </div>
    </div>
  );
}

function EditorModePanel({
  editMode, onChangeEditMode, showMissingCookbookNotice, control, register, getValues, setValue, prepTasks,
}: {
  editMode: RecipeEditMode;
  onChangeEditMode: (m: RecipeEditMode) => void;
  showMissingCookbookNotice: boolean;
  control: ReturnType<typeof useForm<RecipeEditorFormValues>>['control'];
  register: ReturnType<typeof useForm<RecipeEditorFormValues>>['register'];
  getValues: ReturnType<typeof useForm<RecipeEditorFormValues>>['getValues'];
  setValue: ReturnType<typeof useForm<RecipeEditorFormValues>>['setValue'];
  prepTasks: RecipeEditorFormValues['prepTasks'];
}) {
  return (
    <div className="space-y-4 rounded-2xl border border-border-warm bg-cream/70 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          size="xs"
          color={editMode === 'cookbook' ? 'terracotta' : 'sage'}
          value={editMode}
          onChange={(v) => onChangeEditMode(v as RecipeEditMode)}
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
            <Alert color="sage" p="sm" className="text-xs">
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
          <PrepTasksEditorSection control={control} register={register} getValues={getValues} setValue={setValue} prepTasks={prepTasks} />
          <StepListEditor
            key="steps" heading="Method Steps" itemLabelPrefix="Step" name="steps" control={control} register={register}
            placeholder="Describe this cooking step (e.g. Add the whole spices (Bowl B) and sizzle 30 seconds)..."
          />
        </div>
      )}
    </div>
  );
}

export function RecipeEditor({
  initialData, submitLabel, submitting = false, showVersionFields = false,
  initialLabel = '', initialChangeSummary = '', defaultEditMode = 'mise_en_place',
  defaultSyncOtherMode, onSyncModes, onDraftChange, onSubmit, onCancel,
}: RecipeEditorProps) {
  const syncAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const onDraftChangeRef = useLatestRef(onDraftChange);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; syncAbortRef.current?.abort(); };
  }, []);

  const hadInitialCookbookSteps = Boolean(initialData.cookbook_steps?.some((s) => stripStepBowlRefs(s.text).trim()));
  const hadInitialMiseSteps = initialData.steps.some((s) => s.text.trim());
  const [editMode, setEditMode] = useState<RecipeEditMode>(!hadInitialCookbookSteps && hadInitialMiseSteps ? 'mise_en_place' : defaultEditMode);
  const [syncOtherMode, setSyncOtherMode] = useState(Boolean(onSyncModes) && (defaultSyncOtherMode ?? true));
  const [syncingModes, setSyncingModes] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const defaultValues = useMemo(
    () => toDefaultFormValues(initialData, initialLabel, initialChangeSummary),
    [initialData, initialLabel, initialChangeSummary]
  );
  const initialSnaps = useMemo(() => createInitialSnaps(initialData), [initialData]);

  const { control, register, handleSubmit, getValues, setValue } = useForm<RecipeEditorFormValues>({ defaultValues });
  const watched = useWatch({ control, defaultValue: defaultValues }) as RecipeEditorFormValues;
  const cleanedParts = useMemo(
    () => buildCleanedParts(watched, initialData, hadInitialCookbookSteps, initialSnaps),
    [watched, initialData, hadInitialCookbookSteps, initialSnaps]
  );

  const editedBothModes = cleanedParts.cookbookChanged && cleanedParts.miseChanged;
  const authoritativeMode = resolveAuthoritativeMode(
    cleanedParts.cookbookChanged, cleanedParts.miseChanged, hadInitialCookbookSteps, hadInitialMiseSteps, editMode
  );

  useEffect(() => { onDraftChangeRef.current?.(cleanedParts.snapshot); }, [cleanedParts.snapshot]);

  const runModeSync = async (draft: RecipeData, sourceMode: RecipeEditMode): Promise<RecipeData | null> => {
    if (!onSyncModes) return draft;
    syncAbortRef.current?.abort();
    const controller = new AbortController();
    syncAbortRef.current = controller;
    setSyncingModes(true);
    try {
      const synced = await onSyncModes(draft, sourceMode, controller.signal);
      return controller.signal.aborted || !mountedRef.current ? null : synced;
    } catch (err) {
      if (!isAbortError(err) && mountedRef.current) {
        setError(`${errMsg(err, 'Failed to sync other mode with AI.')} Uncheck AI sync below to save your edits without syncing.`);
      }
      return null;
    } finally {
      if (syncAbortRef.current === controller && mountedRef.current) setSyncingModes(false);
    }
  };

  const onValidSubmit = handleSubmit(async (formValues) => {
    if (submitting || syncingModes) return;
    setError(null);
    if (!formValues.title.trim()) { setError('Recipe title is required.'); return; }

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

    try {
      await onSubmit({ data: finalData, label: submitted.snapshot.label, changeSummary: submitted.snapshot.changeSummary });
    } catch (err) {
      if (mountedRef.current) setError(errMsg(err, 'Failed to save recipe.'));
    }
  });

  const busy = submitting || syncingModes;

  return (
    <form onSubmit={onValidSubmit} className="space-y-6">
      {error && <Alert color="red" role="alert">{error}</Alert>}

      {showVersionFields && (
        <div className="grid gap-4 rounded-2xl border border-terracotta/25 bg-terracotta-soft/60 p-4 sm:grid-cols-2">
          <TextInput id="editor-version-label" label="Version Label (optional)" placeholder="e.g. More garlic & chili oil" classNames={{ input: 'bg-white' }} {...register('label')} />
          <TextInput id="editor-change-summary" label="What changed & why?" placeholder="e.g. Doubled garlic based on v1 note, simmered 10m longer" classNames={{ input: 'bg-white' }} {...register('changeSummary')} />
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <TextInput id="editor-title" label="Title" size="md" placeholder="Spicy Chili Garlic Noodles" required className="sm:col-span-2" classNames={{ input: 'bg-white font-medium' }} {...register('title')} />
        <Textarea id="editor-description" label="Short Description" rows={2} placeholder="Quick weeknight noodles with aromatic chili oil..." className="sm:col-span-2" classNames={{ input: 'bg-white' }} {...register('description')} />
        <div className="grid grid-cols-3 gap-3 sm:col-span-2">
          <TextInput id="editor-servings" label="Servings" placeholder="2-4" classNames={{ input: 'bg-white' }} {...register('servings')} />
          <TextInput id="editor-prep-time" label="Prep (min)" type="number" min={0} step="any" placeholder="15" classNames={{ input: 'bg-white' }} {...register('prepTime')} />
          <TextInput id="editor-cook-time" label="Cook (min)" type="number" min={0} step="any" placeholder="20" classNames={{ input: 'bg-white' }} {...register('cookTime')} />
        </div>
        <TextInput id="editor-tags" label="Tags (comma separated)" placeholder="noodles, spicy, weeknight" className="sm:col-span-2" classNames={{ input: 'bg-white' }} {...register('tagsText')} />
      </div>

      <IngredientsEditorSection control={control} register={register} ingredients={watched.ingredients ?? []} />

      <EditorModePanel
        editMode={editMode}
        onChangeEditMode={setEditMode}
        showMissingCookbookNotice={!hadInitialCookbookSteps && hadInitialMiseSteps && !cleanedParts.cookbookChanged}
        control={control}
        register={register}
        getValues={getValues}
        setValue={setValue}
        prepTasks={watched.prepTasks ?? []}
      />

      <EditorSyncFooter
        hasSync={Boolean(onSyncModes)}
        editedBothModes={editedBothModes}
        syncOtherMode={syncOtherMode}
        onToggleSync={setSyncOtherMode}
        authoritativeMode={authoritativeMode}
        busy={busy}
        syncingModes={syncingModes}
        submitting={submitting}
        submitLabel={submitLabel}
        onCancel={onCancel}
      />
    </form>
  );
}
