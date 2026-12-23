import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { BookOpen, ListChecks, Loader2, Sparkles } from 'lucide-react';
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
import { Alert, Button, Field, INPUT_WHITE_BASE_CLS, INPUT_WHITE_CLS } from './ui';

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
  { id: 'cookbook', label: 'Cookbook Prose', icon: BookOpen, activeCls: 'bg-terracotta text-white shadow-xs' },
  { id: 'mise_en_place', label: 'Prepare & Bowls', icon: ListChecks, activeCls: 'bg-sage text-white shadow-xs' },
] as const;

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
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-ink">
            <input type="checkbox" checked={syncOtherMode} onChange={(e) => onToggleSync(e.target.checked)} disabled={busy} className="h-4 w-4 rounded border-border-strong accent-sage" />
            <span className="inline-flex items-center gap-1">
              <Sparkles className="h-3.5 w-3.5 text-sage" />
              Keep <strong>{authoritativeMode === 'cookbook' ? 'Prepare & Bowls' : 'Cookbook Prose'}</strong> in sync with AI on save
            </span>
          </label>
        ))}
      </div>
      <div className="flex items-center gap-3">
        {onCancel && <Button variant="secondary" onClick={onCancel} disabled={busy}>Cancel</Button>}
        <Button type="submit" variant="primary" size="cta" disabled={busy}>
          {syncingModes && <Loader2 className="h-4 w-4 animate-spin" />}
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
        <div className="flex rounded-xl border border-border-warm bg-white p-1">
          {MODE_TABS.map(({ id: mId, label: tabLabel, icon: Icon, activeCls }) => (
            <button
              key={mId} type="button" aria-pressed={editMode === mId} onClick={() => onChangeEditMode(mId)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${editMode === mId ? activeCls : 'text-ink-muted hover:text-ink'}`}
            >
              <Icon className="h-3.5 w-3.5" />{tabLabel}
            </button>
          ))}
        </div>
        <p className="text-xs text-ink-muted">
          {editMode === 'cookbook' ? 'Edit flowing cookbook steps — no bowl tags needed.' : 'Edit prep bowls and bowl-annotated cooking steps.'}
        </p>
      </div>

      {editMode === 'cookbook' ? (
        <div key="cookbook" className="space-y-2.5">
          {showMissingCookbookNotice && (
            <Alert tone="sage" size="sm">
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
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;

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
      {error && <Alert tone="error">{error}</Alert>}

      {showVersionFields && (
        <div className="grid gap-4 rounded-2xl border border-terracotta/25 bg-terracotta-soft/60 p-4 sm:grid-cols-2">
          <Field label="Version Label (optional)" htmlFor="editor-version-label">
            <input id="editor-version-label" type="text" placeholder="e.g. More garlic & chili oil" className={INPUT_WHITE_CLS} {...register('label')} />
          </Field>
          <Field label="What changed & why?" htmlFor="editor-change-summary">
            <input id="editor-change-summary" type="text" placeholder="e.g. Doubled garlic based on v1 note, simmered 10m longer" className={INPUT_WHITE_CLS} {...register('changeSummary')} />
          </Field>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Title" htmlFor="editor-title" className="sm:col-span-2">
          <input id="editor-title" type="text" placeholder="Spicy Chili Garlic Noodles" className={`${INPUT_WHITE_BASE_CLS} px-3.5 py-2.5 text-base font-medium`} required {...register('title')} />
        </Field>
        <Field label="Short Description" htmlFor="editor-description" className="sm:col-span-2">
          <textarea id="editor-description" rows={2} placeholder="Quick weeknight noodles with aromatic chili oil..." className={INPUT_WHITE_CLS} {...register('description')} />
        </Field>
        <div className="grid grid-cols-3 gap-3 sm:col-span-2">
          <Field label="Servings" htmlFor="editor-servings"><input id="editor-servings" type="text" placeholder="2-4" className={INPUT_WHITE_CLS} {...register('servings')} /></Field>
          <Field label="Prep (min)" htmlFor="editor-prep-time"><input id="editor-prep-time" type="number" min={0} step="any" placeholder="15" className={INPUT_WHITE_CLS} {...register('prepTime')} /></Field>
          <Field label="Cook (min)" htmlFor="editor-cook-time"><input id="editor-cook-time" type="number" min={0} step="any" placeholder="20" className={INPUT_WHITE_CLS} {...register('cookTime')} /></Field>
        </div>
        <Field label="Tags (comma separated)" htmlFor="editor-tags" className="sm:col-span-2">
          <input id="editor-tags" type="text" placeholder="noodles, spicy, weeknight" className={INPUT_WHITE_CLS} {...register('tagsText')} />
        </Field>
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
