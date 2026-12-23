import { describe, expect, it } from 'vitest';
import {
  convertKitchenValue,
  formatFixedDecimal,
  formatKitchenNumber,
  formatUnitLabel,
  isCrossMassVolume,
  parseKitchenNumber,
  scaleAmountText,
} from '../src/utils/kitchenMath';

describe('kitchenMath', () => {
  it('parseKitchenNumber and formatKitchenNumber handle fractions, hyphenated mixed, and decimals', () => {
    expect(parseKitchenNumber('1 1/2')).toBe(1.5);
    expect(parseKitchenNumber('1-1/2')).toBe(1.5);
    expect(parseKitchenNumber('3/4')).toBe(0.75);
    expect(parseKitchenNumber('2½')).toBe(2.5);
    expect(parseKitchenNumber('¼')).toBe(0.25);
    expect(parseKitchenNumber('1/0')).toBeNull();
    expect(parseKitchenNumber('1_000')).toBeNull();
    expect(parseKitchenNumber('invalid')).toBeNull();

    expect(formatKitchenNumber(1.5)).toBe('1 1/2');
    expect(formatKitchenNumber(0.25)).toBe('1/4');
    expect(formatKitchenNumber(3.005)).toBe('3');
    expect(formatKitchenNumber(1.5, false)).toBe('1.5');
    expect(formatKitchenNumber(0.362)).toBe('3/8');
    expect(formatKitchenNumber(0.654)).toBe('2/3');
    expect(formatKitchenNumber(5 / 48)).toBe('0.1');
    expect(formatKitchenNumber(25 / 236.5882365)).toBe('0.11');
    expect(formatKitchenNumber(10.35, false)).toBe('10.4');
    expect(formatKitchenNumber(5.175, false)).toBe('5.18');
    expect(formatKitchenNumber(0.09375, false)).toBe('0.0938');
    expect(formatFixedDecimal(Number.NaN, 2)).toBe('0');
    expect(formatFixedDecimal(Number.POSITIVE_INFINITY, 2)).toBe('0');
    expect(formatFixedDecimal(Number.NEGATIVE_INFINITY, 2)).toBe('0');
  });

  it('convertKitchenValue handles weight, US/UK volume, temperature, and calibrated densities', () => {
    expect(isCrossMassVolume('cup', 'g')).toBe(true);
    expect(isCrossMassVolume('g', 'oz')).toBe(false);

    const flour = convertKitchenValue(2, 'cup', 'g', 'flour_ap');
    expect(flour?.formatted).toBe('240');
    expect(flour?.unitLabel).toBe('g');
    expect(flour?.note ?? '').toMatch(/120 g\/US cup/);

    expect(convertKitchenValue(1, 'cup', 'g', 'breadcrumbs_panko')?.formatted).toBe('60');
    expect(convertKitchenValue(1, 'cup', 'g', 'breadcrumbs_fresh')?.formatted).toBe('45');
    expect(convertKitchenValue(1, 'cup', 'g', 'salt_coarse')?.formatted).toBe('230');
    expect(convertKitchenValue(1, 'cup', 'g', 'milk_powder_instant')?.formatted).toBe('68');
    expect(convertKitchenValue(1, 'cup', 'g', 'oats_steel_cut')?.formatted).toBe('156');
    expect(convertKitchenValue(1, 'cup', 'g', 'parmesan_shredded')?.formatted).toBe('80');
    expect(convertKitchenValue(500, 'mg', 'g')?.formatted).toBe('0.5');
    expect(convertKitchenValue(1, 'g', 'mg')?.formatted).toBe('1000');
    expect(convertKitchenValue(1, 'cup', 'g', 'semolina')?.formatted).toBe('167');
    expect(convertKitchenValue(1, 'cup', 'g', 'almond_butter')?.formatted).toBe('250');
    expect(convertKitchenValue(1, 'cup', 'g', 'rice_risotto')?.formatted).toBe('200');
    expect(convertKitchenValue(1, 'cup', 'g', 'rice_cooked_brown')?.formatted).toBe('195');
    expect(convertKitchenValue(1, 'cup', 'g', 'milk_powder_nonfat')?.formatted).toBe('120');
    expect(convertKitchenValue(1, 'cup', 'g', 'flour_00')?.formatted).toBe('120');
    expect(convertKitchenValue(1, 'cup', 'g', 'flour_self_raising')?.formatted).toBe('120');
    expect(convertKitchenValue(1, 'cup', 'g', 'oil_coconut')?.formatted).toBe('218');
    expect(convertKitchenValue(1, 'cup', 'g', 'buttermilk')?.formatted).toBe('245');
    expect(convertKitchenValue(25, 'ml', 'cup')?.formatted).toBe('0.11');
    expect(convertKitchenValue(100, 'c', 'f')?.note).toBeUndefined();

    expect(convertKitchenValue(1, 'l', 'g', 'water')?.formatted).toBe('1000');
    expect(formatUnitLabel('l')).toBe('L');
    const liter = convertKitchenValue(1000, 'ml', 'l');
    expect(liter?.formatted).toBe('1');
    expect(liter?.unitLabel).toBe('L');
    expect(convertKitchenValue(1, 'uk pt', 'ml')?.formatted).toBe('568.3');

    const butter = convertKitchenValue(113.5, 'g', 'cup', 'butter');
    expect(butter?.formatted).toBe('1/2');
    expect(butter?.unitLabel).toBe('US cup');

    const temp = convertKitchenValue(375, 'f', 'c');
    expect(temp?.formatted).toBe('190.6');
    expect(temp?.unitLabel).toBe('°C');
    expect(temp?.note).toBe('Oven ~190°C');

    expect(convertKitchenValue(32.1, 'f', 'c')?.formatted).toBe('0.1');
    expect(convertKitchenValue(31.95, 'f', 'c')?.formatted).toBe('0');

    const freezer = convertKitchenValue(-18, 'c', 'f');
    expect(freezer?.formatted).toBe('-0.4');
    expect(freezer?.note).toBeUndefined();

    expect(convertKitchenValue(180, 'c', 'g')).toBeNull();
    expect(convertKitchenValue(-2, 'cup', 'g', 'flour_ap')).toBeNull();

    expect(convertKitchenValue(10, 'g', 'kg')?.formatted).toBe('0.01');
    expect(convertKitchenValue(1, 'tsp', 'l')?.formatted).toBe('0.00493');
  });

  it('scaleAmountText scales cleanly across ranges, "to", and hyphenated fractions', () => {
    expect(scaleAmountText('1 1/2', 2)).toBe('3');
    expect(scaleAmountText('1-1/2', 2)).toBe('3');
    expect(scaleAmountText('2-3', 1.5)).toBe('3–4 1/2');
    expect(scaleAmountText('2 to 3', 2)).toBe('4–6');
    expect(scaleAmountText('½', 0.5)).toBe('1/4');
    expect(scaleAmountText('to taste', 2)).toBe('to taste');
    expect(scaleAmountText('0.22', 0.5, 'kg')).toBe('0.11');
    expect(scaleAmountText('1.5', 1.5, 'g')).toBe('2.25');
    expect(scaleAmountText('1 1/2', 1.5, 'cup')).toBe('2 1/4');
  });
});
