import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeSyncedIngredientChecks,
  groupPrepTasksByBowl,
  resolveTaskIngredientLinks,
} from '../src/utils/prepBowls.ts';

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

const SQUID_RISOTTO_TASKS = [
  { id: 'prep_a', text: 'Peel and finely chop 1 small onion (about 80g).', ingredient_ids: [], bowl: 'Chopped Onion', bowl_color: 'terracotta' },
  { id: 'prep_b', text: 'Peel and crush 1 clove garlic.', ingredient_ids: [], bowl: 'Crushed Garlic', bowl_color: 'amber' },
  { id: 'prep_c', text: 'Clean 500g fresh squid (keeping tentacles) and cut into small pieces or rings.', ingredient_ids: [], bowl: 'Prepared Squid', bowl_color: 'sage' },
  { id: 'prep_d', text: 'Weigh 300g risotto rice.', ingredient_ids: [], bowl: 'Risotto Rice', bowl_color: 'teal' },
  { id: 'prep_e', text: 'Measure 1 Tbsp tomato purée.', ingredient_ids: [], bowl: 'Tomato Purée', bowl_color: 'sky' },
  { id: 'prep_f', text: 'Bring 1 litre vegetable stock or water to a boil and keep hot.', ingredient_ids: [], bowl: 'Hot Stock', bowl_color: 'indigo' },
  { id: 'prep_g', text: 'Finely chop 8g parsley for the risotto and garnish.', ingredient_ids: [], bowl: 'Chopped Parsley', bowl_color: 'plum' },
];

test('resolveTaskIngredientLinks falls back cleanly on recipes without ingredient_ids', () => {
  const { taskToIngredientIds } = resolveTaskIngredientLinks(SQUID_RISOTTO_TASKS, SQUID_RISOTTO_INGREDIENTS);
  assert.deepEqual(taskToIngredientIds.get('prep_a'), ['ing_onion']);
  assert.deepEqual(taskToIngredientIds.get('prep_b'), ['ing_garlic']);
  assert.deepEqual(taskToIngredientIds.get('prep_c'), ['ing_squid']);
  assert.deepEqual(taskToIngredientIds.get('prep_d'), ['ing_rice']);
  assert.deepEqual(taskToIngredientIds.get('prep_e'), ['ing_puree']);
  assert.deepEqual(taskToIngredientIds.get('prep_f'), ['ing_stock']);
  assert.deepEqual(taskToIngredientIds.get('prep_g'), ['ing_parsley']);

  // Bowl pills are also populated via fallback when ingredients are provided
  const grouped = groupPrepTasksByBowl(SQUID_RISOTTO_TASKS, SQUID_RISOTTO_INGREDIENTS);
  assert.equal(grouped.ingredientBowls.get('ing_onion')?.[0]?.bowlLetter, 'A');
  assert.equal(grouped.ingredientBowls.get('ing_puree')?.[0]?.bowlLetter, 'E');
  assert.equal(grouped.ingredientBowls.get('ing_oil'), undefined);
  assert.equal(grouped.ingredientBowls.get('ing_salt'), undefined);
});

test('resolveTaskIngredientLinks trusts valid explicit ingredient_ids and handles shared bowls without cross-matching', () => {
  const ingredients = [
    { id: 'ing_onion', amount: '2', unit: '', item: 'large onions', notes: '', group: '' },
    { id: 'ing_carrot', amount: '1', unit: '', item: 'small carrot', notes: '', group: '' },
    { id: 'ing_rice', amount: '300', unit: 'g', item: 'risotto rice (Arborio)', notes: '', group: '' },
  ];
  const tasks = [
    { id: 'p1', text: 'Dice 2 onions', ingredient_ids: [], bowl: 'Onion & Carrot', bowl_color: 'sage' },
    { id: 'p2', text: 'Grate carrot', ingredient_ids: [], bowl: 'Onion & Carrot', bowl_color: 'sage' },
    { id: 'p3', text: 'Weigh rice and rinse onions', ingredient_ids: ['ing_rice', 'ing_stale'], bowl: 'Rice', bowl_color: 'teal' },
  ];
  const { taskToIngredientIds } = resolveTaskIngredientLinks(tasks, ingredients);
  assert.deepEqual(taskToIngredientIds.get('p1'), ['ing_onion']);
  assert.deepEqual(taskToIngredientIds.get('p2'), ['ing_carrot']);
  // Explicit valid ingredient_ids take precedence and stale IDs are pruned
  assert.deepEqual(taskToIngredientIds.get('p3'), ['ing_rice']);
});

test('computeSyncedIngredientChecks auto-ticks and auto-unticks 1:1, split-task, and bowl-level checks', () => {
  const ingredients = [
    { id: 'ing_onion', amount: '1', unit: '', item: 'onion', notes: '', group: '' },
    { id: 'ing_garlic', amount: '6', unit: 'cloves', item: 'garlic', notes: '', group: '' },
    { id: 'ing_carrot', amount: '1', unit: '', item: 'carrot', notes: '', group: '' },
    { id: 'ing_oil', amount: '2', unit: 'tbsp', item: 'olive oil', notes: '', group: '' },
  ];
  const tasks = [
    { id: 't_onion', text: 'Dice onion', ingredient_ids: ['ing_onion'], bowl: 'Aromatics', bowl_color: 'terracotta' },
    { id: 't_carrot', text: 'Grate carrot', ingredient_ids: ['ing_carrot'], bowl: 'Aromatics', bowl_color: 'terracotta' },
    { id: 't_garlic_1', text: 'Mince 2 cloves garlic for marinade', ingredient_ids: ['ing_garlic'], bowl: 'Marinade', bowl_color: 'amber' },
    { id: 't_garlic_2', text: 'Mince 4 cloves garlic for sauce', ingredient_ids: ['ing_garlic'], bowl: 'Sauce Garlic', bowl_color: 'sage' },
  ];
  const { taskToIngredientIds, ingredientToTaskIds } = resolveTaskIngredientLinks(tasks, ingredients);

  // 1:1 task check auto-ticks ingredient without touching unrelated ingredients
  let prep = { t_onion: true };
  let ing = computeSyncedIngredientChecks(prep, { ing_oil: true }, ['t_onion'], taskToIngredientIds, ingredientToTaskIds);
  assert.deepEqual(ing, { ing_oil: true, ing_onion: true });

  // Unchecking 1:1 task auto-unticks linked ingredient
  prep = { t_onion: false };
  ing = computeSyncedIngredientChecks(prep, ing, ['t_onion'], taskToIngredientIds, ingredientToTaskIds);
  assert.deepEqual(ing, { ing_oil: true, ing_onion: false });

  // Split ingredient: checking only 1 of 2 tasks does not tick it yet
  prep = { t_garlic_1: true };
  ing = computeSyncedIngredientChecks(prep, {}, ['t_garlic_1'], taskToIngredientIds, ingredientToTaskIds);
  assert.deepEqual(ing, {});

  // Split ingredient manually pre-checked is NOT unchecked when checking 1 of 2 tasks
  ing = computeSyncedIngredientChecks(prep, { ing_garlic: true }, ['t_garlic_1'], taskToIngredientIds, ingredientToTaskIds);
  assert.deepEqual(ing, { ing_garlic: true });

  // Checking the remaining split task auto-ticks the shared ingredient
  prep = { t_garlic_1: true, t_garlic_2: true };
  ing = computeSyncedIngredientChecks(prep, {}, ['t_garlic_2'], taskToIngredientIds, ingredientToTaskIds);
  assert.deepEqual(ing, { ing_garlic: true });

  // Unchecking either split task auto-unticks the shared ingredient
  prep = { t_garlic_1: true, t_garlic_2: false };
  ing = computeSyncedIngredientChecks(prep, ing, ['t_garlic_2'], taskToIngredientIds, ingredientToTaskIds);
  assert.deepEqual(ing, { ing_garlic: false });

  // Checking / unchecking a whole bowl ticks / unticks all ingredients in that bowl
  prep = { t_onion: true, t_carrot: true };
  ing = computeSyncedIngredientChecks(prep, {}, ['t_onion', 't_carrot'], taskToIngredientIds, ingredientToTaskIds);
  assert.deepEqual(ing, { ing_onion: true, ing_carrot: true });

  prep = { t_onion: false, t_carrot: false };
  ing = computeSyncedIngredientChecks(prep, ing, ['t_onion', 't_carrot'], taskToIngredientIds, ingredientToTaskIds);
  assert.deepEqual(ing, { ing_onion: false, ing_carrot: false });
});

test('resolveTaskIngredientLinks handles compound subsumption, distinguishing modifiers, unicode, and malformed task IDs', () => {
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
  const tasks = [
    { id: 't1', text: 'Measure 1 tsp garlic powder', ingredient_ids: [], bowl: 'Spices', bowl_color: 'terracotta' },
    { id: 't2', text: 'Whisk 2 tbsp soy sauce for the sauce', ingredient_ids: [], bowl: 'Sauce', bowl_color: 'amber' },
    { id: 't3', text: 'Measure 1 tbsp curry powder', ingredient_ids: [], bowl: 'Spices', bowl_color: 'terracotta' },
    { id: 't4', text: 'Slice 2 red chillies', ingredient_ids: [], bowl: 'Chilli', bowl_color: 'rose' },
    { id: 't5', text: 'Battre 2 œufs', ingredient_ids: [], bowl: 'Oeufs', bowl_color: 'sky' },
    { id: 't6', text: '葱を小口切りにしてごまを振る', ingredient_ids: [], bowl: '薬味', bowl_color: 'sage' },
    { id: '', text: 'Ignored empty-id garlic task', ingredient_ids: ['ing_garlic'], bowl: '', bowl_color: '' },
  ];

  const { taskToIngredientIds, ingredientToTaskIds } = resolveTaskIngredientLinks(tasks, ingredients);
  // Specificity subsumption: garlic powder suppresses bare garlic
  assert.deepEqual(taskToIngredientIds.get('t1'), ['ing_garlic_pwd']);
  // Distinguishing modifiers preserved: hot sauce does not match soy sauce, curry leaves does not match curry powder
  assert.deepEqual(taskToIngredientIds.get('t2'), ['ing_soy_sauce']);
  assert.deepEqual(taskToIngredientIds.get('t3'), ['ing_curry_pwd']);
  // Culinary plural + Unicode (French œuf, Japanese 葱)
  assert.deepEqual(taskToIngredientIds.get('t4'), ['ing_chili']);
  assert.deepEqual(taskToIngredientIds.get('t5'), ['ing_egg_fr']);
  assert.deepEqual(taskToIngredientIds.get('t6'), ['ing_negi', 'ing_goma']);
  // Empty task ID skipped so ing_garlic isn't blocked by ""
  assert.equal(taskToIngredientIds.has(''), false);
  assert.equal(ingredientToTaskIds.get('ing_garlic'), undefined);
});
