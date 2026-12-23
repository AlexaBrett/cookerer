import { describe, expect, it } from 'vitest';
import type { PrepTaskItem } from '../src/types/recipe';
import {
  buildPrepAsYouGoPlan,
  computeSyncedIngredientChecks,
  groupPrepTasksByBowl,
  resolveTaskIngredientLinks,
} from '../src/utils/prepBowls';

const SQUID_RISOTTO_INGREDIENTS = [
  { id: 'ing_squid', amount: '500', unit: 'g', item: 'fresh squid', notes: 'cleaned and cut into small pieces or rings', group: '' },
  { id: 'ing_onion', amount: '1', unit: '', item: 'small onion', notes: 'about 80g, peeled and finely chopped', group: '' },
  { id: 'ing_garlic', amount: '1', unit: 'clove', item: 'garlic', notes: 'peeled and crushed', group: '' },
  { id: 'ing_oil', amount: '4', unit: 'Tbsp', item: 'extra virgin olive oil', notes: '', group: '' },
  { id: 'ing_puree', amount: '1', unit: 'Tbsp', item: 'tomato purée', notes: '', group: '' },
  { id: 'ing_rice', amount: '300', unit: 'g', item: 'risotto rice', notes: 'Vialone Nano, Arborio, or Carnaroli', group: '' },
  { id: 'ing_parsley', amount: '8', unit: 'g', item: 'fresh flat-leaf parsley', notes: 'finely chopped', group: '' },
  { id: 'ing_stock', amount: '1', unit: 'litre', item: 'hot vegetable stock', notes: 'or hot water', group: '' },
  { id: 'ing_salt', amount: '', unit: '', item: 'sea salt', notes: 'to taste', group: '' },
  { id: 'ing_pepper', amount: '', unit: '', item: 'ground black pepper', notes: 'to taste', group: '' },
];

const SQUID_RISOTTO_TASKS: PrepTaskItem[] = [
  { id: 'prep_a', text: 'Peel and finely chop 1 small onion (about 80g).', ingredient_ids: [], bowl: 'Chopped Onion', bowl_color: 'terracotta' },
  { id: 'prep_b', text: 'Peel and crush 1 clove garlic.', ingredient_ids: [], bowl: 'Crushed Garlic', bowl_color: 'amber' },
  { id: 'prep_c', text: 'Clean 500g fresh squid (keeping tentacles) and cut into small pieces or rings.', ingredient_ids: [], bowl: 'Prepared Squid', bowl_color: 'sage' },
  { id: 'prep_d', text: 'Weigh 300g risotto rice.', ingredient_ids: [], bowl: 'Risotto Rice', bowl_color: 'teal' },
  { id: 'prep_e', text: 'Measure 1 Tbsp tomato purée.', ingredient_ids: [], bowl: 'Tomato Purée', bowl_color: 'sky' },
  { id: 'prep_f', text: 'Bring 1 litre vegetable stock or water to a boil and keep hot.', ingredient_ids: [], bowl: 'Hot Stock', bowl_color: 'indigo' },
  { id: 'prep_g', text: 'Finely chop 8g parsley for the risotto and garnish.', ingredient_ids: [], bowl: 'Chopped Parsley', bowl_color: 'plum' },
];

describe('prepBowls', () => {
  it('resolveTaskIngredientLinks falls back cleanly on recipes without ingredient_ids', () => {
    const { taskToIngredientIds } = resolveTaskIngredientLinks(SQUID_RISOTTO_TASKS, SQUID_RISOTTO_INGREDIENTS);
    expect(taskToIngredientIds.get('prep_a')).toEqual(['ing_onion']);
    expect(taskToIngredientIds.get('prep_b')).toEqual(['ing_garlic']);
    expect(taskToIngredientIds.get('prep_c')).toEqual(['ing_squid']);
    expect(taskToIngredientIds.get('prep_d')).toEqual(['ing_rice']);
    expect(taskToIngredientIds.get('prep_e')).toEqual(['ing_puree']);
    expect(taskToIngredientIds.get('prep_f')).toEqual(['ing_stock']);
    expect(taskToIngredientIds.get('prep_g')).toEqual(['ing_parsley']);

    const grouped = groupPrepTasksByBowl(SQUID_RISOTTO_TASKS, SQUID_RISOTTO_INGREDIENTS);
    expect(grouped.ingredientBowls.get('ing_onion')?.[0]?.bowlLetter).toBe('A');
    expect(grouped.ingredientBowls.get('ing_puree')?.[0]?.bowlLetter).toBe('E');
    expect(grouped.ingredientBowls.get('ing_oil')).toBeUndefined();
    expect(grouped.ingredientBowls.get('ing_salt')).toBeUndefined();
  });

  it('resolveTaskIngredientLinks trusts valid explicit ingredient_ids and handles shared bowls without cross-matching', () => {
    const ingredients = [
      { id: 'ing_onion', amount: '2', unit: '', item: 'large onions', notes: '', group: '' },
      { id: 'ing_carrot', amount: '1', unit: '', item: 'small carrot', notes: '', group: '' },
      { id: 'ing_rice', amount: '300', unit: 'g', item: 'risotto rice (Arborio)', notes: '', group: '' },
    ];
    const tasks: PrepTaskItem[] = [
      { id: 'p1', text: 'Dice 2 onions', ingredient_ids: [], bowl: 'Onion & Carrot', bowl_color: 'sage' },
      { id: 'p2', text: 'Grate carrot', ingredient_ids: [], bowl: 'Onion & Carrot', bowl_color: 'sage' },
      { id: 'p3', text: 'Weigh rice and rinse onions', ingredient_ids: ['ing_rice', 'ing_stale'], bowl: 'Rice', bowl_color: 'teal' },
    ];
    const { taskToIngredientIds } = resolveTaskIngredientLinks(tasks, ingredients);
    expect(taskToIngredientIds.get('p1')).toEqual(['ing_onion']);
    expect(taskToIngredientIds.get('p2')).toEqual(['ing_carrot']);
    expect(taskToIngredientIds.get('p3')).toEqual(['ing_rice']);
  });

  it('computeSyncedIngredientChecks auto-ticks and auto-unticks 1:1, split-task, and bowl-level checks', () => {
    const ingredients = [
      { id: 'ing_onion', amount: '1', unit: '', item: 'onion', notes: '', group: '' },
      { id: 'ing_garlic', amount: '6', unit: 'cloves', item: 'garlic', notes: '', group: '' },
      { id: 'ing_carrot', amount: '1', unit: '', item: 'carrot', notes: '', group: '' },
      { id: 'ing_oil', amount: '2', unit: 'tbsp', item: 'olive oil', notes: '', group: '' },
    ];
    const tasks: PrepTaskItem[] = [
      { id: 't_onion', text: 'Dice onion', ingredient_ids: ['ing_onion'], bowl: 'Aromatics', bowl_color: 'terracotta' },
      { id: 't_carrot', text: 'Grate carrot', ingredient_ids: ['ing_carrot'], bowl: 'Aromatics', bowl_color: 'terracotta' },
      { id: 't_garlic_1', text: 'Mince 2 cloves garlic for marinade', ingredient_ids: ['ing_garlic'], bowl: 'Marinade', bowl_color: 'amber' },
      { id: 't_garlic_2', text: 'Mince 4 cloves garlic for sauce', ingredient_ids: ['ing_garlic'], bowl: 'Sauce Garlic', bowl_color: 'sage' },
    ];
    const { taskToIngredientIds, ingredientToTaskIds } = resolveTaskIngredientLinks(tasks, ingredients);

    let prep: Record<string, boolean> = { t_onion: true };
    let ing = computeSyncedIngredientChecks(prep, { ing_oil: true }, ['t_onion'], taskToIngredientIds, ingredientToTaskIds);
    expect(ing).toEqual({ ing_oil: true, ing_onion: true });

    prep = { t_onion: false };
    ing = computeSyncedIngredientChecks(prep, ing, ['t_onion'], taskToIngredientIds, ingredientToTaskIds);
    expect(ing).toEqual({ ing_oil: true, ing_onion: false });

    prep = { t_garlic_1: true };
    ing = computeSyncedIngredientChecks(prep, {}, ['t_garlic_1'], taskToIngredientIds, ingredientToTaskIds);
    expect(ing).toEqual({});

    ing = computeSyncedIngredientChecks(prep, { ing_garlic: true }, ['t_garlic_1'], taskToIngredientIds, ingredientToTaskIds);
    expect(ing).toEqual({ ing_garlic: true });

    prep = { t_garlic_1: true, t_garlic_2: true };
    ing = computeSyncedIngredientChecks(prep, {}, ['t_garlic_2'], taskToIngredientIds, ingredientToTaskIds);
    expect(ing).toEqual({ ing_garlic: true });

    prep = { t_garlic_1: true, t_garlic_2: false };
    ing = computeSyncedIngredientChecks(prep, ing, ['t_garlic_2'], taskToIngredientIds, ingredientToTaskIds);
    expect(ing).toEqual({ ing_garlic: false });

    prep = { t_onion: true, t_carrot: true };
    ing = computeSyncedIngredientChecks(prep, {}, ['t_onion', 't_carrot'], taskToIngredientIds, ingredientToTaskIds);
    expect(ing).toEqual({ ing_onion: true, ing_carrot: true });

    prep = { t_onion: false, t_carrot: false };
    ing = computeSyncedIngredientChecks(prep, ing, ['t_onion', 't_carrot'], taskToIngredientIds, ingredientToTaskIds);
    expect(ing).toEqual({ ing_onion: false, ing_carrot: false });
  });

  it('resolveTaskIngredientLinks handles compound subsumption, distinguishing modifiers, unicode, and malformed task IDs', () => {
    const ingredients = [
      { id: 'ing_garlic', amount: '2', unit: 'cloves', item: 'garlic', notes: '', group: '' },
      { id: 'ing_garlic_pwd', amount: '1', unit: 'tsp', item: 'garlic powder', notes: '', group: '' },
      { id: 'ing_hot_sauce', amount: '1', unit: 'tbsp', item: 'hot sauce', notes: '', group: '' },
      { id: 'ing_soy_sauce', amount: '2', unit: 'tbsp', item: 'soy sauce', notes: '', group: '' },
      { id: 'ing_curry_leaves', amount: '10', unit: '', item: 'curry leaves', notes: '', group: '' },
      { id: 'ing_curry_pwd', amount: '1', unit: 'tbsp', item: 'curry powder', notes: '', group: '' },
      { id: 'ing_chili', amount: '2', unit: '', item: 'red chilli', notes: '', group: '' },
      { id: 'ing_egg_fr', amount: '2', unit: '', item: 'œuf', notes: '', group: '' },
      { id: 'ing_negi', amount: '1', unit: '', item: '葱', notes: '', group: '' },
      { id: 'ing_goma', amount: '1', unit: '大さじ', item: 'ごま', notes: '', group: '' },
      { id: 'ing_noise', amount: '', unit: '', item: '1', notes: '', group: '' },
    ];
    const tasks: PrepTaskItem[] = [
      { id: 't1', text: 'Measure 1 tsp garlic powder', ingredient_ids: [], bowl: 'Spices', bowl_color: 'terracotta' },
      { id: 't2', text: 'Whisk 2 tbsp soy sauce for the sauce', ingredient_ids: [], bowl: 'Sauce', bowl_color: 'amber' },
      { id: 't3', text: 'Measure 1 tbsp curry powder', ingredient_ids: [], bowl: 'Spices', bowl_color: 'terracotta' },
      { id: 't4', text: 'Slice 2 red chillies', ingredient_ids: [], bowl: 'Chilli', bowl_color: 'rose' },
      { id: 't5', text: 'Battre 2 œufs', ingredient_ids: [], bowl: 'Oeufs', bowl_color: 'sky' },
      { id: 't6', text: '葱を小口切りにしてごまを振る', ingredient_ids: [], bowl: '薬味', bowl_color: 'sage' },
      { id: '', text: 'Ignored empty-id garlic task', ingredient_ids: ['ing_garlic'], bowl: '', bowl_color: '' },
    ];

    const { taskToIngredientIds, ingredientToTaskIds } = resolveTaskIngredientLinks(tasks, ingredients);
    expect(taskToIngredientIds.get('t1')).toEqual(['ing_garlic_pwd']);
    expect(taskToIngredientIds.get('t2')).toEqual(['ing_soy_sauce']);
    expect(taskToIngredientIds.get('t3')).toEqual(['ing_curry_pwd']);
    expect(taskToIngredientIds.get('t4')).toEqual(['ing_chili']);
    expect(taskToIngredientIds.get('t5')).toEqual(['ing_egg_fr']);
    expect(taskToIngredientIds.get('t6')).toEqual(['ing_negi', 'ing_goma']);
    expect(taskToIngredientIds.has('')).toBe(false);
    expect(ingredientToTaskIds.get('ing_garlic')).toBeUndefined();
  });

  it('buildPrepAsYouGoPlan forces >=30 min tasks and shared-bowl siblings upfront matching backend prep_planner', () => {
    const steps = [
      { id: 's1', text: 'Simmer broth gently.', timer_minutes: 45 },
      { id: 's2', text: 'Stir in (Bowl A) and finish with (Bowl B).', timer_minutes: 5 },
    ];
    const tasks: PrepTaskItem[] = [
      {
        id: 'p_long',
        text: 'Press tofu firmly under a weight',
        ingredient_ids: [],
        bowl: 'Tofu & Sauce',
        bowl_color: 'terracotta',
        estimated_minutes: 30,
        jit_placement: 'during_step',
        jit_step_id: 's1',
      },
      {
        id: 'p_sibling',
        text: 'Whisk soy glaze',
        ingredient_ids: [],
        bowl: 'Tofu & Sauce',
        bowl_color: 'terracotta',
        estimated_minutes: 2,
        jit_placement: 'during_step',
        jit_step_id: 's1',
      },
      {
        id: 'p_quick',
        text: 'Slice scallions for garnish',
        ingredient_ids: [],
        bowl: 'Garnish',
        bowl_color: 'sage',
        estimated_minutes: 2,
        jit_placement: 'during_step',
        jit_step_id: 's1',
      },
    ];
    const plan = buildPrepAsYouGoPlan(tasks, steps);
    expect(plan.upfrontTasks.map((t) => t.id)).toEqual(['p_long', 'p_sibling']);
    expect((plan.duringStepTasks.get('s1')?.tasks ?? []).map((t) => t.id)).toEqual(['p_quick']);
  });
});
