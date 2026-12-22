import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { ActionIcon, Button } from '@mantine/core';
import { Minus, Plus, RotateCcw, Sparkles } from 'lucide-react';
import { formatKitchenNumber } from '../../utils/kitchenMath';
import {
  extractPrimaryServings,
  formatScaleFactor,
  isScaled,
  MAX_SCALE_FACTOR,
  MIN_SCALE_FACTOR,
  parseScaleNumberInput,
  SCALE_PRESETS,
  scaleServingsText,
  stepTargetServings,
} from '../../utils/recipeScaler';

interface RecipeScaleControlsProps {
  servings?: string;
  scaleFactor: number;
  onScaleChange: (factor: number) => void;
  onDraftScaled?: (instruction: string) => void;
  compact?: boolean;
}

const PRESET_EPS = 1e-4;

function buildDraftScaleInstruction(factor: number, servings?: string): string {
  const factorLabel = formatScaleFactor(factor);
  const scaledYield = servings?.trim() ? scaleServingsText(servings.trim(), factor) : '';
  if (scaledYield && scaledYield !== servings?.trim()) {
    return `Scale this recipe by ${factorLabel} (to ${scaledYield}) and adjust ingredient quantities & servings accordingly.`;
  }
  return `Scale this recipe by ${factorLabel} and adjust ingredient quantities accordingly.`;
}

function isPartialNumberDraft(raw: string, parsed: number | null, min: number, max: number): boolean {
  const s = raw.trim();
  if (s === '' || s === '.' || /^0(?:\.0*)?$/.test(s)) return true;
  if (parsed !== null) {
    if (parsed > max + 1e-9) return false;
    return parsed > 0 && parsed < min && !s.includes('.') && !s.includes('/') && parsed * 10 <= max;
  }
  const partialMatch = s.match(/^(\d+)(?:\.|\s+\d*\/?|\/)$/);
  return Boolean(partialMatch && Number(partialMatch[1]) <= max + 1e-9);
}

function useScaleDraftInput({
  formattedValue, min, max, resetKey, onCommitValue, onInvalidChange,
}: {
  formattedValue: string; min: number; max: number; resetKey: string | number;
  onCommitValue: (value: number) => void; onInvalidChange: (invalid: boolean) => void;
}) {
  const [raw, setRaw] = useState(formattedValue);
  const [editing, setEditing] = useState(false);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    setEditing(false);
    setRaw(formattedValue);
    setInvalid(false);
    onInvalidChange(false);
  }, [resetKey, onInvalidChange]);

  useEffect(() => {
    if (!editing) {
      setRaw(formattedValue);
      setInvalid(false);
      onInvalidChange(false);
    }
  }, [formattedValue, editing, onInvalidChange]);

  const handleChange = (next: string) => {
    setRaw(next);
    const parsed = parseScaleNumberInput(next);
    if (parsed !== null && parsed >= min - 1e-9 && parsed <= max + 1e-9) {
      onCommitValue(parsed);
      setInvalid(false);
      onInvalidChange(false);
      return;
    }
    const isErr = !isPartialNumberDraft(next, parsed, min, max);
    setInvalid(isErr);
    onInvalidChange(isErr);
  };

  const reconcile = (overrideText?: string) => {
    setEditing(false);
    setRaw(overrideText ?? formattedValue);
    setInvalid(false);
    onInvalidChange(false);
  };

  const dirtyOrInvalid = raw !== formattedValue || invalid;

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && dirtyOrInvalid) {
      e.preventDefault();
      e.stopPropagation();
      setRaw(formattedValue);
      setInvalid(false);
      onInvalidChange(false);
    }
  };

  return { raw, invalid, dirtyOrInvalid, onFocus: () => setEditing(true), onBlur: () => reconcile(), handleChange, handleKeyDown, reconcile };
}

function ScaleNumberInput({
  label, errorId, draft,
}: {
  label: string;
  errorId: string;
  draft: ReturnType<typeof useScaleDraftInput>;
}) {
  const toneCls = draft.invalid
    ? 'border-rose-400 bg-rose-50 focus:border-rose-400'
    : 'border-border-warm bg-white focus:border-terracotta';
  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={label}
      aria-invalid={draft.invalid}
      aria-describedby={draft.invalid ? errorId : undefined}
      data-mantine-stop-propagation={draft.dirtyOrInvalid ? 'true' : undefined}
      value={draft.raw}
      onFocus={draft.onFocus}
      onBlur={draft.onBlur}
      onKeyDown={draft.handleKeyDown}
      onChange={(e) => draft.handleChange(e.target.value)}
      className={`h-7 w-14 rounded-lg border px-1.5 text-center font-mono text-xs font-semibold text-ink focus-ring ${toneCls}`}
    />
  );
}

function ServingsStepper({
  baseServings, scaleFactor, onScaleChange, onInvalidChange,
}: {
  baseServings: number; scaleFactor: number;
  onScaleChange: (factor: number) => void; onInvalidChange: (invalid: boolean) => void;
}) {
  const errorId = useId();
  const minServings = baseServings * MIN_SCALE_FACTOR;
  const maxServings = baseServings * MAX_SCALE_FACTOR;
  const current = baseServings * scaleFactor;
  const draft = useScaleDraftInput({
    formattedValue: formatKitchenNumber(current, false),
    min: minServings,
    max: maxServings,
    resetKey: baseServings,
    onCommitValue: (servingsVal) => onScaleChange(servingsVal / baseServings),
    onInvalidChange,
  });

  const handleStep = (delta: 1 | -1) => {
    const nextServings = stepTargetServings(current, delta, minServings, maxServings);
    onScaleChange(nextServings / baseServings);
    draft.reconcile(formatKitchenNumber(nextServings, false));
  };

  return (
    <div className="flex items-center gap-1 text-xs text-ink-muted">
      <span className="mr-0.5 hidden sm:inline">Servings:</span>
      <ActionIcon
        variant="default"
        size="sm"
        aria-label="Decrease servings"
        disabled={current <= minServings + 1e-6}
        onClick={() => handleStep(-1)}
      >
        <Minus className="h-3 w-3" aria-hidden="true" />
      </ActionIcon>
      <ScaleNumberInput label="Target servings" errorId={errorId} draft={draft} />
      <ActionIcon
        variant="default"
        size="sm"
        aria-label="Increase servings"
        disabled={current >= maxServings - 1e-6}
        onClick={() => handleStep(1)}
      >
        <Plus className="h-3 w-3" aria-hidden="true" />
      </ActionIcon>
      {draft.invalid && (
        <span id={errorId} role="alert" className="ml-1 text-2xs text-rose-700">
          Enter {formatKitchenNumber(minServings, false)}–{formatKitchenNumber(maxServings, false)}
        </span>
      )}
    </div>
  );
}

function MultiplierInput({
  scaleFactor, onScaleChange, onInvalidChange,
}: {
  scaleFactor: number;
  onScaleChange: (factor: number) => void; onInvalidChange: (invalid: boolean) => void;
}) {
  const errorId = useId();
  const draft = useScaleDraftInput({
    formattedValue: formatScaleFactor(scaleFactor).replace(/×$/, ''),
    min: MIN_SCALE_FACTOR,
    max: MAX_SCALE_FACTOR,
    resetKey: 'multiplier',
    onCommitValue: onScaleChange,
    onInvalidChange,
  });

  return (
    <div className="flex items-center gap-1 text-xs text-ink-muted">
      <label className="inline-flex items-center gap-1">
        <span className="hidden sm:inline">Scale:</span>
        <ScaleNumberInput label="Custom scale multiplier" errorId={errorId} draft={draft} />
        <span className="font-mono font-semibold text-ink">×</span>
      </label>
      {draft.invalid && (
        <span id={errorId} role="alert" className="text-2xs text-rose-700">
          Enter {MIN_SCALE_FACTOR}–{MAX_SCALE_FACTOR}×
        </span>
      )}
    </div>
  );
}

export function RecipeScaleControls({
  servings, scaleFactor, onScaleChange, onDraftScaled, compact = false,
}: RecipeScaleControlsProps) {
  const baseServings = extractPrimaryServings(servings);
  const [inputInvalid, setInputInvalid] = useState(false);
  const scaled = isScaled(scaleFactor);

  return (
    <div className={`space-y-2 rounded-xl border px-3 py-2 transition ${
      scaled ? 'border-terracotta/35 bg-terracotta-soft/35' : 'border-border-warm bg-cream/70'
    }`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Recipe scale presets">
          {SCALE_PRESETS.map((preset) => {
            const active = Math.abs(scaleFactor - preset) < PRESET_EPS;
            return (
              <Button
                key={preset}
                variant={active ? 'filled' : 'default'}
                color={active ? (preset === 1 ? 'ink.9' : 'terracotta') : undefined}
                size="compact-xs"
                aria-pressed={active}
                onClick={() => onScaleChange(preset)}
                className="font-mono"
              >
                {preset}×
              </Button>
            );
          })}
        </div>

        {baseServings ? (
          <ServingsStepper
            baseServings={baseServings}
            scaleFactor={scaleFactor}
            onScaleChange={onScaleChange}
            onInvalidChange={setInputInvalid}
          />
        ) : (
          <MultiplierInput
            scaleFactor={scaleFactor}
            onScaleChange={onScaleChange}
            onInvalidChange={setInputInvalid}
          />
        )}
      </div>

      {scaled && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-terracotta/20 pt-1.5 text-xs">
          <span className="font-medium text-terracotta-dark">
            Viewing at <strong className="font-mono">{formatScaleFactor(scaleFactor)}</strong>
            {!compact && <span className="font-normal text-ink-muted"> · temporary scale (saved version unchanged)</span>}
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              variant="default"
              size="compact-xs"
              onClick={() => onScaleChange(1)}
              leftSection={<RotateCcw className="h-3 w-3" aria-hidden="true" />}
            >
              Reset 1×
            </Button>
            {onDraftScaled && (
              <Button
                variant="light"
                color="terracotta"
                size="compact-xs"
                disabled={inputInvalid}
                leftSection={<Sparkles className="h-3 w-3" aria-hidden="true" />}
                onClick={() => onDraftScaled(buildDraftScaleInstruction(scaleFactor, servings))}
              >
                Save as new version
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
