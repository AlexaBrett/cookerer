import { describe, expect, it } from 'vitest';
import type { RecipeData } from '../src/types/recipe';
import {
  buildCleanedParts,
  createInitialSnaps,
  parseOptionalMinutes,
  parseOptionalStepTimer,
  resolveAuthoritativeMode,
  resolveModeSyncPlan,
  toDefaultFormValues,
} from '../src/components/editor/recipeEditorHelpers';

function makeBaseRecipe(): RecipeData {
  return {
    title: 'Garlic Noodles',
    description: 'Fast weeknight bowl',
    servings: '2',
    prep_time_minutes: 10,
    cook_time_minutes: 15,
    tags: ['noodles', 'quick'],
    ingredients: [
      { id: 'ing_1', item: 'noodles', amount: '200', unit: 'g', notes: '', group: '' },
      { id: 'ing_2', item: 'garlic', amount: '4', unit: 'cloves', notes: 'minced', group: '' },
    ],
    prep_tasks: [
      { id: 'prep_1', text: 'Mince garlic', ingredient_ids: ['ing_2'], bowl: 'Garlic', bowl_color: 'amber' },
    ],
    steps: [{ id: 'step_1', text: 'Sizzle garlic (Bowl A) in oil.', timer_minutes: 2 }],
    cookbook_steps: [{ id: 'cstep_1', text: 'Mince garlic and sizzle in oil.', timer_minutes: 2 }],
    mode_sync_stale: '',
  };
}

describe('recipeEditorHelpers', () => {
  it('buildCleanedParts strips blank rows, removes bowl refs from cookbook steps, and tracks dirty state', () => {
    const initial = makeBaseRecipe();
    const snaps = createInitialSnaps(initial);
    const values = toDefaultFormValues(initial);

    const unchanged = buildCleanedParts(values, initial, true, snaps);
    expect(unchanged.snapshot.isDirty).toBe(false);
    expect(unchanged.cookbookChanged).toBe(false);
    expect(unchanged.miseChanged).toBe(false);

    const editedValues = {
      ...values,
      ingredients: [...values.ingredients, { id: '', item: '   ', amount: '', unit: '', notes: '', group: '' }],
      cookbookSteps: [{ id: 'cstep_1', text: 'Mince garlic (Bowl A) and sizzle gently.', timer_minutes: 3 }],
    };
    const changed = buildCleanedParts(editedValues, initial, true, snaps);
    expect(changed.snapshot.isDirty).toBe(true);
    expect(changed.ingredientsChanged).toBe(false);
    expect(changed.cookbookChanged).toBe(true);
    expect(changed.miseChanged).toBe(false);
    expect(changed.cleanCookbookSteps[0].text).toBe('Mince garlic and sizzle gently.');
  });

  it('resolveAuthoritativeMode picks the edited view and falls back to mise_en_place when cookbook is absent', () => {
    expect(resolveAuthoritativeMode(true, false, true, true, 'mise_en_place')).toBe('cookbook');
    expect(resolveAuthoritativeMode(false, true, true, true, 'cookbook')).toBe('mise_en_place');
    expect(resolveAuthoritativeMode(false, false, false, true, 'cookbook')).toBe('mise_en_place');
    expect(resolveAuthoritativeMode(true, true, true, true, 'cookbook')).toBe('cookbook');
  });

  it('resolveModeSyncPlan sets auto-sync or stale markers accurately across edit combinations', () => {
    const initial = makeBaseRecipe();
    const snaps = createInitialSnaps(initial);
    const baseValues = toDefaultFormValues(initial);

    const cookbookEdited = buildCleanedParts(
      { ...baseValues, cookbookSteps: [{ id: 'cstep_1', text: 'New cookbook prose.', timer_minutes: 2 }] },
      initial,
      true,
      snaps
    );
    const planAuto = resolveModeSyncPlan({
      cleaned: cookbookEdited,
      initialStale: '',
      hadInitialCookbookSteps: true,
      hadInitialMiseSteps: true,
      editMode: 'cookbook',
      hasSyncHandler: true,
      syncOtherMode: true,
    });
    expect(planAuto.authoritativeMode).toBe('cookbook');
    expect(planAuto.shouldAutoSync).toBe(true);
    expect(planAuto.modeSyncStale).toBe('');

    const planManual = resolveModeSyncPlan({
      cleaned: cookbookEdited,
      initialStale: '',
      hadInitialCookbookSteps: true,
      hadInitialMiseSteps: true,
      editMode: 'cookbook',
      hasSyncHandler: true,
      syncOtherMode: false,
    });
    expect(planManual.shouldAutoSync).toBe(false);
    expect(planManual.modeSyncStale).toBe('mise_en_place');

    const bothEdited = buildCleanedParts(
      {
        ...baseValues,
        steps: [{ id: 'step_1', text: 'Updated mise step (Bowl A).', timer_minutes: 2 }],
        cookbookSteps: [{ id: 'cstep_1', text: 'Updated cookbook step.', timer_minutes: 2 }],
      },
      initial,
      true,
      snaps
    );
    const planBoth = resolveModeSyncPlan({
      cleaned: bothEdited,
      initialStale: 'cookbook',
      hadInitialCookbookSteps: true,
      hadInitialMiseSteps: true,
      editMode: 'cookbook',
      hasSyncHandler: true,
      syncOtherMode: true,
    });
    expect(planBoth.shouldAutoSync).toBe(false);
    expect(planBoth.modeSyncStale).toBe('');
  });

  it('parseOptionalStepTimer and parseOptionalMinutes handle 0, blank, negatives, clamp, and rounding', () => {
    expect(parseOptionalStepTimer('')).toBeNull();
    expect(parseOptionalStepTimer(null)).toBeNull();
    expect(parseOptionalStepTimer('0')).toBeNull();
    expect(parseOptionalStepTimer(0)).toBeNull();
    expect(parseOptionalStepTimer('-5')).toBeNull();
    expect(parseOptionalStepTimer('2.6')).toBe(3);
    expect(parseOptionalStepTimer('0.4')).toBe(1);
    expect(parseOptionalStepTimer('2000')).toBe(1440);

    expect(parseOptionalMinutes('')).toBeNull();
    expect(parseOptionalMinutes('0')).toBe(0);
    expect(Object.is(parseOptionalMinutes('-0'), 0)).toBe(true);
    expect(parseOptionalMinutes('12.5')).toBe(13);
    expect(parseOptionalMinutes('-2')).toBeNull();

    const initial = { ...makeBaseRecipe(), steps: [{ id: 'step_1', text: 'Sizzle garlic (Bowl A) in oil.', timer_minutes: 0 }] };
    expect(toDefaultFormValues(initial).steps[0].timer_minutes).toBeNull();

    const base = makeBaseRecipe();
    const snaps = createInitialSnaps(base);
    const values = toDefaultFormValues(base);
    const cleaned = buildCleanedParts(
      {
        ...values,
        steps: [{ id: 'step_1', text: 'Sizzle garlic (Bowl A) in oil.', timer_minutes: 0 }],
        cookbookSteps: [{ id: 'cstep_1', text: 'Mince garlic and sizzle in oil.', timer_minutes: 2.6 }],
      },
      base,
      true,
      snaps
    );
    expect(cleaned.cleanSteps[0].timer_minutes).toBeNull();
    expect(cleaned.cleanCookbookSteps[0].timer_minutes).toBe(3);
  });
});
