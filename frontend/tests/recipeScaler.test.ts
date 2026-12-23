import { describe, expect, it } from 'vitest';
import type { RecipeData } from '../src/types/recipe';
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
} from '../src/utils/recipeScaler';

describe('recipeScaler', () => {
  it('isScaled, clampScaleFactor, formatScaleFactor, parseScaleNumberInput, and stepTargetServings handle edge cases', () => {
    expect(isScaled(1)).toBe(false);
    expect(isScaled(1.00001)).toBe(false);
    expect(isScaled(1.01)).toBe(true);
    expect(isScaled(2)).toBe(true);
    expect(isScaled(0.5)).toBe(true);
    expect(isScaled(0)).toBe(false);
    expect(isScaled(NaN)).toBe(false);

    expect(clampScaleFactor(0.01)).toBe(0.1);
    expect(clampScaleFactor(99)).toBe(20);
    expect(clampScaleFactor(1.5)).toBe(1.5);
    expect(clampScaleFactor(-3)).toBe(1);

    expect(parseScaleNumberInput('.5')).toBe(0.5);
    expect(parseScaleNumberInput('1,200')).toBe(1200);
    expect(parseScaleNumberInput('1,5')).toBeNull();
    expect(parseScaleNumberInput('1 1/2')).toBe(1.5);

    expect(formatScaleFactor(2)).toBe('2×');
    expect(formatScaleFactor(0.5)).toBe('0.5×');
    expect(formatScaleFactor(1.5)).toBe('1.5×');
    expect(formatScaleFactor(1.01)).toBe('1.01×');
    expect(formatScaleFactor(1.005)).toBe('1.005×');
    expect(formatScaleFactor(1.0005)).toBe('1.001×');
    expect(formatScaleFactor(0.9995)).toBe('0.9995×');
    expect(formatScaleFactor(0.9999)).toBe('0.9999×');
    expect(formatScaleFactor(NaN)).toBe('1×');
    expect(formatScaleFactor(Infinity)).toBe('1×');
    expect(formatScaleFactor(0)).toBe('1×');
    expect(formatScaleFactor(-2)).toBe('1×');

    expect(stepTargetServings(4, 1, 0.4, 80)).toBe(5);
    expect(stepTargetServings(4, -1, 0.4, 80)).toBe(3);
    expect(stepTargetServings(80, 1, 0.4, 80)).toBe(80);
    expect(stepTargetServings(1, -1, 0.4, 80)).toBe(0.5);
    expect(stepTargetServings(0.5, 1, 0.4, 80)).toBe(1);
    expect(stepTargetServings(0.5, -1, 0.4, 80)).toBe(0.4);
    expect(stepTargetServings(0.5, -1, 0.1, 80)).toBe(0.25);
    expect(stepTargetServings(49 * (1 / 49), 1, 0.1, 100)).toBe(2);
    expect(stepTargetServings(1 + Number.EPSILON, -1, 0.1, 100)).toBe(0.5);
    expect(stepTargetServings(3 - 1e-9, 1, 0.1, 100)).toBe(4);
    expect(stepTargetServings(NaN, 1, 0.4, 80)).toBe(0.4);
  });

  it('extractPrimaryServings and scaleServingsText stay in lockstep across complex yields and adversarial inputs', () => {
    expect(extractPrimaryServings('4 servings')).toBe(4);
    expect(extractPrimaryServings('4-6 servings')).toBe(4);
    expect(extractPrimaryServings('9-inch pie (8 servings)')).toBe(8);
    expect(extractPrimaryServings('9" pie (8 servings)')).toBe(8);
    expect(extractPrimaryServings('1 1/2 dozen')).toBe(1.5);
    expect(extractPrimaryServings('1/2 loaf')).toBe(0.5);
    expect(extractPrimaryServings('.5 servings')).toBe(0.5);
    expect(extractPrimaryServings('1,200 cookies')).toBe(1200);
    expect(extractPrimaryServings('')).toBeNull();

    expect(scaleServingsText('4 servings', 1)).toBe('4 servings');
    expect(scaleServingsText('4 servings', 2)).toBe('8 servings');
    expect(scaleServingsText('4 Servings', 2)).toBe('8 Servings');
    expect(scaleServingsText('4 servings', 0.25)).toBe('1 serving');
    expect(scaleServingsText('1 serving', 3)).toBe('3 servings');
    expect(scaleServingsText('1 serving', 1.01)).toBe('1 serving');
    expect(scaleServingsText('4-6 servings', 2)).toBe('8–12 servings');
    expect(scaleServingsText('2-4 servings', 0.25)).toBe('0.5–1 serving');
    expect(scaleServingsText('4 to 6 portions', 0.5)).toBe('2 to 3 portions');
    expect(scaleServingsText('Makes 12 cookies', 1.5)).toBe('Makes 18 cookies');
    expect(scaleServingsText('', 2)).toBe('');

    expect(scaleServingsText('1 1/2 dozen', 2)).toBe('3 dozen');
    expect(scaleServingsText('1/2 loaf', 2)).toBe('1 loaf');
    expect(scaleServingsText('.5 servings', 2)).toBe('1 serving');

    expect(scaleServingsText('12 muffins (about 60-70g each)', 2)).toBe('24 muffins (about 60-70g each)');
    expect(scaleServingsText('1 (8-9 inch) pie', 2)).toBe('2 (8-9 inch) pie');
    expect(scaleServingsText('9-inch pie (8 servings)', 2)).toBe('9-inch pie (16 servings)');
    expect(scaleServingsText('9" pie (8 servings)', 2)).toBe('9" pie (16 servings)');
    expect(scaleServingsText('9×13 pan (12 servings)', 2)).toBe('9×13 pan (24 servings)');
    expect(scaleServingsText('8 x 8 inch pan (16 squares)', 2)).toBe('8 x 8 inch pan (32 squares)');
    expect(scaleServingsText('2 L (8 servings)', 2)).toBe('2 L (16 servings)');
    expect(scaleServingsText('12 fl oz (2 servings)', 2)).toBe('12 fl oz (4 servings)');
    expect(scaleServingsText('Serves 4 — 1 cup each', 2)).toBe('Serves 8 — 1 cup each');
    expect(scaleServingsText('Makes 12 - 2 inch cookies', 2)).toBe('Makes 24 - 2 inch cookies');
    expect(scaleServingsText('500 grams (4 servings)', 2)).toBe('500 grams (8 servings)');
    expect(scaleServingsText('2nd batch (4 servings)', 2)).toBe('2nd batch (8 servings)');
    expect(scaleServingsText('100% whole wheat (4 servings)', 2)).toBe('100% whole wheat (8 servings)');
    expect(scaleServingsText('180° (4 servings)', 2)).toBe('180° (8 servings)');
    expect(scaleServingsText('1,5 servings', 2)).toBe('1,5 servings');

    const longInput = '1'.repeat(50000) + 'x';
    expect(scaleServingsText(longInput, 2)).toBe(longInput);
    expect(extractPrimaryServings(longInput)).toBeNull();
  });

  it('scaleInlineMeasurements scales amounts, ranges, commas, labels, slash dual-units, and unit aliases', () => {
    expect(
      scaleInlineMeasurements(
        'Stir in 200 ml single cream and 30 g unsalted butter, and simmer gently for another 3–5 minutes.',
        2
      )
    ).toBe('Stir in 400 ml single cream and 60 g unsalted butter, and simmer gently for another 3–5 minutes.');

    expect(
      scaleInlineMeasurements('Bake at 180°C (350°F) in a 20 cm tin for 25 minutes; cut into 2 cm cubes.', 2)
    ).toBe('Bake at 180°C (350°F) in a 20 cm tin for 25 minutes; cut into 2 cm cubes.');

    expect(scaleInlineMeasurements('Bring 1 litre vegetable stock or 1 L water to a boil.', 2)).toBe(
      'Bring 2 litres vegetable stock or 2 L water to a boil.'
    );
    expect(scaleInlineMeasurements('Add 2 cups flour, 1-2 tbsp olive oil, ½ cup water, and .5 cup milk.', 0.5)).toBe(
      'Add 1 cup flour, 1/2–1 tbsp olive oil, 1/4 cup water, and 1/4 cup milk.'
    );

    expect(scaleInlineMeasurements('Add 1,000 ml water and 1,250 g flour.', 2)).toBe('Add 2000 ml water and 2500 g flour.');
    expect(scaleInlineMeasurements('Add 1,5 L stock.', 2)).toBe('Add 1,5 L stock.');

    expect(scaleInlineMeasurements('Bowl 1 — 200 g rice', 2)).toBe('Bowl 1 — 400 g rice');
    expect(scaleInlineMeasurements('Batch 1 — 200 g flour', 2)).toBe('Batch 1 — 400 g flour');
    expect(scaleInlineMeasurements('Layer 1 — 200 g sauce and #1 — 100 g glaze', 2)).toBe(
      'Layer 1 — 400 g sauce and #1 — 200 g glaze'
    );
    expect(scaleInlineMeasurements('Step 1 - 200 g flour', 2)).toBe('Step 1 - 400 g flour');
    expect(scaleInlineMeasurements('Add bowl 1 to 200 ml hot stock', 2)).toBe('Add bowl 1 to 400 ml hot stock');
    expect(scaleInlineMeasurements('Bowl 1 — 200g-300g flour', 2)).toBe('Bowl 1 — 400g-600g flour');
    expect(scaleInlineMeasurements('Divide into 3 — 1 cup portions', 2)).toBe('Divide into 3 — 2 cups portions');
    expect(scaleInlineMeasurements('Add 200 ml stock and stir every 5 minutes.', 2)).toBe(
      'Add 400 ml stock and stir every 5 minutes.'
    );

    expect(scaleInlineMeasurements('Add 200g/7oz flour and 1 cup/240ml water.', 2)).toBe(
      'Add 400g/14oz flour and 2 cups/480ml water.'
    );
    expect(scaleInlineMeasurements('Add 200g-300g flour and 200 g-300 g sugar.', 2)).toBe(
      'Add 400g-600g flour and 400 g-600 g sugar.'
    );
    expect(scaleInlineMeasurements('Add 1 pt stock, 1 qt broth, 200 gr flour, 2 tbs oil, 1 tbsp. vinegar.', 2)).toBe(
      'Add 2 pt stock, 2 qt broth, 400 gr flour, 4 tbs oil, 2 tbsp. vinegar.'
    );
    expect(scaleInlineMeasurements('Pour 1 fluid ounce cream and 2 fluid ounces milk.', 2)).toBe(
      'Pour 2 fluid ounces cream and 4 fluid ounces milk.'
    );
    expect(scaleInlineMeasurements('Pour 2 fluid ounces cream.', 0.5)).toBe('Pour 1 fluid ounce cream.');
    expect(scaleInlineMeasurements('Add 2-1/2 to 3-1/2 cups flour.', 0.25)).toBe('Add 5/8 to 7/8 cup flour.');
    expect(scaleInlineMeasurements('Step 1 l test and 5G network.', 2)).toBe('Step 1 l test and 5G network.');
  });

  it('scaleInlineMeasurements preserves ratios, per/every/each phrases, and container sizes unchanged', () => {
    for (const unchanged of [
      'Bowl 1 — 200g/7oz each',
      'Bowl 1 — 50g/100ml brine',
      'Use 1 tsp salt per 500g flour in a 2-cup measuring jug.',
      'Add 10 g salt per 1 L water.',
      'Use 1 tsp salt for every 500 g flour.',
      'Use 10 g salt per .5 kg flour and 10 g salt per fl oz.',
      'Use 10 g salt per ½ kg flour and 1 tsp vanilla per pound of butter.',
      'Use 10 g salt per 500 g (1 lb) flour.',
      'Use 10 g (2 tsp) salt per 500 g flour.',
      'Divide into 150 g (5 oz) each.',
      'Bake in a 2 lb (900 g) loaf tin.',
      'Add 100-200g/3.5-7oz each and 1 cup/240ml/8 fl oz each.',
      'Add 1 l / 1000ml stock and 1 l / 50g brine.',
      'Add 1 cup at a time until absorbed.',
      'Divide into portions of 150 g each, spaced 2 g apart.',
      'Add 100g to 150g each and 100g to 150g per serving.',
      'Use 50g/100ml brine, 50g / 1 l water, and allow 20g/person.',
      'Add 1000ml / 1 l stock.',
      'Grease a 2 lb loaf tin.',
    ]) {
      expect(scaleInlineMeasurements(unchanged, 2)).toBe(unchanged);
    }
  });

  it('scalePrepTaskText scales measurements and linked count-based ingredients safely', () => {
    const ingredients = [
      { id: 'i1', item: 'small onion', amount: '1', unit: '', notes: 'about 80g, peeled', group: '' },
      { id: 'i2', item: 'garlic', amount: '1', unit: 'clove', notes: 'peeled and crushed', group: '' },
      { id: 'i3', item: 'fresh squid', amount: '500', unit: 'g', notes: '', group: '' },
      { id: 'i4', item: 'eggs', amount: '2', unit: '', notes: '', group: '' },
      { id: 'i5', item: 'water', amount: '1', unit: 'l', notes: '', group: '' },
      { id: 'i6', item: 'egg', amount: '2', unit: '', notes: '', group: '' },
      { id: 'i7', item: 'garlic', amount: '1-1/2 to 2', unit: 'cloves', notes: '', group: '' },
    ];

    expect(
      scalePrepTaskText({ id: 'p1', text: 'Peel and finely chop 1 small onion (about 80g).', ingredient_ids: ['i1'] }, ingredients, 2)
    ).toBe('Peel and finely chop 2 small onion (about 160g).');

    expect(scalePrepTaskText({ id: 'p2', text: 'Peel and crush 1 clove of garlic.', ingredient_ids: [] }, ingredients, 2)).toBe(
      'Peel and crush 2 cloves of garlic.'
    );
    expect(scalePrepTaskText({ id: 'p3', text: 'Clean 500g fresh squid and cut into rings.', ingredient_ids: ['i3'] }, ingredients, 0.5)).toBe(
      'Clean 250g fresh squid and cut into rings.'
    );
    expect(
      scalePrepTaskText({ id: 'p4', text: 'Add 2 eggs at a time, reserving 2 eggs for glaze.', ingredient_ids: ['i4'] }, ingredients, 2)
    ).toBe('Add 2 eggs at a time, reserving 4 eggs for glaze.');
    expect(scalePrepTaskText({ id: 'p5', text: 'Boil 1 l water.', ingredient_ids: ['i5'] }, ingredients, 2)).toBe('Boil 2 l water.');
    expect(
      scalePrepTaskText({ id: 'p6', text: 'Shape into 2 egg-sized balls or 2 eggs–sized portions.', ingredient_ids: ['i4', 'i6'] }, ingredients, 2)
    ).toBe('Shape into 2 egg-sized balls or 2 eggs–sized portions.');
    expect(scalePrepTaskText({ id: 'p7', text: 'Crush 1-1/2 to 2 cloves garlic.', ingredient_ids: ['i7'] }, ingredients, 0.5)).toBe(
      'Crush 3/4–1 clove garlic.'
    );
    expect(scalePrepTaskText({ id: 'p8', text: 'Whisk 2 eggs and stir every 2 minutes.', ingredient_ids: ['i4'] }, ingredients, 2)).toBe(
      'Whisk 4 eggs and stir every 2 minutes.'
    );
    expect(scalePrepTaskText({ id: 'p9', text: 'Beat 1–2 eggs and 1 to 2 eggs.', ingredient_ids: ['i4'] }, ingredients, 2)).toBe(
      'Beat 1–2 eggs and 1 to 2 eggs.'
    );
    expect(
      scalePrepTaskText({ id: 'p10', text: 'Chop 1 1/2 onion.', ingredient_ids: ['i8'] }, [{ id: 'i8', item: 'onion', amount: '1/2', unit: '', notes: '', group: '' }], 2)
    ).toBe('Chop 1 1/2 onion.');
  });

  it('scaleIngredientItem and scaleRecipeData handle thousands commas, European decimals, leading dots, zero, and immutability', () => {
    const baseRecipe: RecipeData = {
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
      steps: [{ id: 's1', text: 'Add 100 ml dry white wine and cook for 2 minutes.', timer_minutes: 2 }],
      cookbook_steps: [{ id: 'cs1', text: 'Deglaze with 100 ml dry white wine for 2 minutes.', timer_minutes: 2 }],
    };

    expect(scaleRecipeData(baseRecipe, 1)).toBe(baseRecipe);

    const doubled = scaleRecipeData(baseRecipe, 2);
    expect(doubled.servings).toBe('8 servings');
    expect(doubled.ingredients[0].amount).toBe('600');
    expect(doubled.ingredients[1].amount).toBe('2');
    expect(doubled.ingredients[1].unit).toBe('litres');
    expect(doubled.ingredients[3].notes).toBe('about 160g, finely chopped');
    expect(doubled.ingredients[4].amount).toBe('4');
    expect(doubled.ingredients[4].notes).toBe('400g each');
    expect(doubled.prep_tasks[0].text).toBe('Weigh 600g risotto rice.');
    expect(doubled.steps[0].text).toBe('Add 200 ml dry white wine and cook for 2 minutes.');
    expect(doubled.steps[0].timer_minutes).toBe(2);
    expect(doubled.cookbook_steps?.[0].text).toBe('Deglaze with 200 ml dry white wine for 2 minutes.');
    expect(baseRecipe.ingredients[0].amount).toBe('300');

    const reversedRange = scaleIngredientItem({ id: 'r1', item: 'flour', amount: '2-1', unit: 'cups', notes: '', group: '' }, 2);
    expect(reversedRange.amount).toBe('2-1');
    expect(reversedRange.unit).toBe('cups');

    expect(scaleIngredientItem({ id: 'c1', item: 'flour', amount: '1,000', unit: 'g', notes: '', group: '' }, 2).amount).toBe('2000');
    expect(scaleIngredientItem({ id: 'c2', item: 'stock', amount: '1,5', unit: 'L', notes: '', group: '' }, 2).amount).toBe('1,5');
    expect(scaleIngredientItem({ id: 'c3', item: 'stock', amount: '0,5', unit: 'L', notes: '', group: '' }, 2).amount).toBe('0,5');

    expect(scaleIngredientItem({ id: 'd1', item: 'milk', amount: '.5', unit: 'cup', notes: '', group: '' }, 2).amount).toBe('1');
    expect(scaleIngredientItem({ id: 'd2', item: 'milk', amount: '.25-.5', unit: 'cup', notes: '', group: '' }, 2).amount).toBe('1/2–1');

    expect(scaleIngredientItem({ id: 'z1', item: 'sugar', amount: '0', unit: 'grams', notes: '', group: '' }, 2).unit).toBe('grams');
    expect(scaleIngredientItem({ id: 'u1', item: 'flour', amount: '2', unit: 'cups', notes: '', group: '' }, 0.5).unit).toBe('cup');
    expect(scaleIngredientItem({ id: 'u2', item: 'flour', amount: '1', unit: 'cup', notes: '', group: '' }, 1.01).unit).toBe('cup');
    expect(scaleIngredientItem({ id: 'u3', item: 'flour', amount: '1-1/2 to 2', unit: 'cups', notes: '', group: '' }, 0.5).unit).toBe('cup');
  });
});
