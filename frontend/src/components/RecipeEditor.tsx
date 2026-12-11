import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { BookOpen, ListChecks, Loader2, Plus, Sparkles, Trash2 } from 'lucide-react';
import type {
  IngredientItem,
  ModeSyncStale,
  PrepBowlColor,
  PrepTaskItem,
  RecipeData,
  RecipeEditMode,
  StepItem,
} from '../types/recipe';
import {
  BOWL_COLOR_ORDER,
  BOWL_THEMES,
  SUGGESTED_BOWL_NAMES,
  getBowlTheme,
  stripStepBowlRefs,
} from '../utils/prepBowls';

interface RecipeEditorProps {
  initialData: RecipeData;
  submitLabel: string;
  submitting?: boolean;
  showVersionFields?: boolean;
  initialLabel?: string;
  initialChangeSummary?: string;
  defaultEditMode?: RecipeEditMode;
  defaultSyncOtherMode?: boolean;
  onSyncModes?: (
    data: RecipeData,
    sourceMode: RecipeEditMode,
    signal?: AbortSignal
  ) => Promise<RecipeData>;
  onDraftChange?: (snapshot: {
    data: RecipeData;
    label: string;
    changeSummary: string;
    isDirty: boolean;
  }) => void;
  onSubmit: (payload: {
    data: RecipeData;
    label: string;
    changeSummary: string;
  }) => Promise<void> | void;
  onCancel?: () => void;
}

type KeyedIngredient = IngredientItem & { _key: string };
type KeyedPrep = PrepTaskItem & { _key: string };
type KeyedStep = StepItem & { _key: string };

export function RecipeEditor({
  initialData,
  submitLabel,
  submitting = false,
  showVersionFields = false,
  initialLabel = '',
  initialChangeSummary = '',
  defaultEditMode = 'mise_en_place',
  defaultSyncOtherMode,
  onSyncModes,
  onDraftChange,
  onSubmit,
  onCancel,
}: RecipeEditorProps) {
  const keySeq = useRef(0);
  const nextKey = (prefix: string) => `${prefix}_${++keySeq.current}`;
  const bowlSuggestionsId = useId();
  const syncAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      syncAbortRef.current?.abort();
    };
  }, []);

  const hadInitialCookbookSteps = Boolean(
    initialData.cookbook_steps?.some((s) => stripStepBowlRefs(s.text).trim().length > 0)
  );
  const hadInitialMiseSteps = initialData.steps.some((s) => s.text.trim().length > 0);
  const resolvedInitialMode: RecipeEditMode =
    !hadInitialCookbookSteps && hadInitialMiseSteps ? 'mise_en_place' : defaultEditMode;

  const [editMode, setEditMode] = useState<RecipeEditMode>(resolvedInitialMode);
  const [syncOtherMode, setSyncOtherMode] = useState(
    Boolean(onSyncModes) && (defaultSyncOtherMode ?? true)
  );
  const [syncingModes, setSyncingModes] = useState(false);

  const [title, setTitle] = useState(initialData.title);
  const [description, setDescription] = useState(initialData.description);
  const [servings, setServings] = useState(initialData.servings);
  const [prepTime, setPrepTime] = useState(
    initialData.prep_time_minutes != null ? String(initialData.prep_time_minutes) : ''
  );
  const [cookTime, setCookTime] = useState(
    initialData.cook_time_minutes != null ? String(initialData.cook_time_minutes) : ''
  );
  const [tagsText, setTagsText] = useState(initialData.tags.join(', '));
  const [ingredients, setIngredients] = useState<KeyedIngredient[]>(() =>
    initialData.ingredients.length > 0
      ? initialData.ingredients.map((i, idx) => ({ ...i, _key: i.id || `ing_init_${idx}` }))
      : [{ id: '', item: '', amount: '', unit: '', notes: '', group: '', _key: 'ing_init_0' }]
  );
  const [prepTasks, setPrepTasks] = useState<KeyedPrep[]>(() =>
    initialData.prep_tasks.map((p, idx) => ({
      ...p,
      bowl: p.bowl ?? '',
      bowl_color: p.bowl_color ?? '',
      _key: p.id || `prep_init_${idx}`,
    }))
  );
  const [steps, setSteps] = useState<KeyedStep[]>(() =>
    initialData.steps.length > 0
      ? initialData.steps.map((s, idx) => ({ ...s, _key: s.id || `step_init_${idx}` }))
      : [{ id: '', text: '', timer_minutes: null, _key: 'step_init_0' }]
  );
  const [cookbookSteps, setCookbookSteps] = useState<KeyedStep[]>(() => {
    if (initialData.cookbook_steps && initialData.cookbook_steps.length > 0) {
      return initialData.cookbook_steps.map((s, idx) => ({
        ...s,
        _key: s.id || `cstep_init_${idx}`,
      }));
    }
    return [{ id: '', text: '', timer_minutes: null, _key: 'cstep_init_0' }];
  });

  const [label, setLabel] = useState(initialLabel);
  const [changeSummary, setChangeSummary] = useState(initialChangeSummary);
  const [error, setError] = useState<string | null>(null);

  const serializeIngredients = (list: IngredientItem[]) =>
    JSON.stringify(
      list
        .filter((i) => i.item.trim().length > 0)
        .map((i) => [
          i.item.trim(),
          i.amount.trim(),
          i.unit.trim(),
          i.notes.trim(),
          i.group.trim(),
        ])
    );
  const serializePrep = (list: PrepTaskItem[]) =>
    JSON.stringify(
      list
        .filter((p) => p.text.trim().length > 0)
        .map((p) => [
          p.text.trim(),
          (p.bowl ?? '').trim().replace(/\s+/g, ' '),
          (p.bowl ?? '').trim() ? p.bowl_color ?? '' : '',
        ])
    );
  const serializeSteps = (list: StepItem[], stripBowls = false) =>
    JSON.stringify(
      list
        .map((s) => ({
          text: stripBowls ? stripStepBowlRefs(s.text).trim() : s.text.trim(),
          timer: s.timer_minutes ?? null,
        }))
        .filter((s) => s.text.length > 0)
    );

  const initialSnapshots = useMemo(
    () => ({
      ingredients: serializeIngredients(initialData.ingredients),
      prep: serializePrep(initialData.prep_tasks),
      steps: serializeSteps(initialData.steps),
      cookbook: serializeSteps(initialData.cookbook_steps ?? [], true),
    }),
    [initialData]
  );

  const ingredientsChanged = useMemo(
    () => serializeIngredients(ingredients) !== initialSnapshots.ingredients,
    [ingredients, initialSnapshots.ingredients]
  );
  const miseChanged = useMemo(
    () =>
      serializePrep(prepTasks) !== initialSnapshots.prep ||
      serializeSteps(steps) !== initialSnapshots.steps,
    [prepTasks, steps, initialSnapshots.prep, initialSnapshots.steps]
  );
  const cookbookChanged = useMemo(
    () => serializeSteps(cookbookSteps, true) !== initialSnapshots.cookbook,
    [cookbookSteps, initialSnapshots.cookbook]
  );

  const updateIngredient = (key: string, patch: Partial<IngredientItem>) => {
    setIngredients((prev) => prev.map((ing) => (ing._key === key ? { ...ing, ...patch } : ing)));
  };

  const updatePrepTask = (key: string, patch: Partial<PrepTaskItem>) => {
    setPrepTasks((prev) => {
      const target = prev.find((p) => p._key === key);
      const nextBowlName = (patch.bowl !== undefined ? patch.bowl : target?.bowl ?? '')
        .trim()
        .replace(/\s+/g, ' ');
      return prev.map((p) => {
        if (p._key === key) {
          const merged = { ...p, ...patch };
          if (patch.bowl !== undefined) {
            if (!nextBowlName) {
              merged.bowl_color = '';
            } else {
              const match = prev.find(
                (other) =>
                  other._key !== key &&
                  (other.bowl ?? '').trim().replace(/\s+/g, ' ').toLowerCase() ===
                    nextBowlName.toLowerCase() &&
                  other.bowl_color
              );
              if (match?.bowl_color) {
                merged.bowl_color = match.bowl_color;
              }
            }
          }
          if (!nextBowlName) {
            merged.bowl_color = '';
          }
          return merged;
        }
        // Keep bowl color unified across all tasks in the same bowl
        if (
          patch.bowl_color !== undefined &&
          nextBowlName &&
          (p.bowl ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === nextBowlName.toLowerCase()
        ) {
          return { ...p, bowl_color: patch.bowl_color };
        }
        return p;
      });
    });
  };

  const bowlNameSuggestions = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const p of prepTasks) {
      const b = p.bowl?.trim();
      if (b && !seen.has(b.toLowerCase())) {
        seen.add(b.toLowerCase());
        list.push(b);
      }
    }
    for (const preset of SUGGESTED_BOWL_NAMES) {
      if (!seen.has(preset.toLowerCase())) {
        seen.add(preset.toLowerCase());
        list.push(preset);
      }
    }
    return list;
  }, [prepTasks]);

  const updateStep = (key: string, patch: Partial<StepItem>) => {
    setSteps((prev) => prev.map((s) => (s._key === key ? { ...s, ...patch } : s)));
  };

  const updateCookbookStep = (key: string, patch: Partial<StepItem>) => {
    setCookbookSteps((prev) => prev.map((s) => (s._key === key ? { ...s, ...patch } : s)));
  };

  const editedBothModes = cookbookChanged && miseChanged;
  const authoritativeMode: RecipeEditMode =
    cookbookChanged && !miseChanged
      ? 'cookbook'
      : miseChanged && !cookbookChanged
      ? 'mise_en_place'
      : !hadInitialCookbookSteps && hadInitialMiseSteps
      ? 'mise_en_place'
      : editMode;

  const liveDraftSnapshot = useMemo(() => {
    const cleanIngredients: IngredientItem[] = ingredients
      .filter((i) => i.item.trim().length > 0)
      .map(({ _key: _ignored, ...rest }) => rest);
    const cleanPrep: PrepTaskItem[] = prepTasks
      .filter((p) => p.text.trim().length > 0)
      .map(({ _key: _ignored, ...rest }) => {
        const cleanBowl = (rest.bowl ?? '').trim().replace(/\s+/g, ' ').slice(0, 60).trim();
        return {
          ...rest,
          bowl: cleanBowl,
          bowl_color: cleanBowl ? (rest.bowl_color ?? '') : '',
        };
      });
    const cleanSteps: StepItem[] = steps
      .filter((s) => s.text.trim().length > 0)
      .map(({ _key: _ignored, ...rest }) => rest);
    const cleanCookbookSteps: StepItem[] =
      hadInitialCookbookSteps || cookbookChanged
        ? cookbookSteps
            .map(({ _key: _ignored, ...rest }) => ({
              ...rest,
              text: stripStepBowlRefs(rest.text).trim(),
            }))
            .filter((s) => s.text.length > 0)
        : [];
    const effectiveSteps =
      cleanSteps.length > 0
        ? cleanSteps
        : cleanCookbookSteps.map((s) => ({ ...s, id: '' }));
    const parsedPrep = prepTime.trim() ? Math.max(0, parseInt(prepTime, 10) || 0) : null;
    const parsedCook = cookTime.trim() ? Math.max(0, parseInt(cookTime, 10) || 0) : null;
    const cleanTags = tagsText
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);

    const metadataChanged =
      title.trim() !== initialData.title.trim() ||
      description.trim() !== initialData.description.trim() ||
      servings.trim() !== initialData.servings.trim() ||
      parsedPrep !== initialData.prep_time_minutes ||
      parsedCook !== initialData.cook_time_minutes ||
      JSON.stringify(cleanTags) !== JSON.stringify(initialData.tags);

    const isDirty = metadataChanged || ingredientsChanged || miseChanged || cookbookChanged;

    const data: RecipeData = {
      title: title.trim() || initialData.title || 'Untitled Recipe',
      description: description.trim(),
      servings: servings.trim(),
      prep_time_minutes: parsedPrep,
      cook_time_minutes: parsedCook,
      tags: cleanTags,
      ingredients: cleanIngredients,
      prep_tasks: cleanPrep,
      steps: effectiveSteps,
      cookbook_steps: cleanCookbookSteps,
      mode_sync_stale: initialData.mode_sync_stale ?? '',
    };

    return { data, label: label.trim(), changeSummary: changeSummary.trim(), isDirty };
  }, [
    title,
    description,
    servings,
    prepTime,
    cookTime,
    tagsText,
    ingredients,
    prepTasks,
    steps,
    cookbookSteps,
    label,
    changeSummary,
    hadInitialCookbookSteps,
    cookbookChanged,
    ingredientsChanged,
    miseChanged,
    initialData,
  ]);

  useEffect(() => {
    onDraftChangeRef.current?.(liveDraftSnapshot);
  }, [liveDraftSnapshot]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || syncingModes) return;
    setError(null);
    if (!title.trim()) {
      setError('Recipe title is required.');
      return;
    }

    const cleanIngredients: IngredientItem[] = ingredients
      .filter((i) => i.item.trim().length > 0)
      .map(({ _key: _ignored, ...rest }) => rest);
    const cleanPrep: PrepTaskItem[] = prepTasks
      .filter((p) => p.text.trim().length > 0)
      .map(({ _key: _ignored, ...rest }) => {
        const cleanBowl = (rest.bowl ?? '').trim().replace(/\s+/g, ' ').slice(0, 60).trim();
        return {
          ...rest,
          bowl: cleanBowl,
          bowl_color: cleanBowl ? (rest.bowl_color ?? '') : '',
        };
      });
    const cleanSteps: StepItem[] = steps
      .filter((s) => s.text.trim().length > 0)
      .map(({ _key: _ignored, ...rest }) => rest);
    // Strip bowl refs BEFORE filtering so a step containing only "(Bowl A)" never submits empty text
    const cleanCookbookSteps: StepItem[] =
      hadInitialCookbookSteps || cookbookChanged
        ? cookbookSteps
            .map(({ _key: _ignored, ...rest }) => ({
              ...rest,
              text: stripStepBowlRefs(rest.text).trim(),
            }))
            .filter((s) => s.text.length > 0)
        : [];

    // Ensure non-empty fallback for `steps` when authoring purely in Cookbook mode without AI sync
    const effectiveSteps =
      cleanSteps.length > 0
        ? cleanSteps
        : cleanCookbookSteps.map((s) => ({ ...s, id: '' }));

    const modeContentChanged = cookbookChanged || miseChanged;
    const bothViewsPresent =
      hadInitialCookbookSteps &&
      hadInitialMiseSteps &&
      cleanCookbookSteps.length > 0 &&
      cleanSteps.length > 0;
    const shouldAutoSync =
      Boolean(onSyncModes) &&
      syncOtherMode &&
      !editedBothModes &&
      (modeContentChanged || ingredientsChanged || !bothViewsPresent) &&
      (authoritativeMode === 'cookbook'
        ? cleanCookbookSteps.length > 0
        : effectiveSteps.length > 0);

    let modeSyncStale: ModeSyncStale = initialData.mode_sync_stale ?? '';
    if (editedBothModes) {
      modeSyncStale = '';
    } else if (!shouldAutoSync && modeContentChanged) {
      if (authoritativeMode === 'cookbook') {
        modeSyncStale = cleanSteps.length > 0 || cleanPrep.length > 0 ? 'mise_en_place' : '';
      } else {
        modeSyncStale = cleanCookbookSteps.length > 0 ? 'cookbook' : '';
      }
    } else if (!shouldAutoSync && ingredientsChanged && bothViewsPresent) {
      modeSyncStale = authoritativeMode === 'cookbook' ? 'mise_en_place' : 'cookbook';
    }

    let finalData: RecipeData = {
      title: title.trim(),
      description: description.trim(),
      servings: servings.trim(),
      prep_time_minutes: prepTime.trim() ? Math.max(0, parseInt(prepTime, 10) || 0) : null,
      cook_time_minutes: cookTime.trim() ? Math.max(0, parseInt(cookTime, 10) || 0) : null,
      tags: tagsText
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
      ingredients: cleanIngredients,
      prep_tasks: cleanPrep,
      steps: effectiveSteps,
      cookbook_steps: cleanCookbookSteps,
      mode_sync_stale: modeSyncStale,
    };

    if (shouldAutoSync && onSyncModes) {
      syncAbortRef.current?.abort();
      const controller = new AbortController();
      syncAbortRef.current = controller;
      setSyncingModes(true);
      try {
        finalData = await onSyncModes(finalData, authoritativeMode, controller.signal);
        if (controller.signal.aborted || !mountedRef.current) return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (mountedRef.current) {
          setError(
            `${
              err instanceof Error ? err.message : 'Failed to sync other mode with AI.'
            } Uncheck AI sync below to save your edits without syncing.`
          );
        }
        return;
      } finally {
        if (syncAbortRef.current === controller && mountedRef.current) {
          setSyncingModes(false);
        }
      }
    }

    try {
      await onSubmit({ data: finalData, label: label.trim(), changeSummary: changeSummary.trim() });
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : 'Failed to save recipe.');
      }
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {showVersionFields && (
        <div className="grid gap-4 rounded-2xl border border-[#C8553D]/25 bg-[#FDF1EE]/60 p-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="editor-version-label"
              className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
            >
              Version Label (optional)
            </label>
            <input
              id="editor-version-label"
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. More garlic & chili oil"
              className="mt-1 w-full rounded-lg border border-[#E5DDD2] bg-white px-3 py-2 text-sm focus:border-[#C8553D] focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="editor-change-summary"
              className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
            >
              What changed &amp; why?
            </label>
            <input
              id="editor-change-summary"
              type="text"
              value={changeSummary}
              onChange={(e) => setChangeSummary(e.target.value)}
              placeholder="e.g. Doubled garlic based on v1 note, simmered 10m longer"
              className="mt-1 w-full rounded-lg border border-[#E5DDD2] bg-white px-3 py-2 text-sm focus:border-[#C8553D] focus:outline-none"
            />
          </div>
        </div>
      )}

      {/* Metadata */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label
            htmlFor="editor-title"
            className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
          >
            Title
          </label>
          <input
            id="editor-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Spicy Chili Garlic Noodles"
            className="mt-1 w-full rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2.5 text-base font-medium focus:border-[#C8553D] focus:outline-none"
            required
          />
        </div>

        <div className="sm:col-span-2">
          <label
            htmlFor="editor-description"
            className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
          >
            Short Description
          </label>
          <textarea
            id="editor-description"
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Quick weeknight noodles with aromatic chili oil..."
            className="mt-1 w-full rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2 text-sm focus:border-[#C8553D] focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-3 gap-3 sm:col-span-2">
          <div>
            <label
              htmlFor="editor-servings"
              className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
            >
              Servings
            </label>
            <input
              id="editor-servings"
              type="text"
              value={servings}
              onChange={(e) => setServings(e.target.value)}
              placeholder="2-4"
              className="mt-1 w-full rounded-xl border border-[#E5DDD2] bg-white px-3 py-2 text-sm focus:border-[#C8553D] focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="editor-prep-time"
              className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
            >
              Prep (min)
            </label>
            <input
              id="editor-prep-time"
              type="number"
              min={0}
              value={prepTime}
              onChange={(e) => setPrepTime(e.target.value)}
              placeholder="15"
              className="mt-1 w-full rounded-xl border border-[#E5DDD2] bg-white px-3 py-2 text-sm focus:border-[#C8553D] focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="editor-cook-time"
              className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
            >
              Cook (min)
            </label>
            <input
              id="editor-cook-time"
              type="number"
              min={0}
              value={cookTime}
              onChange={(e) => setCookTime(e.target.value)}
              placeholder="20"
              className="mt-1 w-full rounded-xl border border-[#E5DDD2] bg-white px-3 py-2 text-sm focus:border-[#C8553D] focus:outline-none"
            />
          </div>
        </div>

        <div className="sm:col-span-2">
          <label
            htmlFor="editor-tags"
            className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
          >
            Tags (comma separated)
          </label>
          <input
            id="editor-tags"
            type="text"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder="noodles, spicy, weeknight"
            className="mt-1 w-full rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2 text-sm focus:border-[#C8553D] focus:outline-none"
          />
        </div>
      </div>

      {/* Ingredients */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-lg font-semibold text-[#1F1B18]">Ingredients</h3>
          <button
            type="button"
            onClick={() =>
              setIngredients((prev) => [
                ...prev,
                { id: '', item: '', amount: '', unit: '', notes: '', group: '', _key: nextKey('ing') },
              ])
            }
            className="inline-flex items-center gap-1 rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1 text-xs font-medium text-[#1F1B18] hover:bg-[#F2ECE3]"
          >
            <Plus className="h-3.5 w-3.5" /> Add Ingredient
          </button>
        </div>

        <div className="space-y-2">
          {ingredients.map((ing) => (
            <div
              key={ing._key}
              className="grid grid-cols-12 gap-2 rounded-xl border border-[#E5DDD2] bg-white p-2.5"
            >
              <input
                type="text"
                aria-label="Amount"
                value={ing.amount}
                onChange={(e) => updateIngredient(ing._key, { amount: e.target.value })}
                placeholder="Amt"
                className="col-span-3 rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-2.5 py-1.5 text-sm focus:border-[#C8553D] focus:outline-none sm:col-span-2"
              />
              <input
                type="text"
                aria-label="Unit"
                value={ing.unit}
                onChange={(e) => updateIngredient(ing._key, { unit: e.target.value })}
                placeholder="Unit"
                className="col-span-3 rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-2.5 py-1.5 text-sm focus:border-[#C8553D] focus:outline-none sm:col-span-2"
              />
              <input
                type="text"
                aria-label="Ingredient name"
                value={ing.item}
                onChange={(e) => updateIngredient(ing._key, { item: e.target.value })}
                placeholder="Ingredient name"
                className="col-span-6 rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1.5 text-sm font-medium focus:border-[#C8553D] focus:outline-none sm:col-span-3"
              />
              <input
                type="text"
                aria-label="Prep notes"
                value={ing.notes}
                onChange={(e) => updateIngredient(ing._key, { notes: e.target.value })}
                placeholder="Prep note (minced...)"
                className="col-span-6 rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-2.5 py-1.5 text-sm focus:border-[#C8553D] focus:outline-none sm:col-span-2"
              />
              <input
                type="text"
                aria-label="Ingredient group"
                value={ing.group}
                onChange={(e) => updateIngredient(ing._key, { group: e.target.value })}
                placeholder="Group"
                className="col-span-4 rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-2.5 py-1.5 text-sm focus:border-[#C8553D] focus:outline-none sm:col-span-2"
              />
              <button
                type="button"
                onClick={() => setIngredients((prev) => prev.filter((i) => i._key !== ing._key))}
                className="col-span-2 flex items-center justify-center rounded-lg text-[#6B6056] hover:bg-rose-50 hover:text-rose-700 sm:col-span-1"
                title="Remove ingredient"
                aria-label={`Remove ${ing.item || 'ingredient'}`}
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Editing Mode Switcher (edit one mode cleanly; AI keeps the other in sync by default) */}
      <div className="space-y-4 rounded-2xl border border-[#E5DDD2] bg-[#FAF7F2]/70 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex rounded-xl border border-[#E5DDD2] bg-white p-1">
            <button
              type="button"
              aria-pressed={editMode === 'cookbook'}
              onClick={() => setEditMode('cookbook')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                editMode === 'cookbook'
                  ? 'bg-[#C8553D] text-white shadow-xs'
                  : 'text-[#6B6056] hover:text-[#1F1B18]'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              Cookbook Prose
            </button>
            <button
              type="button"
              aria-pressed={editMode === 'mise_en_place'}
              onClick={() => setEditMode('mise_en_place')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                editMode === 'mise_en_place'
                  ? 'bg-[#3D6B56] text-white shadow-xs'
                  : 'text-[#6B6056] hover:text-[#1F1B18]'
              }`}
            >
              <ListChecks className="h-3.5 w-3.5" />
              Prepare &amp; Bowls
            </button>
          </div>
          <p className="text-xs text-[#6B6056]">
            {editMode === 'cookbook'
              ? 'Edit flowing cookbook steps — no bowl tags needed.'
              : 'Edit prep bowls and bowl-annotated cooking steps.'}
          </p>
        </div>

        {editMode === 'cookbook' ? (
          <div className="space-y-2.5">
            {!hadInitialCookbookSteps && hadInitialMiseSteps && !cookbookChanged && (
              <p className="rounded-xl border border-[#3D6B56]/25 bg-[#EFF5F2]/70 px-3 py-2 text-xs text-[#2E5443]">
                No Cookbook Prose steps saved yet. Leave this blank and save with AI sync enabled to
                generate them from your existing Prepare &amp; Bowls steps, or write your own below.
              </p>
            )}
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-semibold text-[#1F1B18]">
                Cookbook Method
              </h3>
              <button
                type="button"
                onClick={() =>
                  setCookbookSteps((prev) => [
                    ...prev,
                    { id: '', text: '', timer_minutes: null, _key: nextKey('cstep') },
                  ])
                }
                className="inline-flex items-center gap-1 rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1 text-xs font-medium text-[#1F1B18] hover:bg-[#F2ECE3]"
              >
                <Plus className="h-3.5 w-3.5" /> Add Step
              </button>
            </div>

            <div className="space-y-2">
              {cookbookSteps.map((step, idx) => (
                <div
                  key={step._key}
                  className="flex items-start gap-2.5 rounded-xl border border-[#E5DDD2] bg-white p-3"
                >
                  <span className="mt-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#F2ECE3] font-mono text-xs font-semibold text-[#1F1B18]">
                    {idx + 1}
                  </span>
                  <div className="flex-1 space-y-2">
                    <textarea
                      rows={2}
                      aria-label={`Cookbook step ${idx + 1}`}
                      value={step.text}
                      onChange={(e) => updateCookbookStep(step._key, { text: e.target.value })}
                      placeholder="Write this step in natural cookbook prose (including marinating, chopping, or prep done while simmering)..."
                      className="w-full rounded-lg border border-[#E5DDD2] px-3 py-1.5 text-sm focus:border-[#C8553D] focus:outline-none"
                    />
                    <div className="flex items-center gap-2 text-xs text-[#6B6056]">
                      <span>Timer (optional min):</span>
                      <input
                        type="number"
                        min={0}
                        aria-label={`Cookbook step ${idx + 1} timer in minutes`}
                        value={step.timer_minutes ?? ''}
                        onChange={(e) =>
                          updateCookbookStep(step._key, {
                            timer_minutes: e.target.value
                              ? Math.max(0, parseInt(e.target.value, 10) || 0)
                              : null,
                          })
                        }
                        placeholder="—"
                        className="w-20 rounded-md border border-[#E5DDD2] bg-[#FAF7F2] px-2 py-1 text-xs focus:border-[#C8553D] focus:outline-none"
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setCookbookSteps((prev) => prev.filter((s) => s._key !== step._key))
                    }
                    className="mt-1 rounded-lg p-1.5 text-[#6B6056] hover:bg-rose-50 hover:text-rose-700"
                    title="Remove step"
                    aria-label={`Remove cookbook step ${idx + 1}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Prepare First (Prep Bowls) */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-display text-lg font-semibold text-[#1F1B18]">
                    Prepare First (Prep Bowls)
                  </h3>
                  <p className="text-xs text-[#6B6056]">
                    Chopping, measuring, marinating, and preheating steps to finish before cooking.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setPrepTasks((prev) => [
                      ...prev,
                      {
                        id: '',
                        text: '',
                        ingredient_ids: [],
                        bowl: '',
                        bowl_color: '',
                        _key: nextKey('prep'),
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-[#3D6B56]/30 bg-[#EFF5F2] px-2.5 py-1 text-xs font-medium text-[#2E5443] hover:bg-[#E2EDE8]"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Prep Task
                </button>
              </div>

              <datalist id={bowlSuggestionsId}>
                {bowlNameSuggestions.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>

              {prepTasks.length === 0 ? (
                <p className="rounded-xl border border-dashed border-[#E5DDD2] bg-white px-4 py-3 text-xs text-[#6B6056]">
                  No explicit prep tasks yet — you can add them here or generate color-coded prep
                  bowls with AI inside the recipe.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {prepTasks.map((task, idx) => {
                    const hasBowl = Boolean(task.bowl?.trim());
                    const activeTheme =
                      hasBowl && task.bowl_color ? getBowlTheme(task.bowl_color) : null;
                    return (
                      <div
                        key={task._key}
                        className={`space-y-2 rounded-xl border bg-white p-3 ${
                          activeTheme ? activeTheme.cardBorder : 'border-[#E5DDD2]'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-xs ${
                              activeTheme
                                ? `${activeTheme.headerBg} ${activeTheme.headerText}`
                                : 'bg-[#EFF5F2] text-[#3D6B56]'
                            }`}
                          >
                            {idx + 1}
                          </span>
                          <input
                            type="text"
                            aria-label={`Prep task ${idx + 1}`}
                            value={task.text}
                            onChange={(e) => updatePrepTask(task._key, { text: e.target.value })}
                            placeholder="e.g. Finely mince 4 cloves of garlic and measure spices"
                            className="min-w-0 flex-1 rounded-lg border border-[#E5DDD2] px-3 py-1.5 text-sm focus:border-[#3D6B56] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setPrepTasks((prev) => prev.filter((p) => p._key !== task._key))
                            }
                            className="rounded-lg p-1.5 text-[#6B6056] hover:bg-rose-50 hover:text-rose-700"
                            title="Remove prep task"
                            aria-label={`Remove prep task ${idx + 1}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pl-8">
                          <input
                            type="text"
                            list={bowlSuggestionsId}
                            maxLength={60}
                            aria-label={`Prep bowl for task ${idx + 1}`}
                            value={task.bowl ?? ''}
                            onChange={(e) => updatePrepTask(task._key, { bowl: e.target.value })}
                            placeholder="Prep bowl (e.g. Onion & Carrot, Whole Spices...)"
                            className="min-w-[160px] flex-1 rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-2.5 py-1 text-xs focus:border-[#3D6B56] focus:bg-white focus:outline-none sm:max-w-xs"
                          />
                          <div
                            role="group"
                            aria-label={`Bowl color for prep task ${idx + 1}`}
                            className="flex items-center gap-1"
                          >
                            {BOWL_COLOR_ORDER.map((colorId) => {
                              const swatchTheme = BOWL_THEMES[colorId];
                              const selected = hasBowl && task.bowl_color === colorId;
                              return (
                                <button
                                  key={colorId}
                                  type="button"
                                  disabled={!hasBowl}
                                  aria-label={`${swatchTheme.label} bowl color`}
                                  aria-pressed={selected}
                                  title={
                                    hasBowl
                                      ? swatchTheme.label
                                      : 'Enter a bowl name to pick a color'
                                  }
                                  onClick={() =>
                                    updatePrepTask(task._key, {
                                      bowl_color: (selected ? '' : colorId) as PrepBowlColor,
                                    })
                                  }
                                  className={`flex h-5 w-5 items-center justify-center rounded-full transition ${
                                    selected
                                      ? 'ring-2 ring-[#1F1B18] ring-offset-1'
                                      : hasBowl
                                      ? 'opacity-70 hover:opacity-100'
                                      : 'cursor-not-allowed opacity-30'
                                  }`}
                                >
                                  <span
                                    className={`h-3.5 w-3.5 rounded-full ${swatchTheme.swatch}`}
                                  />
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

            {/* Method Steps (Prepare & Bowls) */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-lg font-semibold text-[#1F1B18]">Method Steps</h3>
                <button
                  type="button"
                  onClick={() =>
                    setSteps((prev) => [
                      ...prev,
                      { id: '', text: '', timer_minutes: null, _key: nextKey('step') },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1 text-xs font-medium text-[#1F1B18] hover:bg-[#F2ECE3]"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Step
                </button>
              </div>

              <div className="space-y-2">
                {steps.map((step, idx) => (
                  <div
                    key={step._key}
                    className="flex items-start gap-2.5 rounded-xl border border-[#E5DDD2] bg-white p-3"
                  >
                    <span className="mt-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#F2ECE3] font-mono text-xs font-semibold text-[#1F1B18]">
                      {idx + 1}
                    </span>
                    <div className="flex-1 space-y-2">
                      <textarea
                        rows={2}
                        aria-label={`Step ${idx + 1}`}
                        value={step.text}
                        onChange={(e) => updateStep(step._key, { text: e.target.value })}
                        placeholder="Describe this cooking step (e.g. Add the whole spices (Bowl B) and sizzle 30 seconds)..."
                        className="w-full rounded-lg border border-[#E5DDD2] px-3 py-1.5 text-sm focus:border-[#C8553D] focus:outline-none"
                      />
                      <div className="flex items-center gap-2 text-xs text-[#6B6056]">
                        <span>Timer (optional min):</span>
                        <input
                          type="number"
                          min={0}
                          aria-label={`Step ${idx + 1} timer in minutes`}
                          value={step.timer_minutes ?? ''}
                          onChange={(e) =>
                            updateStep(step._key, {
                              timer_minutes: e.target.value
                                ? Math.max(0, parseInt(e.target.value, 10) || 0)
                                : null,
                            })
                          }
                          placeholder="—"
                          className="w-20 rounded-md border border-[#E5DDD2] bg-[#FAF7F2] px-2 py-1 text-xs focus:border-[#C8553D] focus:outline-none"
                        />
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSteps((prev) => prev.filter((s) => s._key !== step._key))}
                      className="mt-1 rounded-lg p-1.5 text-[#6B6056] hover:bg-rose-50 hover:text-rose-700"
                      title="Remove step"
                      aria-label={`Remove step ${idx + 1}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E5DDD2] pt-4">
        <div className="min-w-0 flex-1">
          {onSyncModes &&
            (editedBothModes ? (
              <p className="text-xs text-[#6B6056]">
                Both views edited manually — saving both as written.
              </p>
            ) : (
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[#1F1B18]">
                <input
                  type="checkbox"
                  checked={syncOtherMode}
                  onChange={(e) => setSyncOtherMode(e.target.checked)}
                  disabled={submitting || syncingModes}
                  className="h-4 w-4 rounded border-[#C8BEB0] accent-[#3D6B56]"
                />
                <span className="inline-flex items-center gap-1">
                  <Sparkles className="h-3.5 w-3.5 text-[#3D6B56]" />
                  Keep{' '}
                  <strong>
                    {authoritativeMode === 'cookbook' ? 'Prepare & Bowls' : 'Cookbook Prose'}
                  </strong>{' '}
                  in sync with AI on save
                </span>
              </label>
            ))}
        </div>
        <div className="flex items-center gap-3">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              disabled={submitting || syncingModes}
              className="rounded-xl border border-[#E5DDD2] bg-white px-4 py-2 text-sm font-medium text-[#1F1B18] hover:bg-[#F2ECE3] disabled:opacity-50"
            >
              Cancel
            </button>
          )}
          <button
            type="submit"
            disabled={submitting || syncingModes}
            className="inline-flex items-center gap-2 rounded-xl bg-[#C8553D] px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#A9422D] disabled:opacity-50"
          >
            {syncingModes && <Loader2 className="h-4 w-4 animate-spin" />}
            {syncingModes ? 'Syncing & verifying...' : submitting ? 'Saving...' : submitLabel}
          </button>
        </div>
      </div>
    </form>
  );
}
