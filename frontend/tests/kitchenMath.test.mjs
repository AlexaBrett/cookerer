import assert from 'node:assert/strict';
import test from 'node:test';
import {
  convertKitchenValue,
  formatKitchenNumber,
  isCrossMassVolume,
  parseBaseServings,
  parseKitchenNumber,
  scaleAmountText,
} from '../src/utils/kitchenMath.ts';

test('parseKitchenNumber and formatKitchenNumber handle fractions, unicode, and decimals', () => {
  assert.equal(parseKitchenNumber('1 1/2'), 1.5);
  assert.equal(parseKitchenNumber('3/4'), 0.75);
  assert.equal(parseKitchenNumber('2½'), 2.5);
  assert.equal(parseKitchenNumber('¼'), 0.25);
  assert.equal(parseKitchenNumber('1/0'), null);
  assert.equal(parseKitchenNumber('invalid'), null);

  assert.equal(formatKitchenNumber(1.5), '1 1/2');
  assert.equal(formatKitchenNumber(0.25), '1/4');
  assert.equal(formatKitchenNumber(3.005), '3');
  assert.equal(formatKitchenNumber(1.5, false), '1.5');
});

test('convertKitchenValue handles weight, volume, temperature, and ingredient densities', () => {
  assert.equal(isCrossMassVolume('cup', 'g'), true);
  assert.equal(isCrossMassVolume('g', 'oz'), false);

  const flour = convertKitchenValue(2, 'cup', 'g', 'flour_ap');
  assert.ok(flour);
  assert.equal(flour.formatted, '240');
  assert.equal(flour.unitLabel, 'g');
  assert.match(flour.note ?? '', /120 g\/cup/);

  const butter = convertKitchenValue(113.5, 'g', 'cup', 'butter');
  assert.ok(butter);
  assert.equal(butter.formatted, '1/2');

  const temp = convertKitchenValue(375, 'f', 'c');
  assert.ok(temp);
  assert.equal(temp.formatted, '190.6');
  assert.equal(temp.unitLabel, '°C');
  assert.equal(temp.note, 'Oven ~190°C');

  // Incompatible temp <-> mass or negative non-temp returns null
  assert.equal(convertKitchenValue(180, 'c', 'g'), null);
  assert.equal(convertKitchenValue(-2, 'cup', 'g', 'flour_ap'), null);

  // Small non-zero values keep significant digits instead of snapping to "0"
  const smallKg = convertKitchenValue(10, 'g', 'kg');
  assert.equal(smallKg?.formatted, '0.01');
  const tinyL = convertKitchenValue(1, 'tsp', 'l');
  assert.equal(tinyL?.formatted, '0.00493');
});

test('scaleAmountText and parseBaseServings scale cleanly across ranges and fractions', () => {
  assert.equal(scaleAmountText('1 1/2', 2), '3');
  assert.equal(scaleAmountText('2-3', 1.5), '3–4 1/2');
  assert.equal(scaleAmountText('½', 0.5), '1/4');
  assert.equal(scaleAmountText('to taste', 2), 'to taste');

  assert.equal(parseBaseServings('4 servings'), 4);
  assert.equal(parseBaseServings('4-6'), 4);
  assert.equal(parseBaseServings(''), null);
});
