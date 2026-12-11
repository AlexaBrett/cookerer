import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useFieldArray, useForm, useWatch, type Control, type UseFormRegister } from 'react-hook-form';
import { BookOpen, ListChecks, Loader2, Plus, Sparkles, Trash2 } from 'lucide-react';
import type { IngredientItem, ModeSyncStale, PrepBowlColor, PrepTaskItem, RecipeData, RecipeEditMode, StepItem } from '../types/recipe';
import { BOWL_COLOR_ORDER, BOWL_THEMES, SUGGESTED_BOWL_NAMES, getBowlTheme, stripStepBowlRefs } from '../utils/prepBowls';
import { errMsg, isAbortError } from '../utils/recipeHelpers';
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

interface RecipeEditorFormValues {
  title: string;
  description: string;
  servings: string;
  prepTime: string;
  cookTime: string;
  tagsText: string;
  label: string;
  changeSummary: string;
  ingredients: IngredientItem[];
  prepTasks: PrepTaskItem[];
  steps: StepItem[];
  cookbookSteps: StepItem[];
}

const serializeIngredients = (list: IngredientItem[]) =>
  JSON.stringify(list.filter((i) => i.item.trim()).map((i) => [i.item.trim(), i.amount.trim(), i.unit.trim(), i.notes.trim(), i.group.trim()]));

const serializePrep = (list: PrepTaskItem[]) =>
  JSON.stringify(list.filter((p) => p.text.trim()).map((p) => [p.text.trim(), (p.bowl ?? '').trim().replace(/\s+/g, ' '), (p.bowl ?? '').trim() ? p.bowl_color ?? '' : '']));

const serializeSteps = (list: StepItem[], stripBowls = false) =>
  JSON.stringify(list.map((s) => ({ text: stripBowls ? stripStepBowlRefs(s.text).trim() : s.text.trim(), timer: s.timer_minutes ?? null })).filter((s) => s.text));

function buildCleanedParts(
  values: RecipeEditorFormValues,
  initialData: RecipeData,
  hadInitialCookbookSteps: boolean,
  initialSnaps: { ingredients: string; prep: string; steps: string; cookbook: string }
) {
  const { title = '', description = '', servings = '', prepTime = '', cookTime = '', tagsText = '', label = '', changeSummary = '' } = values;
  const ingredients = values.ingredients ?? [];
  const prepTasks = values.prepTasks ?? [];
  const steps = values.steps ?? [];
  const cookbookSteps = values.cookbookSteps ?? [];

  const ingredientsChanged = serializeIngredients(ingredients) !== initialSnaps.ingredients;
  const miseChanged = serializePrep(prepTasks) !== initialSnaps.prep || serializeSteps(steps) !== initialSnaps.steps;
  const cookbookChanged = serializeSteps(cookbookSteps, true) !== initialSnaps.cookbook;

  const cleanIngredients: IngredientItem[] = ingredients.filter((i) => i.item.trim());
  const cleanPrep: PrepTaskItem[] = prepTasks.filter((p) => p.text.trim()).map((rest) => {
    const cleanBowl = (rest.bowl ?? '').trim().replace(/\s+/g, ' ').slice(0, 60).trim();
    return { ...rest, bowl: cleanBowl, bowl_color: cleanBowl ? (rest.bowl_color ?? '') : '' };
  });
  const cleanSteps: StepItem[] = steps.filter((s) => s.text.trim());
  const cleanCookbookSteps: StepItem[] = hadInitialCookbookSteps || cookbookChanged
    ? cookbookSteps.map((rest) => ({ ...rest, text: stripStepBowlRefs(rest.text).trim() })).filter((s) => s.text)
    : [];
  const effectiveSteps = cleanSteps.length > 0 ? cleanSteps : cleanCookbookSteps.map((s) => ({ ...s, id: '' }));
  const parsedPrep = prepTime.trim() ? Math.max(0, parseInt(prepTime, 10) || 0) : null;
  const parsedCook = cookTime.trim() ? Math.max(0, parseInt(cookTime, 10) || 0) : null;
  const cleanTags = tagsText.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);

  const metadataChanged =
    title.trim() !== initialData.title.trim() || description.trim() !== initialData.description.trim() ||
    servings.trim() !== initialData.servings.trim() || parsedPrep !== initialData.prep_time_minutes ||
    parsedCook !== initialData.cook_time_minutes || JSON.stringify(cleanTags) !== JSON.stringify(initialData.tags);

  const data: RecipeData = {
    title: title.trim() || initialData.title || 'Untitled Recipe', description: description.trim(), servings: servings.trim(),
    prep_time_minutes: parsedPrep, cook_time_minutes: parsedCook, tags: cleanTags,
    ingredients: cleanIngredients, prep_tasks: cleanPrep, steps: effectiveSteps, cookbook_steps: cleanCookbookSteps,
    mode_sync_stale: initialData.mode_sync_stale ?? '',
  };
  return {
    ingredientsChanged, miseChanged, cookbookChanged,
    cleanPrep, cleanSteps, cleanCookbookSteps, effectiveSteps,
    snapshot: {
      data, label: label.trim(), changeSummary: changeSummary.trim(),
      isDirty: metadataChanged || ingredientsChanged || miseChanged || cookbookChanged,
    },
  };
}

const ING_COLS = [
  { field: 'amount', label: 'Amount', placeholder: 'Amt', cls: 'col-span-3 sm:col-span-2 bg-[#FAF7F2]' },
  { field: 'unit', label: 'Unit', placeholder: 'Unit', cls: 'col-span-3 sm:col-span-2 bg-[#FAF7F2]' },
  { field: 'item', label: 'Ingredient name', placeholder: 'Ingredient name', cls: 'col-span-6 sm:col-span-3 bg-white font-medium' },
  { field: 'notes', label: 'Prep notes', placeholder: 'Prep note (minced...)', cls: 'col-span-6 sm:col-span-2 bg-[#FAF7F2]' },
  { field: 'group', label: 'Ingredient group', placeholder: 'Group', cls: 'col-span-4 sm:col-span-2 bg-[#FAF7F2]' },
] as const;

function StepListEditor({
  heading, itemLabelPrefix, placeholder, name, control, register,
}: {
  heading: string; itemLabelPrefix: string; placeholder: string;
  name: 'steps' | 'cookbookSteps';
  control: Control<RecipeEditorFormValues>;
  register: UseFormRegister<RecipeEditorFormValues>;
}) {
  const { fields, append, remove } = useFieldArray({ control, name, keyName: '_key' });
  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <h3 className="font-display text-lg font-semibold text-[#1F1B18]">{heading}</h3>
        <Button variant="secondary" size="xs" onClick={() => append({ id: '', text: '', timer_minutes: null })} icon={<Plus className="h-3.5 w-3.5" />}>
          Add Step
        </Button>
      </div>
      <div className="space-y-2">
        {fields.map((field, idx) => (
          <div key={field._key} className="flex items-start gap-2.5 rounded-xl border border-[#E5DDD2] bg-white p-3">
            <span className="mt-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#F2ECE3] font-mono text-xs font-semibold text-[#1F1B18]">{idx + 1}</span>
            <div className="flex-1 space-y-2">
              <textarea
                rows={2} aria-label={`${itemLabelPrefix} ${idx + 1}`} placeholder={placeholder}
                className="w-full rounded-lg border border-[#E5DDD2] px-3 py-1.5 text-sm focus:border-[#C8553D] focus:outline-none"
                {...register(`${name}.${idx}.text`)}
              />
              <div className="flex items-center gap-2 text-xs text-[#6B6056]">
                <span>Timer (optional min):</span>
                <input
                  type="number" min={0} aria-label={`${itemLabelPrefix} ${idx + 1} timer in minutes`} placeholder="—"
                  className="w-20 rounded-md border border-[#E5DDD2] bg-[#FAF7F2] px-2 py-1 text-xs focus:border-[#C8553D] focus:outline-none"
                  {...register(`${name}.${idx}.timer_minutes`, {
                    setValueAs: (v) => (v === '' || v == null ? null : Math.max(0, parseInt(String(v), 10) || 0)),
                  })}
                />
              </div>
            </div>
            <button type="button" onClick={() => remove(idx)} className="mt-1 rounded-lg p-1.5 text-[#6B6056] hover:bg-rose-50 hover:text-rose-700" title="Remove step" aria-label={`Remove ${itemLabelPrefix.toLowerCase()} ${idx + 1}`}>
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

export function RecipeEditor({
  initialData, submitLabel, submitting = false, showVersionFields = false,
  initialLabel = '', initialChangeSummary = '', defaultEditMode = 'mise_en_place',
  defaultSyncOtherMode, onSyncModes, onDraftChange, onSubmit, onCancel,
}: RecipeEditorProps) {
  const bowlSuggestionsId = useId();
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

  const defaultValues = useMemo<RecipeEditorFormValues>(() => ({
    title: initialData.title,
    description: initialData.description,
    servings: initialData.servings,
    prepTime: initialData.prep_time_minutes != null ? String(initialData.prep_time_minutes) : '',
    cookTime: initialData.cook_time_minutes != null ? String(initialData.cook_time_minutes) : '',
    tagsText: initialData.tags.join(', '),
    label: initialLabel,
    changeSummary: initialChangeSummary,
    ingredients: initialData.ingredients.length > 0
      ? initialData.ingredients.map((i) => ({ ...i }))
      : [{ id: '', item: '', amount: '', unit: '', notes: '', group: '' }],
    prepTasks: initialData.prep_tasks.map((p) => ({ ...p, bowl: p.bowl ?? '', bowl_color: p.bowl_color ?? '' })),
    steps: initialData.steps.length > 0
      ? initialData.steps.map((s) => ({ ...s }))
      : [{ id: '', text: '', timer_minutes: null }],
    cookbookSteps: initialData.cookbook_steps?.length
      ? initialData.cookbook_steps.map((s) => ({ ...s }))
      : [{ id: '', text: '', timer_minutes: null }],
  }), [initialData, initialLabel, initialChangeSummary]);

  const { control, register, handleSubmit, getValues, setValue } = useForm<RecipeEditorFormValues>({ defaultValues });
  const ingredientsArray = useFieldArray({ control, name: 'ingredients', keyName: '_key' });
  const prepArray = useFieldArray({ control, name: 'prepTasks', keyName: '_key' });
  const watched = useWatch({ control, defaultValue: defaultValues }) as RecipeEditorFormValues;
  const ingredients = watched.ingredients ?? [];
  const prepTasks = watched.prepTasks ?? [];

  const initialSnaps = useMemo(() => ({
    ingredients: serializeIngredients(initialData.ingredients),
    prep: serializePrep(initialData.prep_tasks),
    steps: serializeSteps(initialData.steps),
    cookbook: serializeSteps(initialData.cookbook_steps ?? [], true),
  }), [initialData]);

  const syncBowlOnNameChange = (idx: number, rawBowl: string) => {
    const nextBowlName = rawBowl.trim().replace(/\s+/g, ' ');
    if (!nextBowlName) { setValue(`prepTasks.${idx}.bowl_color`, ''); return; }
    const key = nextBowlName.toLowerCase();
    const match = getValues('prepTasks').find((o, i) => i !== idx && (o.bowl ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === key && o.bowl_color);
    if (match?.bowl_color) setValue(`prepTasks.${idx}.bowl_color`, match.bowl_color);
  };

  const syncBowlColor = (idx: number, nextColor: PrepBowlColor) => {
    const all = getValues('prepTasks');
    const bowlKey = (all[idx]?.bowl ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    setValue(`prepTasks.${idx}.bowl_color`, nextColor);
    if (!bowlKey) return;
    all.forEach((p, i) => {
      if (i !== idx && (p.bowl ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === bowlKey) {
        setValue(`prepTasks.${i}.bowl_color`, nextColor);
      }
    });
  };

  const bowlNameSuggestions = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const raw of [...prepTasks.map((p) => p.bowl?.trim() ?? ''), ...SUGGESTED_BOWL_NAMES]) {
      if (raw && !seen.has(raw.toLowerCase())) { seen.add(raw.toLowerCase()); list.push(raw); }
    }
    return list;
  }, [prepTasks]);

  const cleanedParts = useMemo(
    () => buildCleanedParts(watched, initialData, hadInitialCookbookSteps, initialSnaps),
    [watched, initialData, hadInitialCookbookSteps, initialSnaps]
  );

  const editedBothModes = cleanedParts.cookbookChanged && cleanedParts.miseChanged;
  const authoritativeMode: RecipeEditMode =
    cleanedParts.cookbookChanged && !cleanedParts.miseChanged ? 'cookbook'
      : cleanedParts.miseChanged && !cleanedParts.cookbookChanged ? 'mise_en_place'
      : !hadInitialCookbookSteps && hadInitialMiseSteps ? 'mise_en_place' : editMode;

  useEffect(() => { onDraftChangeRef.current?.(cleanedParts.snapshot); }, [cleanedParts.snapshot]);

  const onValidSubmit = handleSubmit(async (formValues) => {
    if (submitting || syncingModes) return;
    setError(null);
    if (!formValues.title.trim()) { setError('Recipe title is required.'); return; }

    const submitted = buildCleanedParts(formValues, initialData, hadInitialCookbookSteps, initialSnaps);
    const { ingredientsChanged, miseChanged, cookbookChanged, cleanPrep, cleanSteps, cleanCookbookSteps, effectiveSteps, snapshot } = submitted;
    const submitEditedBoth = cookbookChanged && miseChanged;
    const submitAuthMode: RecipeEditMode =
      cookbookChanged && !miseChanged ? 'cookbook'
        : miseChanged && !cookbookChanged ? 'mise_en_place'
        : !hadInitialCookbookSteps && hadInitialMiseSteps ? 'mise_en_place' : editMode;
    const modeContentChanged = cookbookChanged || miseChanged;
    const bothViewsPresent = hadInitialCookbookSteps && hadInitialMiseSteps && cleanCookbookSteps.length > 0 && cleanSteps.length > 0;
    const shouldAutoSync =
      Boolean(onSyncModes) && syncOtherMode && !submitEditedBoth &&
      (modeContentChanged || ingredientsChanged || !bothViewsPresent) &&
      (submitAuthMode === 'cookbook' ? cleanCookbookSteps.length > 0 : effectiveSteps.length > 0);

    let modeSyncStale: ModeSyncStale = initialData.mode_sync_stale ?? '';
    if (submitEditedBoth) modeSyncStale = '';
    else if (!shouldAutoSync && modeContentChanged) {
      modeSyncStale = submitAuthMode === 'cookbook'
        ? (cleanSteps.length > 0 || cleanPrep.length > 0 ? 'mise_en_place' : '')
        : (cleanCookbookSteps.length > 0 ? 'cookbook' : '');
    } else if (!shouldAutoSync && ingredientsChanged && bothViewsPresent) {
      modeSyncStale = submitAuthMode === 'cookbook' ? 'mise_en_place' : 'cookbook';
    }

    let finalData: RecipeData = { ...snapshot.data, title: formValues.title.trim(), mode_sync_stale: modeSyncStale };
    if (shouldAutoSync && onSyncModes) {
      syncAbortRef.current?.abort();
      const controller = new AbortController();
      syncAbortRef.current = controller;
      setSyncingModes(true);
      try {
        finalData = await onSyncModes(finalData, submitAuthMode, controller.signal);
        if (controller.signal.aborted || !mountedRef.current) return;
      } catch (err) {
        if (isAbortError(err)) return;
        if (mountedRef.current) {
          setError(`${errMsg(err, 'Failed to sync other mode with AI.')} Uncheck AI sync below to save your edits without syncing.`);
        }
        return;
      } finally {
        if (syncAbortRef.current === controller && mountedRef.current) setSyncingModes(false);
      }
    }

    try {
      await onSubmit({ data: finalData, label: snapshot.label, changeSummary: snapshot.changeSummary });
    } catch (err) {
      if (mountedRef.current) setError(errMsg(err, 'Failed to save recipe.'));
    }
  });

  return (
    <form onSubmit={onValidSubmit} className="space-y-6">
      {error && <Alert tone="error">{error}</Alert>}

      {showVersionFields && (
        <div className="grid gap-4 rounded-2xl border border-[#C8553D]/25 bg-[#FDF1EE]/60 p-4 sm:grid-cols-2">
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
          <Field label="Prep (min)" htmlFor="editor-prep-time"><input id="editor-prep-time" type="number" min={0} placeholder="15" className={INPUT_WHITE_CLS} {...register('prepTime')} /></Field>
          <Field label="Cook (min)" htmlFor="editor-cook-time"><input id="editor-cook-time" type="number" min={0} placeholder="20" className={INPUT_WHITE_CLS} {...register('cookTime')} /></Field>
        </div>
        <Field label="Tags (comma separated)" htmlFor="editor-tags" className="sm:col-span-2">
          <input id="editor-tags" type="text" placeholder="noodles, spicy, weeknight" className={INPUT_WHITE_CLS} {...register('tagsText')} />
        </Field>
      </div>

      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-lg font-semibold text-[#1F1B18]">Ingredients</h3>
          <Button variant="secondary" size="xs" onClick={() => ingredientsArray.append({ id: '', item: '', amount: '', unit: '', notes: '', group: '' })} icon={<Plus className="h-3.5 w-3.5" />}>
            Add Ingredient
          </Button>
        </div>
        <div className="space-y-2">
          {ingredientsArray.fields.map((field, idx) => (
            <div key={field._key} className="grid grid-cols-12 gap-2 rounded-xl border border-[#E5DDD2] bg-white p-2.5">
              {ING_COLS.map((col) => (
                <input
                  key={col.field} type="text" aria-label={col.label} placeholder={col.placeholder}
                  className={`${col.cls} rounded-lg border border-[#E5DDD2] px-2.5 py-1.5 text-sm focus:border-[#C8553D] focus:outline-none`}
                  {...register(`ingredients.${idx}.${col.field}`)}
                />
              ))}
              <button type="button" onClick={() => ingredientsArray.remove(idx)} className="col-span-2 flex items-center justify-center rounded-lg text-[#6B6056] hover:bg-rose-50 hover:text-rose-700 sm:col-span-1" title="Remove ingredient" aria-label={`Remove ${ingredients[idx]?.item || 'ingredient'}`}>
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="space-y-4 rounded-2xl border border-[#E5DDD2] bg-[#FAF7F2]/70 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex rounded-xl border border-[#E5DDD2] bg-white p-1">
            {([
              { id: 'cookbook', label: 'Cookbook Prose', icon: BookOpen, activeCls: 'bg-[#C8553D] text-white shadow-xs' },
              { id: 'mise_en_place', label: 'Prepare & Bowls', icon: ListChecks, activeCls: 'bg-[#3D6B56] text-white shadow-xs' },
            ] as const).map(({ id: mId, label: tabLabel, icon: Icon, activeCls }) => (
              <button
                key={mId} type="button" aria-pressed={editMode === mId} onClick={() => setEditMode(mId)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${editMode === mId ? activeCls : 'text-[#6B6056] hover:text-[#1F1B18]'}`}
              >
                <Icon className="h-3.5 w-3.5" />{tabLabel}
              </button>
            ))}
          </div>
          <p className="text-xs text-[#6B6056]">
            {editMode === 'cookbook' ? 'Edit flowing cookbook steps — no bowl tags needed.' : 'Edit prep bowls and bowl-annotated cooking steps.'}
          </p>
        </div>

        {editMode === 'cookbook' ? (
          <div key="cookbook" className="space-y-2.5">
            {!hadInitialCookbookSteps && hadInitialMiseSteps && !cleanedParts.cookbookChanged && (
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
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-display text-lg font-semibold text-[#1F1B18]">Prepare First (Prep Bowls)</h3>
                  <p className="text-xs text-[#6B6056]">Chopping, measuring, marinating, and preheating steps to finish before cooking.</p>
                </div>
                <Button variant="softSage" size="xs" onClick={() => prepArray.append({ id: '', text: '', ingredient_ids: [], bowl: '', bowl_color: '' })} icon={<Plus className="h-3.5 w-3.5" />}>
                  Add Prep Task
                </Button>
              </div>
              <datalist id={bowlSuggestionsId}>{bowlNameSuggestions.map((b) => <option key={b} value={b} />)}</datalist>

              {prepArray.fields.length === 0 ? (
                <p className="rounded-xl border border-dashed border-[#E5DDD2] bg-white px-4 py-3 text-xs text-[#6B6056]">
                  No explicit prep tasks yet — you can add them here or generate color-coded prep bowls with AI inside the recipe.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {prepArray.fields.map((field, idx) => {
                    const task = prepTasks[idx];
                    const hasBowl = Boolean(task?.bowl?.trim());
                    const activeTheme = hasBowl && task?.bowl_color ? getBowlTheme(task.bowl_color) : null;
                    return (
                      <div key={field._key} className={`space-y-2 rounded-xl border bg-white p-3 ${activeTheme ? activeTheme.cardBorder : 'border-[#E5DDD2]'}`}>
                        <div className="flex items-center gap-2">
                          <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-xs ${activeTheme ? `${activeTheme.headerBg} ${activeTheme.headerText}` : 'bg-[#EFF5F2] text-[#3D6B56]'}`}>{idx + 1}</span>
                          <input
                            type="text" aria-label={`Prep task ${idx + 1}`}
                            placeholder="e.g. Finely mince 4 cloves of garlic and measure spices"
                            className="min-w-0 flex-1 rounded-lg border border-[#E5DDD2] px-3 py-1.5 text-sm focus:border-[#3D6B56] focus:outline-none"
                            {...register(`prepTasks.${idx}.text`)}
                          />
                          <button type="button" onClick={() => prepArray.remove(idx)} className="rounded-lg p-1.5 text-[#6B6056] hover:bg-rose-50 hover:text-rose-700" title="Remove prep task" aria-label={`Remove prep task ${idx + 1}`}>
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 pl-8">
                          <input
                            type="text" list={bowlSuggestionsId} maxLength={60} aria-label={`Prep bowl for task ${idx + 1}`}
                            placeholder="Prep bowl (e.g. Onion & Carrot, Whole Spices...)"
                            className="min-w-[160px] flex-1 rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-2.5 py-1 text-xs focus:border-[#3D6B56] focus:bg-white focus:outline-none sm:max-w-xs"
                            {...register(`prepTasks.${idx}.bowl`, { onChange: (e) => syncBowlOnNameChange(idx, e.target.value) })}
                          />
                          <div role="group" aria-label={`Bowl color for prep task ${idx + 1}`} className="flex items-center gap-1">
                            {BOWL_COLOR_ORDER.map((colorId) => {
                              const swatchTheme = BOWL_THEMES[colorId];
                              const selected = hasBowl && task?.bowl_color === colorId;
                              return (
                                <button
                                  key={colorId} type="button" disabled={!hasBowl} aria-label={`${swatchTheme.label} bowl color`} aria-pressed={selected}
                                  title={hasBowl ? swatchTheme.label : 'Enter a bowl name to pick a color'}
                                  onClick={() => syncBowlColor(idx, (selected ? '' : colorId) as PrepBowlColor)}
                                  className={`flex h-5 w-5 items-center justify-center rounded-full transition ${selected ? 'ring-2 ring-[#1F1B18] ring-offset-1' : hasBowl ? 'opacity-70 hover:opacity-100' : 'cursor-not-allowed opacity-30'}`}
                                >
                                  <span className={`h-3.5 w-3.5 rounded-full ${swatchTheme.swatch}`} />
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <StepListEditor
              key="steps" heading="Method Steps" itemLabelPrefix="Step" name="steps" control={control} register={register}
              placeholder="Describe this cooking step (e.g. Add the whole spices (Bowl B) and sizzle 30 seconds)..."
            />
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E5DDD2] pt-4">
        <div className="min-w-0 flex-1">
          {onSyncModes && (editedBothModes ? (
            <p className="text-xs text-[#6B6056]">Both views edited manually — saving both as written.</p>
          ) : (
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#1F1B18]">
              <input type="checkbox" checked={syncOtherMode} onChange={(e) => setSyncOtherMode(e.target.checked)} disabled={submitting || syncingModes} className="h-4 w-4 rounded border-[#C8BEB0] accent-[#3D6B56]" />
              <span className="inline-flex items-center gap-1">
                <Sparkles className="h-3.5 w-3.5 text-[#3D6B56]" />
                Keep <strong>{authoritativeMode === 'cookbook' ? 'Prepare & Bowls' : 'Cookbook Prose'}</strong> in sync with AI on save
              </span>
            </label>
          ))}
        </div>
        <div className="flex items-center gap-3">
          {onCancel && <Button variant="secondary" onClick={onCancel} disabled={submitting || syncingModes}>Cancel</Button>}
          <Button type="submit" variant="primary" size="cta" disabled={submitting || syncingModes}>
            {syncingModes && <Loader2 className="h-4 w-4 animate-spin" />}
            {syncingModes ? 'Syncing & verifying...' : submitting ? 'Saving...' : submitLabel}
          </Button>
        </div>
      </div>
    </form>
  );
}
