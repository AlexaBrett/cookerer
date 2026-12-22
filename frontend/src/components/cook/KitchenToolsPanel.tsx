import { useMemo, useState } from 'react';
import { ActionIcon, NativeSelect, Paper, SegmentedControl, TextInput } from '@mantine/core';
import { ArrowLeftRight, Scale, X } from 'lucide-react';
import type { IngredientItem } from '../../types/recipe';
import {
  convertKitchenValue,
  formatKitchenNumber,
  formatUnitLabel,
  INGREDIENT_DENSITIES,
  isCrossMassVolume,
  KITCHEN_UNIT_OPTIONS,
  type KitchenUnit,
} from '../../utils/kitchenMath';
import { clampScaleFactor, isScaled, scaleIngredientItem } from '../../utils/recipeScaler';
import { parseScaleNumberInput } from '../../utils/scaleFormat';
import { RecipeScaleControls } from '../recipe/RecipeScaleControls';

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

  const parsedAmount = parseScaleNumberInput(amountInput);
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
        <TextInput
          aria-label="Amount to convert"
          placeholder="1 1/2"
          value={amountInput}
          onChange={(e) => setAmountInput(e.currentTarget.value)}
          classNames={{ input: 'font-mono' }}
        />
        <NativeSelect
          aria-label="From unit"
          value={fromUnit}
          onChange={(e) => handleFromChange(e.currentTarget.value as KitchenUnit)}
          data={KITCHEN_UNIT_OPTIONS.map((u) => ({ value: u.id, label: u.label }))}
        />
        <ActionIcon
          variant="default"
          size="lg"
          className="justify-self-center"
          aria-label="Swap units"
          onClick={() => { setFromUnit(toUnit); setToUnit(fromUnit); }}
        >
          <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
        </ActionIcon>
        <NativeSelect
          aria-label="To unit"
          value={toUnit}
          onChange={(e) => handleToChange(e.currentTarget.value as KitchenUnit)}
          data={KITCHEN_UNIT_OPTIONS.map((u) => ({ value: u.id, label: u.label }))}
        />
      </div>

      {needsDensity && (
        <NativeSelect
          label="Ingredient density"
          aria-label="Ingredient density"
          value={densityId}
          onChange={(e) => setDensityId(e.currentTarget.value)}
          data={INGREDIENT_DENSITIES.map((d) => ({ value: d.id, label: `${d.label} (${formatKitchenNumber(d.gramsPerCup, false)} g/US cup)` }))}
        />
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
    <Paper withBorder p="md" shadow="sm" className="space-y-3 border-sage/30">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-ink-muted">
          <ArrowLeftRight className="h-4 w-4 text-sage" aria-hidden="true" />
          <span>Unit Converter</span>
        </div>
        {onClose && (
          <ActionIcon variant="subtle" color="ink" size="sm" aria-label="Close unit converter" onClick={onClose}>
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </ActionIcon>
        )}
      </div>
      <UnitConverterTab />
    </Paper>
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
    <Paper withBorder p="md" shadow="sm" className="space-y-3 border-sage/30">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Scale className="h-4 w-4 text-sage" aria-hidden="true" />
          <SegmentedControl
            size="xs"
            aria-label="Kitchen tool"
            value={tab}
            onChange={(v) => setTab(v as 'scale' | 'convert')}
            data={[
              { value: 'scale', label: 'Scale Recipe' },
              { value: 'convert', label: 'Unit Converter' },
            ]}
          />
        </div>
        {onClose && (
          <ActionIcon variant="subtle" color="ink" size="sm" aria-label="Close kitchen math tools" onClick={onClose}>
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </ActionIcon>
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
    </Paper>
  );
}
