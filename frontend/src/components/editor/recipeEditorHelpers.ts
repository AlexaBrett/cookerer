import type { IngredientItem, ModeSyncStale, PrepTaskItem, RecipeData, RecipeEditMode, StepItem } from '../../types/recipe';
import { stripStepBowlRefs } from '../../utils/prepBowls.ts';

export interface RecipeEditorFormValues {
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

export interface EditorInitialSnaps {
  ingredients: string;
  prep: string;
  steps: string;
  cookbook: string;
}

const serializeIngredients = (list: IngredientItem[]) =>
  JSON.stringify(list.filter((i) => i.item.trim()).map((i) => [i.item.trim(), i.amount.trim(), i.unit.trim(), i.notes.trim(), i.group.trim()]));

const serializePrep = (list: PrepTaskItem[]) =>
  JSON.stringify(list.filter((p) => p.text.trim()).map((p) => [p.text.trim(), (p.bowl ?? '').trim().replace(/\s+/g, ' '), (p.bowl ?? '').trim() ? p.bowl_color ?? '' : '']));

const serializeSteps = (list: StepItem[], stripBowls = false) =>
  JSON.stringify(
    list
      .map((s) => ({
        text: stripBowls ? stripStepBowlRefs(s.text).trim() : s.text.trim(),
        timer: parseOptionalStepTimer(s.timer_minutes),
      }))
      .filter((s) => s.text)
  );

export function createInitialSnaps(data: RecipeData): EditorInitialSnaps {
  return {
    ingredients: serializeIngredients(data.ingredients),
    prep: serializePrep(data.prep_tasks),
    steps: serializeSteps(data.steps),
    cookbook: serializeSteps(data.cookbook_steps ?? [], true),
  };
}

export function toDefaultFormValues(initialData: RecipeData, initialLabel = '', initialChangeSummary = ''): RecipeEditorFormValues {
  return {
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
      ? initialData.steps.map((s) => ({ ...s, timer_minutes: parseOptionalStepTimer(s.timer_minutes) }))
      : [{ id: '', text: '', timer_minutes: null }],
    cookbookSteps: initialData.cookbook_steps?.length
      ? initialData.cookbook_steps.map((s) => ({ ...s, timer_minutes: parseOptionalStepTimer(s.timer_minutes) }))
      : [{ id: '', text: '', timer_minutes: null }],
  };
}

export function parseOptionalMinutes(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num) || 0;
}

export function parseOptionalStepTimer(raw: unknown): number | null {
  if (raw === '' || raw == null) return null;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.min(1440, Math.max(1, Math.round(num)));
}

function isMetadataChanged(
  initialData: RecipeData,
  fields: { title: string; description: string; servings: string; parsedPrep: number | null; parsedCook: number | null; cleanTags: string[] }
): boolean {
  return (
    fields.title.trim() !== initialData.title.trim() ||
    fields.description.trim() !== initialData.description.trim() ||
    fields.servings.trim() !== initialData.servings.trim() ||
    fields.parsedPrep !== initialData.prep_time_minutes ||
    fields.parsedCook !== initialData.cook_time_minutes ||
    JSON.stringify(fields.cleanTags) !== JSON.stringify(initialData.tags)
  );
}

export function buildCleanedParts(
  values: RecipeEditorFormValues,
  initialData: RecipeData,
  hadInitialCookbookSteps: boolean,
  initialSnaps: EditorInitialSnaps
) {
  const { title = '', description = '', servings = '', prepTime = '', cookTime = '', tagsText = '', label = '', changeSummary = '' } = values;
  const ingredients = values.ingredients ?? [];
  const prepTasks = values.prepTasks ?? [];
  const steps = values.steps ?? [];
  const cookbookSteps = values.cookbookSteps ?? [];

  const ingredientsChanged = serializeIngredients(ingredients) !== initialSnaps.ingredients;
  const miseChanged = serializePrep(prepTasks) !== initialSnaps.prep || serializeSteps(steps) !== initialSnaps.steps;
  const cookbookChanged = serializeSteps(cookbookSteps, true) !== initialSnaps.cookbook;

  const cleanIngredients = ingredients.filter((i) => i.item.trim());
  const cleanPrep: PrepTaskItem[] = prepTasks.filter((p) => p.text.trim()).map((rest) => {
    const cleanBowl = (rest.bowl ?? '').trim().replace(/\s+/g, ' ').slice(0, 60).trim();
    return { ...rest, bowl: cleanBowl, bowl_color: cleanBowl ? (rest.bowl_color ?? '') : '' };
  });
  const cleanSteps = steps
    .filter((s) => s.text.trim())
    .map((s) => ({ ...s, timer_minutes: parseOptionalStepTimer(s.timer_minutes) }));
  const cleanCookbookSteps: StepItem[] = hadInitialCookbookSteps || cookbookChanged
    ? cookbookSteps
      .map((rest) => ({
        ...rest,
        text: stripStepBowlRefs(rest.text).trim(),
        timer_minutes: parseOptionalStepTimer(rest.timer_minutes),
      }))
      .filter((s) => s.text)
    : [];
  const effectiveSteps = cleanSteps.length > 0 ? cleanSteps : cleanCookbookSteps.map((s) => ({ ...s, id: '' }));

  const parsedPrep = parseOptionalMinutes(prepTime);
  const parsedCook = parseOptionalMinutes(cookTime);
  const cleanTags = Array.from(new Set(tagsText.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean)));
  const metadataChanged = isMetadataChanged(initialData, { title, description, servings, parsedPrep, parsedCook, cleanTags });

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

export const EDITOR_FIELD_CLS = 'rounded-lg border border-border-warm text-ink focus:border-terracotta focus-ring disabled:cursor-not-allowed disabled:bg-[var(--mantine-color-disabled)] disabled:text-[var(--mantine-color-disabled-color)]';

export function resolveAuthoritativeMode(
  cookbookChanged: boolean,
  miseChanged: boolean,
  hadInitialCookbookSteps: boolean,
  hadInitialMiseSteps: boolean,
  editMode: RecipeEditMode
): RecipeEditMode {
  if (cookbookChanged && !miseChanged) return 'cookbook';
  if (miseChanged && !cookbookChanged) return 'mise_en_place';
  return !hadInitialCookbookSteps && hadInitialMiseSteps ? 'mise_en_place' : editMode;
}

function computeModeSyncStale(opts: {
  initialStale: ModeSyncStale;
  editedBoth: boolean;
  shouldAutoSync: boolean;
  modeContentChanged: boolean;
  ingredientsChanged: boolean;
  bothViewsPresent: boolean;
  authoritativeMode: RecipeEditMode;
  hasMiseContent: boolean;
  hasCookbookContent: boolean;
}): ModeSyncStale {
  if (opts.editedBoth) return '';
  if (opts.shouldAutoSync) return opts.initialStale;
  if (opts.modeContentChanged) {
    if (opts.authoritativeMode === 'cookbook') return opts.hasMiseContent ? 'mise_en_place' : '';
    return opts.hasCookbookContent ? 'cookbook' : '';
  }
  if (opts.ingredientsChanged && opts.bothViewsPresent) {
    return opts.authoritativeMode === 'cookbook' ? 'mise_en_place' : 'cookbook';
  }
  return opts.initialStale;
}

export function resolveModeSyncPlan(opts: {
  cleaned: ReturnType<typeof buildCleanedParts>;
  initialStale: ModeSyncStale;
  hadInitialCookbookSteps: boolean;
  hadInitialMiseSteps: boolean;
  editMode: RecipeEditMode;
  hasSyncHandler: boolean;
  syncOtherMode: boolean;
}): { authoritativeMode: RecipeEditMode; shouldAutoSync: boolean; modeSyncStale: ModeSyncStale } {
  const { cleaned, initialStale, hadInitialCookbookSteps, hadInitialMiseSteps, editMode, hasSyncHandler, syncOtherMode } = opts;
  const { ingredientsChanged, miseChanged, cookbookChanged, cleanPrep, cleanSteps, cleanCookbookSteps, effectiveSteps } = cleaned;
  const editedBoth = cookbookChanged && miseChanged;
  const authoritativeMode = resolveAuthoritativeMode(cookbookChanged, miseChanged, hadInitialCookbookSteps, hadInitialMiseSteps, editMode);
  const modeContentChanged = cookbookChanged || miseChanged;
  const bothViewsPresent = hadInitialCookbookSteps && hadInitialMiseSteps && cleanCookbookSteps.length > 0 && cleanSteps.length > 0;
  const hasSourceSteps = authoritativeMode === 'cookbook' ? cleanCookbookSteps.length > 0 : effectiveSteps.length > 0;
  const shouldAutoSync = hasSyncHandler && syncOtherMode && !editedBoth && (modeContentChanged || ingredientsChanged || !bothViewsPresent) && hasSourceSteps;

  const modeSyncStale = computeModeSyncStale({
    initialStale,
    editedBoth,
    shouldAutoSync,
    modeContentChanged,
    ingredientsChanged,
    bothViewsPresent,
    authoritativeMode,
    hasMiseContent: cleanSteps.length > 0 || cleanPrep.length > 0,
    hasCookbookContent: cleanCookbookSteps.length > 0,
  });
  return { authoritativeMode, shouldAutoSync, modeSyncStale };
}
