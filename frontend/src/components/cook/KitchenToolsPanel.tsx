import { useMemo, useState } from 'react';
import { ArrowLeftRight, Scale, X } from 'lucide-react';
import type { IngredientItem } from '../../types/recipe';
import {
  convertKitchenValue,
  formatKitchenNumber,
  formatUnitLabel,
  INGREDIENT_DENSITIES,
  isCrossMassVolume,
  KITCHEN_UNIT_OPTIONS,
  parseKitchenNumber,
  type KitchenUnit,
} from '../../utils/kitchenMath';
import { clampScaleFactor, isScaled, scaleIngredientItem } from '../../utils/recipeScaler';
import { RecipeScaleControls } from '../recipe/RecipeScaleControls';
import { Button, Card, INPUT_CLS, SegmentedTabs } from '../ui';

interface KitchenToolsPanelProps {
  ingredients: IngredientItem[];
  servings?: string;
  scaleFactor?: number;
  onScaleChange?: (factor: number) => void;
  onDraftScaled?: (instruction: string) => void;
  onClose?: () => void;
}

function RecipeScalerTab({
  ingredients, servings, scaleFactor, onScaleChange, onDraftScaled,
}: {
  ingredients: IngredientItem[];
  servings?: string;
  scaleFactor: number;
  onScaleChange: (factor: number) => void;
  onDraftScaled?: (instruction: string) => void;
}) {
  const scaled = isScaled(scaleFactor);
  const displayIngredients = useMemo(
    () => (scaled ? ingredients.map((ing) => scaleIngredientItem(ing, scaleFactor)) : ingredients),
    [ingredients, scaled, scaleFactor]
  );

  return (
    <div className="space-y-3">
      <RecipeScaleControls
        servings={servings}
        scaleFactor={scaleFactor}
        onScaleChange={onScaleChange}
        onDraftScaled={onDraftScaled}
        compact
      />

      <ul className="max-h-56 divide-y divide-sand overflow-y-auto rounded-xl border border-border-warm bg-cream/60 px-3 py-1 text-xs">
        {displayIngredients.map((ing) => {
          const qty = [ing.amount, ing.unit].filter(Boolean).join(' ');
          return (
            <li key={ing.id} className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 py-1.5">
              <span>
                {qty && <strong className={`font-mono font-semibold ${scaled ? 'text-terracotta-dark' : 'text-ink'}`}>{qty} </strong>}
                <span className="text-ink">{ing.item}</span>
              </span>
              {ing.notes && <span className="text-right italic text-ink-muted">{ing.notes}</span>}
            </li>
          );
        })}
      </ul>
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

export function UnitConverterCard({ onClose }: { onClose?: () => void }) {
  return (
    <Card padding="sm" shadow="sm" className="space-y-3 border-sage/30">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-ink-muted">
          <ArrowLeftRight className="h-4 w-4 text-sage" aria-hidden="true" />
          <span>Unit Converter</span>
        </div>
        {onClose && (
          <Button variant="ghost" size="iconXs" aria-label="Close unit converter" onClick={onClose} icon={<X className="h-3.5 w-3.5" aria-hidden="true" />} />
        )}
      </div>
      <UnitConverterTab />
    </Card>
  );
}

export function KitchenToolsPanel({
  ingredients, servings, scaleFactor, onScaleChange, onDraftScaled, onClose,
}: KitchenToolsPanelProps) {
  const [tab, setTab] = useState<'scale' | 'convert'>('scale');
  const [localScale, setLocalScale] = useState(1);
  const isControlled = onScaleChange !== undefined;
  const effectiveScale = isControlled ? (scaleFactor ?? 1) : localScale;
  const handleScaleChange = isControlled ? onScaleChange : (f: number) => setLocalScale(clampScaleFactor(f));

  return (
    <Card padding="sm" shadow="sm" className="space-y-3 border-sage/30">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Scale className="h-4 w-4 text-sage" aria-hidden="true" />
          <SegmentedTabs
            size="sm"
            ariaLabel="Kitchen tool"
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
        <RecipeScalerTab
          ingredients={ingredients}
          servings={servings}
          scaleFactor={effectiveScale}
          onScaleChange={handleScaleChange}
          onDraftScaled={onDraftScaled}
        />
      </div>
      <div className={tab === 'convert' ? '' : 'hidden'}>
        <UnitConverterTab />
      </div>
    </Card>
  );
}
