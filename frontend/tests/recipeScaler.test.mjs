import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampScaleFactor,
  extractPrimaryServings,
  formatScaleFactor,
  isScaled,
  parseScaleNumberInput,
  scaleIngredientItem,
  scaleInlineMeasurements,
  scalePrepTaskText,
  scaleRecipeData,
  scaleServingsText,
  stepTargetServings,
} from '../src/utils/recipeScaler.ts';

test('isScaled, clampScaleFactor, formatScaleFactor, parseScaleNumberInput, and stepTargetServings handle edge cases', () => {
  assert.equal(isScaled(1), false);
  assert.equal(isScaled(1.00001), false);
  assert.equal(isScaled(1.01), true);
  assert.equal(isScaled(2), true);
  assert.equal(isScaled(0.5), true);
  assert.equal(isScaled(0), false);
  assert.equal(isScaled(NaN), false);

  assert.equal(clampScaleFactor(0.01), 0.1);
  assert.equal(clampScaleFactor(99), 20);
  assert.equal(clampScaleFactor(1.5), 1.5);
  assert.equal(clampScaleFactor(-3), 1);

  assert.equal(parseScaleNumberInput('.5'), 0.5);
  assert.equal(parseScaleNumberInput('1,200'), 1200);
  assert.equal(parseScaleNumberInput('1,5'), null);
  assert.equal(parseScaleNumberInput('1 1/2'), 1.5);

  assert.equal(formatScaleFactor(2), '2×');
  assert.equal(formatScaleFactor(0.5), '0.5×');
  assert.equal(formatScaleFactor(1.5), '1.5×');
  // Near-1 scaled factors never snap to misleading "1×" and match Python Decimal rounding
  assert.equal(formatScaleFactor(1.01), '1.01×');
  assert.equal(formatScaleFactor(1.005), '1.005×');
  assert.equal(formatScaleFactor(1.0005), '1.001×');
  assert.equal(formatScaleFactor(0.9995), '0.9995×');
  assert.equal(formatScaleFactor(0.9999), '0.9999×');
  assert.equal(formatScaleFactor(NaN), '1×');
  assert.equal(formatScaleFactor(Infinity), '1×');
  assert.equal(formatScaleFactor(0), '1×');
  assert.equal(formatScaleFactor(-2), '1×');

  assert.equal(stepTargetServings(4, 1, 0.4, 80), 5);
  assert.equal(stepTargetServings(4, -1, 0.4, 80), 3);
  assert.equal(stepTargetServings(80, 1, 0.4, 80), 80);
  assert.equal(stepTargetServings(1, -1, 0.4, 80), 0.5);
  assert.equal(stepTargetServings(0.5, 1, 0.4, 80), 1);
  assert.equal(stepTargetServings(0.5, -1, 0.4, 80), 0.4);
  assert.equal(stepTargetServings(0.5, -1, 0.1, 80), 0.25);
  // Float drift around 1 and other integers
  assert.equal(stepTargetServings(49 * (1 / 49), 1, 0.1, 100), 2);
  assert.equal(stepTargetServings(1 + Number.EPSILON, -1, 0.1, 100), 0.5);
  assert.equal(stepTargetServings(3 - 1e-9, 1, 0.1, 100), 4);
  assert.equal(stepTargetServings(NaN, 1, 0.4, 80), 0.4);
});

test('extractPrimaryServings and scaleServingsText stay in lockstep across complex yields and adversarial inputs', () => {
  assert.equal(extractPrimaryServings('4 servings'), 4);
  assert.equal(extractPrimaryServings('4-6 servings'), 4);
  assert.equal(extractPrimaryServings('9-inch pie (8 servings)'), 8);
  assert.equal(extractPrimaryServings('9" pie (8 servings)'), 8);
  assert.equal(extractPrimaryServings('1 1/2 dozen'), 1.5);
  assert.equal(extractPrimaryServings('1/2 loaf'), 0.5);
  assert.equal(extractPrimaryServings('.5 servings'), 0.5);
  assert.equal(extractPrimaryServings('1,200 cookies'), 1200);
  assert.equal(extractPrimaryServings(''), null);

  assert.equal(scaleServingsText('4 servings', 1), '4 servings');
  assert.equal(scaleServingsText('4 servings', 2), '8 servings');
  assert.equal(scaleServingsText('4 Servings', 2), '8 Servings');
  assert.equal(scaleServingsText('4 servings', 0.25), '1 serving');
  assert.equal(scaleServingsText('1 serving', 3), '3 servings');
  assert.equal(scaleServingsText('1 serving', 1.01), '1 serving');
  assert.equal(scaleServingsText('4-6 servings', 2), '8–12 servings');
  assert.equal(scaleServingsText('2-4 servings', 0.25), '0.5–1 serving');
  assert.equal(scaleServingsText('4 to 6 portions', 0.5), '2 to 3 portions');
  assert.equal(scaleServingsText('Makes 12 cookies', 1.5), 'Makes 18 cookies');
  assert.equal(scaleServingsText('', 2), '');

  // Fractions & leading decimals
  assert.equal(scaleServingsText('1 1/2 dozen', 2), '3 dozen');
  assert.equal(scaleServingsText('1/2 loaf', 2), '1 loaf');
  assert.equal(scaleServingsText('.5 servings', 2), '1 serving');

  // Embedded weights, dimensions (incl. × / x / L / fl oz), dash-separated per-item sizes, ordinals, percents
  assert.equal(scaleServingsText('12 muffins (about 60-70g each)', 2), '24 muffins (about 60-70g each)');
  assert.equal(scaleServingsText('1 (8-9 inch) pie', 2), '2 (8-9 inch) pie');
  assert.equal(scaleServingsText('9-inch pie (8 servings)', 2), '9-inch pie (16 servings)');
  assert.equal(scaleServingsText('9" pie (8 servings)', 2), '9" pie (16 servings)');
  assert.equal(scaleServingsText('9×13 pan (12 servings)', 2), '9×13 pan (24 servings)');
  assert.equal(scaleServingsText('8 x 8 inch pan (16 squares)', 2), '8 x 8 inch pan (32 squares)');
  assert.equal(scaleServingsText('2 L (8 servings)', 2), '2 L (16 servings)');
  assert.equal(scaleServingsText('12 fl oz (2 servings)', 2), '12 fl oz (4 servings)');
  assert.equal(scaleServingsText('Serves 4 — 1 cup each', 2), 'Serves 8 — 1 cup each');
  assert.equal(scaleServingsText('Makes 12 - 2 inch cookies', 2), 'Makes 24 - 2 inch cookies');
  assert.equal(scaleServingsText('500 grams (4 servings)', 2), '500 grams (8 servings)');
  assert.equal(scaleServingsText('2nd batch (4 servings)', 2), '2nd batch (8 servings)');
  assert.equal(scaleServingsText('100% whole wheat (4 servings)', 2), '100% whole wheat (8 servings)');
  assert.equal(scaleServingsText('180° (4 servings)', 2), '180° (8 servings)');
  assert.equal(scaleServingsText('1,5 servings', 2), '1,5 servings');

  // Linear-time guard on long pathological input
  const start = performance.now();
  const longInput = '1'.repeat(50000) + 'x';
  assert.equal(scaleServingsText(longInput, 2), longInput);
  assert.ok(performance.now() - start < 50);
});

test('scaleInlineMeasurements handles commas, labels, slash dual-units, ratios, per/every phrases, and unit aliases', () => {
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
    scaleInlineMeasurements('Add 2 cups flour, 1-2 tbsp olive oil, ½ cup water, and .5 cup milk.', 0.5),
    'Add 1 cup flour, 1/2–1 tbsp olive oil, 1/4 cup water, and 1/4 cup milk.'
  );

  // Comma-formatted thousands & European decimals
  assert.equal(scaleInlineMeasurements('Add 1,000 ml water and 1,250 g flour.', 2), 'Add 2000 ml water and 2500 g flour.');
  assert.equal(scaleInlineMeasurements('Add 1,5 L stock.', 2), 'Add 1,5 L stock.');

  // Prose labels & reversed ranges must not fuse into ranges or skip paired extensions
  assert.equal(scaleInlineMeasurements('Bowl 1 — 200 g rice', 2), 'Bowl 1 — 400 g rice');
  assert.equal(scaleInlineMeasurements('Batch 1 — 200 g flour', 2), 'Batch 1 — 400 g flour');
  assert.equal(scaleInlineMeasurements('Layer 1 — 200 g sauce and #1 — 100 g glaze', 2), 'Layer 1 — 400 g sauce and #1 — 200 g glaze');
  assert.equal(scaleInlineMeasurements('Step 1 - 200 g flour', 2), 'Step 1 - 400 g flour');
  assert.equal(scaleInlineMeasurements('Add bowl 1 to 200 ml hot stock', 2), 'Add bowl 1 to 400 ml hot stock');
  assert.equal(scaleInlineMeasurements('Bowl 1 — 200g-300g flour', 2), 'Bowl 1 — 400g-600g flour');
  assert.equal(scaleInlineMeasurements('Bowl 1 — 200g/7oz each', 2), 'Bowl 1 — 200g/7oz each');
  assert.equal(scaleInlineMeasurements('Bowl 1 — 50g/100ml brine', 2), 'Bowl 1 — 50g/100ml brine');
  assert.equal(scaleInlineMeasurements('Divide into 3 — 1 cup portions', 2), 'Divide into 3 — 2 cups portions');

  // Timed "every N minutes" must still scale preceding measurements!
  assert.equal(scaleInlineMeasurements('Add 200 ml stock and stir every 5 minutes.', 2), 'Add 400 ml stock and stir every 5 minutes.');

  // Ratios, parenthetical dual-units, range-on-left & 3-part slash chains, and left-hand blocked units
  assert.equal(scaleInlineMeasurements('Use 1 tsp salt per 500g flour in a 2-cup measuring jug.', 2), 'Use 1 tsp salt per 500g flour in a 2-cup measuring jug.');
  assert.equal(scaleInlineMeasurements('Add 10 g salt per 1 L water.', 2), 'Add 10 g salt per 1 L water.');
  assert.equal(scaleInlineMeasurements('Use 1 tsp salt for every 500 g flour.', 2), 'Use 1 tsp salt for every 500 g flour.');
  assert.equal(scaleInlineMeasurements('Use 10 g salt per .5 kg flour and 10 g salt per fl oz.', 2), 'Use 10 g salt per .5 kg flour and 10 g salt per fl oz.');
  assert.equal(scaleInlineMeasurements('Use 10 g salt per ½ kg flour and 1 tsp vanilla per pound of butter.', 2), 'Use 10 g salt per ½ kg flour and 1 tsp vanilla per pound of butter.');
  assert.equal(scaleInlineMeasurements('Use 10 g salt per 500 g (1 lb) flour.', 2), 'Use 10 g salt per 500 g (1 lb) flour.');
  assert.equal(scaleInlineMeasurements('Use 10 g (2 tsp) salt per 500 g flour.', 2), 'Use 10 g (2 tsp) salt per 500 g flour.');
  assert.equal(scaleInlineMeasurements('Divide into 150 g (5 oz) each.', 2), 'Divide into 150 g (5 oz) each.');
  assert.equal(scaleInlineMeasurements('Bake in a 2 lb (900 g) loaf tin.', 2), 'Bake in a 2 lb (900 g) loaf tin.');
  assert.equal(scaleInlineMeasurements('Add 100-200g/3.5-7oz each and 1 cup/240ml/8 fl oz each.', 2), 'Add 100-200g/3.5-7oz each and 1 cup/240ml/8 fl oz each.');
  assert.equal(scaleInlineMeasurements('Add 1 l / 1000ml stock and 1 l / 50g brine.', 2), 'Add 1 l / 1000ml stock and 1 l / 50g brine.');
  assert.equal(scaleInlineMeasurements('Add 1 cup at a time until absorbed.', 2), 'Add 1 cup at a time until absorbed.');
  assert.equal(scaleInlineMeasurements('Divide into portions of 150 g each, spaced 2 g apart.', 2), 'Divide into portions of 150 g each, spaced 2 g apart.');
  assert.equal(scaleInlineMeasurements('Add 100g to 150g each and 100g to 150g per serving.', 2), 'Add 100g to 150g each and 100g to 150g per serving.');
  assert.equal(scaleInlineMeasurements('Use 50g/100ml brine, 50g / 1 l water, and allow 20g/person.', 2), 'Use 50g/100ml brine, 50g / 1 l water, and allow 20g/person.');
  assert.equal(scaleInlineMeasurements('Add 1000ml / 1 l stock.', 2), 'Add 1000ml / 1 l stock.');
  assert.equal(scaleInlineMeasurements('Grease a 2 lb loaf tin.', 2), 'Grease a 2 lb loaf tin.');

  // Dual-unit slash equivalents & hyphen-joined unit ranges scale both sides cleanly
  assert.equal(scaleInlineMeasurements('Add 200g/7oz flour and 1 cup/240ml water.', 2), 'Add 400g/14oz flour and 2 cups/480ml water.');
  assert.equal(scaleInlineMeasurements('Add 200g-300g flour and 200 g-300 g sugar.', 2), 'Add 400g-600g flour and 400 g-600 g sugar.');

  // Extended unit aliases, fluid ounce inflection, dotted abbreviations, and case guards
  assert.equal(scaleInlineMeasurements('Add 1 pt stock, 1 qt broth, 200 gr flour, 2 tbs oil, 1 tbsp. vinegar.', 2), 'Add 2 pt stock, 2 qt broth, 400 gr flour, 4 tbs oil, 2 tbsp. vinegar.');
  assert.equal(scaleInlineMeasurements('Pour 1 fluid ounce cream and 2 fluid ounces milk.', 2), 'Pour 2 fluid ounces cream and 4 fluid ounces milk.');
  assert.equal(scaleInlineMeasurements('Pour 2 fluid ounces cream.', 0.5), 'Pour 1 fluid ounce cream.');
  assert.equal(scaleInlineMeasurements('Add 2-1/2 to 3-1/2 cups flour.', 0.25), 'Add 5/8 to 7/8 cup flour.');
  assert.equal(scaleInlineMeasurements('Step 1 l test and 5G network.', 2), 'Step 1 l test and 5G network.');
});

test('scalePrepTaskText scales measurements and linked count-based ingredients safely', () => {
  const ingredients = [
    { id: 'i1', item: 'small onion', amount: '1', unit: '', notes: 'about 80g, peeled', group: '' },
    { id: 'i2', item: 'garlic', amount: '1', unit: 'clove', notes: 'peeled and crushed', group: '' },
    { id: 'i3', item: 'fresh squid', amount: '500', unit: 'g', notes: '', group: '' },
    { id: 'i4', item: 'eggs', amount: '2', unit: '', notes: '', group: '' },
    { id: 'i5', item: 'water', amount: '1', unit: 'l', notes: '', group: '' },
    { id: 'i6', item: 'egg', amount: '2', unit: '', notes: '', group: '' },
    { id: 'i7', item: 'garlic', amount: '1-1/2 to 2', unit: 'cloves', notes: '', group: '' },
  ];

  assert.equal(
    scalePrepTaskText(
      { id: 'p1', text: 'Peel and finely chop 1 small onion (about 80g).', ingredient_ids: ['i1'] },
      ingredients,
      2
    ),
    'Peel and finely chop 2 small onion (about 160g).'
  );

  // Empty ingredient_ids falls back across all ingredients & supports "of" connector
  assert.equal(
    scalePrepTaskText({ id: 'p2', text: 'Peel and crush 1 clove of garlic.', ingredient_ids: [] }, ingredients, 2),
    'Peel and crush 2 cloves of garlic.'
  );

  assert.equal(
    scalePrepTaskText(
      { id: 'p3', text: 'Clean 500g fresh squid and cut into rings.', ingredient_ids: ['i3'] },
      ingredients,
      0.5
    ),
    'Clean 250g fresh squid and cut into rings.'
  );

  // Skip per-item first occurrence while still scaling second occurrence
  assert.equal(
    scalePrepTaskText(
      { id: 'p4', text: 'Add 2 eggs at a time, reserving 2 eggs for glaze.', ingredient_ids: ['i4'] },
      ingredients,
      2
    ),
    'Add 2 eggs at a time, reserving 4 eggs for glaze.'
  );

  assert.equal(scalePrepTaskText({ id: 'p5', text: 'Boil 1 l water.', ingredient_ids: ['i5'] }, ingredients, 2), 'Boil 2 l water.');
  assert.equal(scalePrepTaskText({ id: 'p6', text: 'Shape into 2 egg-sized balls or 2 eggs–sized portions.', ingredient_ids: ['i4', 'i6'] }, ingredients, 2), 'Shape into 2 egg-sized balls or 2 eggs–sized portions.');
  assert.equal(scalePrepTaskText({ id: 'p7', text: 'Crush 1-1/2 to 2 cloves garlic.', ingredient_ids: ['i7'] }, ingredients, 0.5), 'Crush 3/4–1 clove garlic.');
  assert.equal(scalePrepTaskText({ id: 'p8', text: 'Whisk 2 eggs and stir every 2 minutes.', ingredient_ids: ['i4'] }, ingredients, 2), 'Whisk 4 eggs and stir every 2 minutes.');
  assert.equal(scalePrepTaskText({ id: 'p9', text: 'Beat 1–2 eggs and 1 to 2 eggs.', ingredient_ids: ['i4'] }, ingredients, 2), 'Beat 1–2 eggs and 1 to 2 eggs.');
  assert.equal(
    scalePrepTaskText({ id: 'p10', text: 'Chop 1 1/2 onion.', ingredient_ids: ['i8'] }, [{ id: 'i8', item: 'onion', amount: '1/2', unit: '', notes: '', group: '' }], 2),
    'Chop 1 1/2 onion.'
  );
});

test('scaleIngredientItem and scaleRecipeData handle thousands commas, European decimals, leading dots, zero, and immutability', () => {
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
      { id: 'i5', item: 'chickpeas', amount: '2', unit: 'cans', notes: '400g each', group: '' },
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

  assert.equal(scaleRecipeData(baseRecipe, 1), baseRecipe);

  const doubled = scaleRecipeData(baseRecipe, 2);
  assert.equal(doubled.servings, '8 servings');
  assert.equal(doubled.ingredients[0].amount, '600');
  assert.equal(doubled.ingredients[1].amount, '2');
  assert.equal(doubled.ingredients[1].unit, 'litres');
  assert.equal(doubled.ingredients[3].notes, 'about 160g, finely chopped');
  assert.equal(doubled.ingredients[4].amount, '4');
  assert.equal(doubled.ingredients[4].notes, '400g each');
  assert.equal(doubled.prep_tasks[0].text, 'Weigh 600g risotto rice.');
  assert.equal(doubled.steps[0].text, 'Add 200 ml dry white wine and cook for 2 minutes.');
  assert.equal(doubled.steps[0].timer_minutes, 2);
  assert.equal(doubled.cookbook_steps?.[0].text, 'Deglaze with 200 ml dry white wine for 2 minutes.');
  assert.equal(baseRecipe.ingredients[0].amount, '300');

  // Reversed range stays unscaled without corrupting unit
  const reversedRange = scaleIngredientItem({ id: 'r1', item: 'flour', amount: '2-1', unit: 'cups', notes: '', group: '' }, 2);
  assert.equal(reversedRange.amount, '2-1');
  assert.equal(reversedRange.unit, 'cups');

  // Thousands commas scale cleanly; European decimals are NOT multiplied by 10x
  assert.equal(scaleIngredientItem({ id: 'c1', item: 'flour', amount: '1,000', unit: 'g', notes: '', group: '' }, 2).amount, '2000');
  assert.equal(scaleIngredientItem({ id: 'c2', item: 'stock', amount: '1,5', unit: 'L', notes: '', group: '' }, 2).amount, '1,5');
  assert.equal(scaleIngredientItem({ id: 'c3', item: 'stock', amount: '0,5', unit: 'L', notes: '', group: '' }, 2).amount, '0,5');

  // Leading-dot decimals & ranges scale cleanly without partial mutation
  assert.equal(scaleIngredientItem({ id: 'd1', item: 'milk', amount: '.5', unit: 'cup', notes: '', group: '' }, 2).amount, '1');
  assert.equal(scaleIngredientItem({ id: 'd2', item: 'milk', amount: '.25-.5', unit: 'cup', notes: '', group: '' }, 2).amount, '1/2–1');

  // Zero stays plural; near-1 & hyphenated ranges match displayed amount
  assert.equal(scaleIngredientItem({ id: 'z1', item: 'sugar', amount: '0', unit: 'grams', notes: '', group: '' }, 2).unit, 'grams');
  assert.equal(scaleIngredientItem({ id: 'u1', item: 'flour', amount: '2', unit: 'cups', notes: '', group: '' }, 0.5).unit, 'cup');
  assert.equal(scaleIngredientItem({ id: 'u2', item: 'flour', amount: '1', unit: 'cup', notes: '', group: '' }, 1.01).unit, 'cup');
  assert.equal(scaleIngredientItem({ id: 'u3', item: 'flour', amount: '1-1/2 to 2', unit: 'cups', notes: '', group: '' }, 0.5).unit, 'cup');
});
