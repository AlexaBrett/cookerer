import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCleanedParts,
  createInitialSnaps,
  parseOptionalMinutes,
  parseOptionalStepTimer,
  resolveAuthoritativeMode,
  resolveModeSyncPlan,
  toDefaultFormValues,
} from '../src/components/editor/recipeEditorHelpers.ts';

function makeBaseRecipe() {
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

test('buildCleanedParts strips blank rows, removes bowl refs from cookbook steps, and tracks dirty state', () => {
  const initial = makeBaseRecipe();
  const snaps = createInitialSnaps(initial);
  const values = toDefaultFormValues(initial);

  const unchanged = buildCleanedParts(values, initial, true, snaps);
  assert.equal(unchanged.snapshot.isDirty, false);
  assert.equal(unchanged.cookbookChanged, false);
  assert.equal(unchanged.miseChanged, false);

  const editedValues = {
    ...values,
    ingredients: [...values.ingredients, { id: '', item: '   ', amount: '', unit: '', notes: '', group: '' }],
    cookbookSteps: [{ id: 'cstep_1', text: 'Mince garlic (Bowl A) and sizzle gently.', timer_minutes: 3 }],
  };
  const changed = buildCleanedParts(editedValues, initial, true, snaps);
  assert.equal(changed.snapshot.isDirty, true);
  assert.equal(changed.ingredientsChanged, false);
  assert.equal(changed.cookbookChanged, true);
  assert.equal(changed.miseChanged, false);
  assert.equal(changed.cleanCookbookSteps[0].text, 'Mince garlic and sizzle gently.');
});

test('resolveAuthoritativeMode picks the edited view and falls back to mise_en_place when cookbook is absent', () => {
  assert.equal(resolveAuthoritativeMode(true, false, true, true, 'mise_en_place'), 'cookbook');
  assert.equal(resolveAuthoritativeMode(false, true, true, true, 'cookbook'), 'mise_en_place');
  assert.equal(resolveAuthoritativeMode(false, false, false, true, 'cookbook'), 'mise_en_place');
  assert.equal(resolveAuthoritativeMode(true, true, true, true, 'cookbook'), 'cookbook');
});

test('resolveModeSyncPlan sets auto-sync or stale markers accurately across edit combinations', () => {
  const initial = makeBaseRecipe();
  const snaps = createInitialSnaps(initial);
  const baseValues = toDefaultFormValues(initial);

  // 1. Cookbook edited with AI sync enabled -> auto-sync from cookbook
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
  assert.equal(planAuto.authoritativeMode, 'cookbook');
  assert.equal(planAuto.shouldAutoSync, true);
  assert.equal(planAuto.modeSyncStale, '');

  // 2. Cookbook edited with AI sync OFF -> marks mise_en_place stale
  const planManual = resolveModeSyncPlan({
    cleaned: cookbookEdited,
    initialStale: '',
    hadInitialCookbookSteps: true,
    hadInitialMiseSteps: true,
    editMode: 'cookbook',
    hasSyncHandler: true,
    syncOtherMode: false,
  });
  assert.equal(planManual.shouldAutoSync, false);
  assert.equal(planManual.modeSyncStale, 'mise_en_place');

  // 3. Both modes manually edited -> disables auto-sync and clears stale marker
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
  assert.equal(planBoth.shouldAutoSync, false);
  assert.equal(planBoth.modeSyncStale, '');
});

test('parseOptionalStepTimer and parseOptionalMinutes handle 0, blank, negatives, clamp, and rounding', () => {
  assert.equal(parseOptionalStepTimer(''), null);
  assert.equal(parseOptionalStepTimer(null), null);
  assert.equal(parseOptionalStepTimer('0'), null);
  assert.equal(parseOptionalStepTimer(0), null);
  assert.equal(parseOptionalStepTimer('-5'), null);
  assert.equal(parseOptionalStepTimer('2.6'), 3);
  assert.equal(parseOptionalStepTimer('0.4'), 1);
  assert.equal(parseOptionalStepTimer('2000'), 1440);

  assert.equal(parseOptionalMinutes(''), null);
  assert.equal(parseOptionalMinutes('0'), 0);
  assert.equal(Object.is(parseOptionalMinutes('-0'), 0), true);
  assert.equal(parseOptionalMinutes('12.5'), 13);
  assert.equal(parseOptionalMinutes('-2'), null);

  const initial = { ...makeBaseRecipe(), steps: [{ id: 'step_1', text: 'Sizzle garlic (Bowl A) in oil.', timer_minutes: 0 }] };
  const defaults = toDefaultFormValues(initial);
  assert.equal(defaults.steps[0].timer_minutes, null);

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
  assert.equal(cleaned.cleanSteps[0].timer_minutes, null);
  assert.equal(cleaned.cleanCookbookSteps[0].timer_minutes, 3);
});
