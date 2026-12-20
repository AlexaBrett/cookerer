import { useEffect, useState } from 'react';
import { ArrowLeftRight, Scale, Sparkles, X } from 'lucide-react';
import type { IngredientItem } from '../../types/recipe';
import {
  convertKitchenValue,
  formatKitchenNumber,
  INGREDIENT_DENSITIES,
  isCrossMassVolume,
  KITCHEN_UNIT_OPTIONS,
  parseBaseServings,
  parseKitchenNumber,
  scaleAmountText,
  type KitchenUnit,
} from '../../utils/kitchenMath';
import { Button, Card, INPUT_CLS } from '../ui';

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

  useEffect(() => {
    setFactor(1);
    setServingsInput(baseServings ? String(baseServings) : '');
  }, [baseServings]);

  const selectFactor = (next: number) => {
    setFactor(next);
    if (baseServings) setServingsInput(formatKitchenNumber(baseServings * next, false));
  };

  const handleServingsChange = (raw: string) => {
    setServingsInput(raw);
    const parsed = parseKitchenNumber(raw);
    if (baseServings && parsed && parsed > 0 && parsed <= baseServings * 20) {
      setFactor(parsed / baseServings);
    }
  };

  const factorLabel = `${formatKitchenNumber(factor, false)}×`;
  const scaledServingsText = baseServings ? `${formatKitchenNumber(baseServings * factor, false)} servings` : factorLabel;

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
          <label className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
            <span>Servings:</span>
            <input
              type="text"
              inputMode="decimal"
              aria-label="Target servings"
              value={servingsInput}
              onChange={(e) => handleServingsChange(e.target.value)}
              className="w-16 rounded-lg border border-border-warm bg-cream px-2 py-1 text-center font-mono text-xs text-ink focus:border-terracotta focus:bg-white focus:outline-none"
            />
          </label>
        )}
      </div>

      <ul className="max-h-56 divide-y divide-sand overflow-y-auto rounded-xl border border-border-warm bg-cream/60 px-3 py-1 text-xs">
        {ingredients.map((ing) => {
          const scaledAmt = ing.amount.trim() ? scaleAmountText(ing.amount, factor) : '';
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

      {onDraftScaled && Math.abs(factor - 1) >= 0.01 && (
        <div className="flex justify-end">
          <Button
            variant="softTerracotta"
            size="xs"
            icon={<Sparkles className="h-3 w-3" aria-hidden="true" />}
            onClick={() => onDraftScaled(`Scale this recipe to ${scaledServingsText} (${factorLabel}) and adjust ingredient quantities & servings accordingly.`)}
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
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[90px_1fr_auto_1fr]">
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
              <option key={d.id} value={d.id}>{d.label} ({d.gramsPerCup} g/cup)</option>
            ))}
          </select>
        </label>
      )}

      <div className="rounded-xl border border-sage/30 bg-sage-soft/50 px-3.5 py-2.5 text-sm">
        {result ? (
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-mono text-base font-semibold text-ink">
              {amountInput.trim()} {fromUnit === 'c' ? '°C' : fromUnit === 'f' ? '°F' : fromUnit} ={' '}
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
          <div className="flex rounded-lg border border-border-warm bg-cream p-0.5 text-xs font-semibold">
            {([
              { id: 'scale', label: 'Scale Recipe' },
              { id: 'convert', label: 'Unit Converter' },
            ] as const).map((t) => (
              <button
                key={t.id}
                type="button"
                aria-pressed={tab === t.id}
                onClick={() => setTab(t.id)}
                className={`rounded-md px-2.5 py-1 transition ${tab === t.id ? 'bg-ink text-white' : 'text-ink-muted hover:text-ink'}`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        {onClose && (
          <Button variant="ghost" size="iconXs" aria-label="Close kitchen math tools" onClick={onClose} icon={<X className="h-3.5 w-3.5" aria-hidden="true" />} />
        )}
      </div>
      {tab === 'scale' ? (
        <RecipeScalerTab ingredients={ingredients} servings={servings} onDraftScaled={onDraftScaled} />
      ) : (
        <UnitConverterTab />
      )}
    </Card>
  );
}
