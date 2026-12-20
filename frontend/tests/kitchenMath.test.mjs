import assert from 'node:assert/strict';
import test from 'node:test';
import {
  convertKitchenValue,
  formatKitchenNumber,
  formatUnitLabel,
  isCrossMassVolume,
  parseBaseServings,
  parseKitchenNumber,
  scaleAmountText,
} from '../src/utils/kitchenMath.ts';

test('parseKitchenNumber and formatKitchenNumber handle fractions, hyphenated mixed, and decimals', () => {
  assert.equal(parseKitchenNumber('1 1/2'), 1.5);
  assert.equal(parseKitchenNumber('1-1/2'), 1.5);
  assert.equal(parseKitchenNumber('3/4'), 0.75);
  assert.equal(parseKitchenNumber('2½'), 2.5);
  assert.equal(parseKitchenNumber('¼'), 0.25);
  assert.equal(parseKitchenNumber('1/0'), null);
  assert.equal(parseKitchenNumber('1_000'), null);
  assert.equal(parseKitchenNumber('invalid'), null);

  assert.equal(formatKitchenNumber(1.5), '1 1/2');
  assert.equal(formatKitchenNumber(0.25), '1/4');
  assert.equal(formatKitchenNumber(3.005), '3');
  assert.equal(formatKitchenNumber(1.5, false), '1.5');
  // Closest fraction (not first match) & tight tolerance near 1/8
  assert.equal(formatKitchenNumber(0.362), '3/8');
  assert.equal(formatKitchenNumber(0.654), '2/3');
  assert.equal(formatKitchenNumber(5 / 48), '0.1');
  assert.equal(formatKitchenNumber(25 / 236.5882365), '0.11');
  // True decimal half-up rounding (exact parity with Python Decimal ROUND_HALF_UP)
  assert.equal(formatKitchenNumber(10.35, false), '10.4');
  assert.equal(formatKitchenNumber(5.175, false), '5.18');
  assert.equal(formatKitchenNumber(0.09375, false), '0.0938');
});

test('convertKitchenValue handles weight, US/UK volume, temperature, and calibrated densities', () => {
  assert.equal(isCrossMassVolume('cup', 'g'), true);
  assert.equal(isCrossMassVolume('g', 'oz'), false);

  const flour = convertKitchenValue(2, 'cup', 'g', 'flour_ap');
  assert.ok(flour);
  assert.equal(flour.formatted, '240');
  assert.equal(flour.unitLabel, 'g');
  assert.match(flour.note ?? '', /120 g\/US cup/);

  const panko = convertKitchenValue(1, 'cup', 'g', 'breadcrumbs_panko');
  assert.equal(panko?.formatted, '60');

  const freshBreadcrumbs = convertKitchenValue(1, 'cup', 'g', 'breadcrumbs_fresh');
  assert.equal(freshBreadcrumbs?.formatted, '45');

  const coarseSalt = convertKitchenValue(1, 'cup', 'g', 'salt_coarse');
  assert.equal(coarseSalt?.formatted, '230');

  const instantDryMilk = convertKitchenValue(1, 'cup', 'g', 'milk_powder_instant');
  assert.equal(instantDryMilk?.formatted, '68');

  assert.equal(convertKitchenValue(1, 'cup', 'g', 'oats_steel_cut')?.formatted, '156');
  assert.equal(convertKitchenValue(1, 'cup', 'g', 'parmesan_shredded')?.formatted, '80');
  assert.equal(convertKitchenValue(25, 'ml', 'cup')?.formatted, '0.11');
  assert.equal(convertKitchenValue(100, 'c', 'f')?.note, undefined);

  const waterKg = convertKitchenValue(1, 'l', 'g', 'water');
  assert.equal(waterKg?.formatted, '1000');

  assert.equal(formatUnitLabel('l'), 'L');
  const liter = convertKitchenValue(1000, 'ml', 'l');
  assert.equal(liter?.formatted, '1');
  assert.equal(liter?.unitLabel, 'L');

  const ukPint = convertKitchenValue(1, 'uk pt', 'ml');
  assert.equal(ukPint?.formatted, '568.3');

  const butter = convertKitchenValue(113.5, 'g', 'cup', 'butter');
  assert.ok(butter);
  assert.equal(butter.formatted, '1/2');
  assert.equal(butter.unitLabel, 'US cup');

  const temp = convertKitchenValue(375, 'f', 'c');
  assert.ok(temp);
  assert.equal(temp.formatted, '190.6');
  assert.equal(temp.unitLabel, '°C');
  assert.equal(temp.note, 'Oven ~190°C');

  // Near-zero temperatures keep 1-decimal precision matching backend and never produce "-0°C"
  assert.equal(convertKitchenValue(32.1, 'f', 'c')?.formatted, '0.1');
  assert.equal(convertKitchenValue(31.95, 'f', 'c')?.formatted, '0');

  // Freezer temps do not get an "Oven ~..." note
  const freezer = convertKitchenValue(-18, 'c', 'f');
  assert.equal(freezer?.formatted, '-0.4');
  assert.equal(freezer?.note, undefined);

  // Incompatible temp <-> mass or negative non-temp returns null
  assert.equal(convertKitchenValue(180, 'c', 'g'), null);
  assert.equal(convertKitchenValue(-2, 'cup', 'g', 'flour_ap'), null);

  // Small non-zero values keep significant digits instead of snapping to "0"
  const smallKg = convertKitchenValue(10, 'g', 'kg');
  assert.equal(smallKg?.formatted, '0.01');
  const tinyL = convertKitchenValue(1, 'tsp', 'l');
  assert.equal(tinyL?.formatted, '0.00493');
});

test('scaleAmountText and parseBaseServings scale cleanly across ranges, "to", and hyphenated fractions', () => {
  assert.equal(scaleAmountText('1 1/2', 2), '3');
  assert.equal(scaleAmountText('1-1/2', 2), '3');
  assert.equal(scaleAmountText('2-3', 1.5), '3–4 1/2');
  assert.equal(scaleAmountText('2 to 3', 2), '4–6');
  assert.equal(scaleAmountText('½', 0.5), '1/4');
  assert.equal(scaleAmountText('to taste', 2), 'to taste');
  assert.equal(scaleAmountText('0.22', 0.5, 'kg'), '0.11');
  assert.equal(scaleAmountText('1.5', 1.5, 'g'), '2.25');
  assert.equal(scaleAmountText('1 1/2', 1.5, 'cup'), '2 1/4');

  assert.equal(parseBaseServings('4 servings'), 4);
  assert.equal(parseBaseServings('4-6'), 4);
  assert.equal(parseBaseServings(''), null);
});
