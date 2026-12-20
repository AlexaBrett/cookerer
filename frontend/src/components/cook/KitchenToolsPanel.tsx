import { useEffect, useState } from 'react';
import { ArrowLeftRight, Scale, Sparkles, X } from 'lucide-react';
import type { IngredientItem } from '../../types/recipe';
import {
  convertKitchenValue,
  formatKitchenNumber,
  formatUnitLabel,
  INGREDIENT_DENSITIES,
  isCrossMassVolume,
  KITCHEN_UNIT_OPTIONS,
  parseBaseServings,
  parseKitchenNumber,
  scaleAmountText,
  type KitchenUnit,
} from '../../utils/kitchenMath';
import { Button, Card, INPUT_CLS, SegmentedTabs } from '../ui';

const SCALE_PRESETS = [0.5, 1, 1.5, 2, 3] as const;

interface KitchenToolsPanelProps {
  ingredients: IngredientItem[];
  servings?: string;
  onDraftScaled?: (instruction: string) => void;
  onClose?: () => void;
}

function RecipeScalerTab({
  ingredients, servings, onDraftScaled,
}: {
  ingredients: IngredientItem[]; servings?: string; onDraftScaled?: (instruction: string) => void;
}) {
  const baseServings = parseBaseServings(servings);
  const [factor, setFactor] = useState(1);
  const [servingsInput, setServingsInput] = useState(baseServings ? String(baseServings) : '');
  const [servingsInvalid, setServingsInvalid] = useState(false);

  useEffect(() => {
    setFactor(1);
    setServingsInput(baseServings ? String(baseServings) : '');
    setServingsInvalid(false);
  }, [baseServings]);

  const selectFactor = (next: number) => {
    setFactor(next);
    setServingsInvalid(false);
    if (baseServings) setServingsInput(formatKitchenNumber(baseServings * next, false));
  };

  const minServings = baseServings ? baseServings * 0.1 : 0;
  const maxServings = baseServings ? baseServings * 20 : 0;

  const handleServingsChange = (raw: string) => {
    setServingsInput(raw);
    if (!baseServings) return;
    const parsed = parseKitchenNumber(raw);
    if (parsed !== null && parsed >= minServings - 1e-9 && parsed <= maxServings + 1e-9) {
      setFactor(parsed / baseServings);
      setServingsInvalid(false);
    } else {
      setServingsInvalid(true);
    }
  };

  const factorLabel = `${formatKitchenNumber(factor, false)}×`;
  const draftInstruction = baseServings
    ? `Scale this recipe to ${formatKitchenNumber(baseServings * factor, false)} servings (${factorLabel}) and adjust ingredient quantities & servings accordingly.`
    : `Scale this recipe by ${factorLabel} and adjust ingredient quantities accordingly.`;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {SCALE_PRESETS.map((preset) => {
            const active = Math.abs(factor - preset) < 0.01;
            return (
              <button
                key={preset}
                type="button"
                aria-pressed={active}
                onClick={() => selectFactor(preset)}
                className={`rounded-lg border px-2.5 py-1 font-mono text-xs font-semibold transition ${
                  active ? 'border-ink bg-ink text-white' : 'border-border-warm bg-cream text-ink-muted hover:text-ink'
                }`}
              >
                {preset}×
              </button>
            );
          })}
        </div>
        {baseServings && (
          <div className="flex items-center gap-1.5 text-xs text-ink-muted">
            <label className="inline-flex items-center gap-1.5">
              <span>Servings:</span>
              <input
                type="text"
                inputMode="decimal"
                aria-label="Target servings"
                aria-invalid={servingsInvalid}
                value={servingsInput}
                onChange={(e) => handleServingsChange(e.target.value)}
                className={`w-16 rounded-lg border px-2 py-1 text-center font-mono text-xs text-ink focus:bg-white focus:outline-none ${
                  servingsInvalid ? 'border-rose-400 bg-rose-50' : 'border-border-warm bg-cream focus:border-terracotta'
                }`}
              />
            </label>
            {servingsInvalid && (
              <span className="text-[11px] text-rose-700">
                {formatKitchenNumber(minServings, false)}–{formatKitchenNumber(maxServings, false)}
              </span>
            )}
          </div>
        )}
      </div>

      <ul className="max-h-56 divide-y divide-sand overflow-y-auto rounded-xl border border-border-warm bg-cream/60 px-3 py-1 text-xs">
        {ingredients.map((ing) => {
          const scaledAmt = ing.amount.trim() ? scaleAmountText(ing.amount, factor, ing.unit) : '';
          const qty = [scaledAmt, ing.unit].filter(Boolean).join(' ');
          return (
            <li key={ing.id} className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 py-1.5">
              <span>
                {qty && <strong className="font-mono font-semibold text-ink">{qty} </strong>}
                <span className="text-ink">{ing.item}</span>
              </span>
              {ing.notes && <span className="text-right italic text-ink-muted">{ing.notes}</span>}
            </li>
          );
        })}
      </ul>

      {onDraftScaled && Math.abs(factor - 1) >= 0.015 && (
        <div className="flex justify-end">
          <Button
            variant="softTerracotta"
            size="xs"
            disabled={servingsInvalid}
            icon={<Sparkles className="h-3 w-3" aria-hidden="true" />}
            onClick={() => onDraftScaled(draftInstruction)}
          >
            Draft {factorLabel} version
          </Button>
        </div>
      )}
    </div>
  );
}

function UnitConverterTab() {
  const [amountInput, setAmountInput] = useState('1');
  const [fromUnit, setFromUnit] = useState<KitchenUnit>('cup');
  const [toUnit, setToUnit] = useState<KitchenUnit>('g');
  const [densityId, setDensityId] = useState('flour_ap');

  const parsedAmount = parseKitchenNumber(amountInput);
  const needsDensity = isCrossMassVolume(fromUnit, toUnit);
  const result = parsedAmount !== null ? convertKitchenValue(parsedAmount, fromUnit, toUnit, densityId) : null;

  const handleFromChange = (next: KitchenUnit) => {
    setFromUnit(next);
    if ((next === 'c' || next === 'f') && toUnit !== 'c' && toUnit !== 'f') {
      setToUnit(next === 'c' ? 'f' : 'c');
    } else if (next !== 'c' && next !== 'f' && (toUnit === 'c' || toUnit === 'f')) {
      setToUnit(next === 'g' ? 'oz' : 'g');
    }
  };

  const handleToChange = (next: KitchenUnit) => {
    setToUnit(next);
    if ((next === 'c' || next === 'f') && fromUnit !== 'c' && fromUnit !== 'f') {
      setFromUnit(next === 'c' ? 'f' : 'c');
    } else if (next !== 'c' && next !== 'f' && (fromUnit === 'c' || fromUnit === 'f')) {
      setFromUnit(next === 'cup' ? 'g' : 'cup');
    }
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[90px_1fr_auto_1fr] sm:items-center">
        <input
          type="text"
          aria-label="Amount to convert"
          placeholder="1 1/2"
          value={amountInput}
          onChange={(e) => setAmountInput(e.target.value)}
          className={`${INPUT_CLS} font-mono`}
        />
        <select
          aria-label="From unit"
          value={fromUnit}
          onChange={(e) => handleFromChange(e.target.value as KitchenUnit)}
          className={INPUT_CLS}
        >
          {KITCHEN_UNIT_OPTIONS.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
        </select>
        <Button
          variant="secondary"
          size="icon"
          className="justify-self-center"
          aria-label="Swap units"
          onClick={() => { setFromUnit(toUnit); setToUnit(fromUnit); }}
          icon={<ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />}
        />
        <select
          aria-label="To unit"
          value={toUnit}
          onChange={(e) => handleToChange(e.target.value as KitchenUnit)}
          className={INPUT_CLS}
        >
          {KITCHEN_UNIT_OPTIONS.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
        </select>
      </div>

      {needsDensity && (
        <label className="block space-y-1 text-xs text-ink-muted">
          <span className="font-semibold uppercase tracking-wider">Ingredient density</span>
          <select
            aria-label="Ingredient density"
            value={densityId}
            onChange={(e) => setDensityId(e.target.value)}
            className={INPUT_CLS}
          >
            {INGREDIENT_DENSITIES.map((d) => (
              <option key={d.id} value={d.id}>{d.label} ({formatKitchenNumber(d.gramsPerCup, false)} g/US cup)</option>
            ))}
          </select>
        </label>
      )}

      <div className="rounded-xl border border-sage/30 bg-sage-soft/50 px-3.5 py-2.5 text-sm">
        {result ? (
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-mono text-base font-semibold text-ink">
              {amountInput.trim()} {formatUnitLabel(fromUnit)} ={' '}
              <span className="text-sage-deep">{result.formatted} {result.unitLabel}</span>
            </span>
            {result.note && <span className="text-xs text-sage-dark">{result.note}</span>}
          </div>
        ) : (
          <span className="text-xs text-ink-muted">Enter a number or fraction (e.g. 1 1/2, 3/4, 180) to convert.</span>
        )}
      </div>
    </div>
  );
}

export function KitchenToolsPanel({ ingredients, servings, onDraftScaled, onClose }: KitchenToolsPanelProps) {
  const [tab, setTab] = useState<'scale' | 'convert'>('scale');

  return (
    <Card padding="sm" shadow="sm" className="space-y-3 border-sage/30">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Scale className="h-4 w-4 text-sage" aria-hidden="true" />
          <SegmentedTabs
            size="sm"
            value={tab}
            onChange={setTab}
            items={[
              { id: 'scale', label: 'Scale Recipe' },
              { id: 'convert', label: 'Unit Converter' },
            ]}
          />
        </div>
        {onClose && (
          <Button variant="ghost" size="iconXs" aria-label="Close kitchen math tools" onClick={onClose} icon={<X className="h-3.5 w-3.5" aria-hidden="true" />} />
        )}
      </div>
      {/* Keep both tabs mounted so switching between Scale & Convert preserves user input */}
      <div className={tab === 'scale' ? '' : 'hidden'}>
        <RecipeScalerTab ingredients={ingredients} servings={servings} onDraftScaled={onDraftScaled} />
      </div>
      <div className={tab === 'convert' ? '' : 'hidden'}>
        <UnitConverterTab />
      </div>
    </Card>
  );
}
