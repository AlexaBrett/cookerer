import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampScaleFactor,
  formatScaleFactor,
  isScaled,
  scaleIngredientItem,
  scaleInlineMeasurements,
  scalePrepTaskText,
  scaleRecipeData,
  scaleServingsText,
  stepTargetServings,
} from '../src/utils/recipeScaler.ts';

test('isScaled, clampScaleFactor, formatScaleFactor, and stepTargetServings behave cleanly', () => {
  assert.equal(isScaled(1), false);
  assert.equal(isScaled(1.00001), false);
  assert.equal(isScaled(2), true);
  assert.equal(isScaled(0.5), true);
  assert.equal(isScaled(0), false);
  assert.equal(isScaled(NaN), false);

  assert.equal(clampScaleFactor(0.01), 0.1);
  assert.equal(clampScaleFactor(99), 20);
  assert.equal(clampScaleFactor(1.5), 1.5);
  assert.equal(clampScaleFactor(-3), 1);

  assert.equal(formatScaleFactor(2), '2×');
  assert.equal(formatScaleFactor(0.5), '0.5×');
  assert.equal(formatScaleFactor(1.5), '1.5×');

  assert.equal(stepTargetServings(4, 1, 0.4, 80), 5);
  assert.equal(stepTargetServings(4, -1, 0.4, 80), 3);
  assert.equal(stepTargetServings(1, -1, 0.4, 80), 0.5);
  assert.equal(stepTargetServings(0.5, 1, 0.4, 80), 1);
  assert.equal(stepTargetServings(0.5, -1, 0.4, 80), 0.4);
});

test('scaleServingsText scales plain numbers, ranges, and pluralization cleanly', () => {
  assert.equal(scaleServingsText('4 servings', 1), '4 servings');
  assert.equal(scaleServingsText('4 servings', 2), '8 servings');
  assert.equal(scaleServingsText('4 servings', 0.25), '1 serving');
  assert.equal(scaleServingsText('1 serving', 3), '3 servings');
  assert.equal(scaleServingsText('4-6 servings', 2), '8–12 servings');
  assert.equal(scaleServingsText('4 to 6 portions', 0.5), '2 to 3 portions');
  assert.equal(scaleServingsText('Makes 12 cookies', 1.5), 'Makes 18 cookies');
  assert.equal(scaleServingsText('', 2), '');
});

test('scaleInlineMeasurements scales culinary quantities while preserving times, temps, dimensions, and rates', () => {
  assert.equal(
    scaleInlineMeasurements(
      'Stir in 200 ml single cream and 30 g unsalted butter, and simmer gently for another 3–5 minutes.',
      2
    ),
    'Stir in 400 ml single cream and 60 g unsalted butter, and simmer gently for another 3–5 minutes.'
  );

  assert.equal(
    scaleInlineMeasurements(
      'Bake at 180°C (350°F) in a 20 cm tin for 25 minutes; cut into 2 cm cubes.',
      2
    ),
    'Bake at 180°C (350°F) in a 20 cm tin for 25 minutes; cut into 2 cm cubes.'
  );

  assert.equal(
    scaleInlineMeasurements('Bring 1 litre vegetable stock or 1 L water to a boil.', 2),
    'Bring 2 litres vegetable stock or 2 L water to a boil.'
  );

  assert.equal(
    scaleInlineMeasurements('Add 2 cups flour and 1-2 tbsp olive oil.', 0.5),
    'Add 1 cup flour and 1/2–1 tbsp olive oil.'
  );

  // Reference rates and hyphenated equipment dimensions must not be scaled
  assert.equal(
    scaleInlineMeasurements('Use 1 tsp salt per 500g flour in a 2-cup measuring jug.', 2),
    'Use 2 tsp salt per 500g flour in a 2-cup measuring jug.'
  );

  // Lowercase standalone "l" is not treated as litre
  assert.equal(scaleInlineMeasurements('Step 1 l test', 2), 'Step 1 l test');
});

test('scalePrepTaskText scales both explicit measurements and linked count-based ingredients', () => {
  const ingredients = [
    { id: 'i1', item: 'small onion', amount: '1', unit: '', notes: 'about 80g, peeled', group: '' },
    { id: 'i2', item: 'garlic', amount: '1', unit: 'clove', notes: 'peeled and crushed', group: '' },
    { id: 'i3', item: 'fresh squid', amount: '500', unit: 'g', notes: '', group: '' },
    { id: 'i4', item: 'eggs', amount: '2', unit: '', notes: '', group: '' },
  ];

  assert.equal(
    scalePrepTaskText(
      { id: 'p1', text: 'Peel and finely chop 1 small onion (about 80g).', ingredient_ids: ['i1'] },
      ingredients,
      2
    ),
    'Peel and finely chop 2 small onion (about 160g).'
  );

  assert.equal(
    scalePrepTaskText(
      { id: 'p2', text: 'Peel and crush 1 clove garlic.', ingredient_ids: ['i2'] },
      ingredients,
      2
    ),
    'Peel and crush 2 cloves garlic.'
  );

  assert.equal(
    scalePrepTaskText(
      { id: 'p3', text: 'Clean 500g fresh squid and cut into rings.', ingredient_ids: ['i3'] },
      ingredients,
      0.5
    ),
    'Clean 250g fresh squid and cut into rings.'
  );

  // Guard against scaling per-item phrases like "at a time"
  assert.equal(
    scalePrepTaskText(
      { id: 'p4', text: 'Crack 2 eggs at a time into a bowl.', ingredient_ids: ['i4'] },
      ingredients,
      2
    ),
    'Crack 2 eggs at a time into a bowl.'
  );
});

test('scaleIngredientItem and scaleRecipeData preserve structure, IDs, and timers without mutating base data', () => {
  const baseRecipe = {
    title: 'Squid Risotto',
    description: 'Creamy Adriatic risotto',
    servings: '4 servings',
    prep_time_minutes: 15,
    cook_time_minutes: 30,
    tags: ['seafood'],
    ingredients: [
      { id: 'i1', item: 'risotto rice', amount: '300', unit: 'g', notes: '', group: '' },
      { id: 'i2', item: 'hot vegetable stock', amount: '1', unit: 'litre', notes: 'or hot water', group: '' },
      { id: 'i3', item: 'sea salt', amount: '', unit: '', notes: 'to taste', group: '' },
      { id: 'i4', item: 'small onion', amount: '1', unit: '', notes: 'about 80g, finely chopped', group: '' },
    ],
    prep_tasks: [
      { id: 'p1', text: 'Weigh 300g risotto rice.', ingredient_ids: ['i1'], bowl: 'Rice', bowl_color: 'teal' },
      { id: 'p2', text: 'Bring 1 litre vegetable stock to a boil.', ingredient_ids: ['i2'], bowl: 'Stock', bowl_color: 'indigo' },
    ],
    steps: [
      { id: 's1', text: 'Add 100 ml dry white wine and cook for 2 minutes.', timer_minutes: 2 },
    ],
    cookbook_steps: [
      { id: 'cs1', text: 'Deglaze with 100 ml dry white wine for 2 minutes.', timer_minutes: 2 },
    ],
  };

  // Unscaled returns exact same reference
  assert.equal(scaleRecipeData(baseRecipe, 1), baseRecipe);

  const doubled = scaleRecipeData(baseRecipe, 2);
  assert.equal(doubled.servings, '8 servings');
  assert.equal(doubled.prep_time_minutes, 15);
  assert.equal(doubled.cook_time_minutes, 30);

  assert.equal(doubled.ingredients[0].id, 'i1');
  assert.equal(doubled.ingredients[0].amount, '600');
  assert.equal(doubled.ingredients[0].unit, 'g');
  assert.equal(doubled.ingredients[1].amount, '2');
  assert.equal(doubled.ingredients[1].unit, 'litres');
  assert.equal(doubled.ingredients[2].amount, '');
  assert.equal(doubled.ingredients[2].notes, 'to taste');
  assert.equal(doubled.ingredients[3].amount, '2');
  assert.equal(doubled.ingredients[3].notes, 'about 160g, finely chopped');

  assert.equal(doubled.prep_tasks[0].text, 'Weigh 600g risotto rice.');
  assert.equal(doubled.prep_tasks[1].text, 'Bring 2 litres vegetable stock to a boil.');
  assert.equal(doubled.steps[0].text, 'Add 200 ml dry white wine and cook for 2 minutes.');
  assert.equal(doubled.steps[0].timer_minutes, 2);
  assert.equal(doubled.cookbook_steps?.[0].text, 'Deglaze with 200 ml dry white wine for 2 minutes.');

  // Base recipe must remain completely unmutated
  assert.equal(baseRecipe.servings, '4 servings');
  assert.equal(baseRecipe.ingredients[0].amount, '300');
  assert.equal(baseRecipe.ingredients[1].unit, 'litre');

  // Halving plural unit singularizes cleanly
  const halvedCup = scaleIngredientItem(
    { id: 'i5', item: 'flour', amount: '2', unit: 'cups', notes: '', group: '' },
    0.5
  );
  assert.equal(halvedCup.amount, '1');
  assert.equal(halvedCup.unit, 'cup');
});
