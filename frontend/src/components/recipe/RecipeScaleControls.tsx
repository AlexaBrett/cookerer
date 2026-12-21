import { useEffect, useId, useState } from 'react';
import { Minus, Plus, RotateCcw, Sparkles } from 'lucide-react';
import { formatKitchenNumber, parseBaseServings, parseKitchenNumber } from '../../utils/kitchenMath';
import {
  formatScaleFactor,
  isScaled,
  MAX_SCALE_FACTOR,
  MIN_SCALE_FACTOR,
  SCALE_PRESETS,
  stepTargetServings,
} from '../../utils/recipeScaler';
import { Button } from '../ui';

interface RecipeScaleControlsProps {
  servings?: string;
  scaleFactor: number;
  onScaleChange: (factor: number) => void;
  onDraftScaled?: (instruction: string) => void;
  compact?: boolean;
}

const PRESET_EPS = 1e-4;

export function buildDraftScaleInstruction(factor: number, baseServings: number | null): string {
  const factorLabel = formatScaleFactor(factor);
  return baseServings
    ? `Scale this recipe to ${formatKitchenNumber(baseServings * factor, false)} servings (${factorLabel}) and adjust ingredient quantities & servings accordingly.`
    : `Scale this recipe by ${factorLabel} and adjust ingredient quantities accordingly.`;
}

function isPartialNumberDraft(raw: string): boolean {
  const s = raw.trim();
  return s === '' || /^(?:\d+\.?|\d+\s+\d*\/?|\d+\/|\.\d*)$/.test(s);
}

function ServingsStepper({
  baseServings, scaleFactor, syncSeq, onScaleChange, onInvalidChange,
}: {
  baseServings: number; scaleFactor: number; syncSeq: number;
  onScaleChange: (factor: number) => void; onInvalidChange: (invalid: boolean) => void;
}) {
  const errorId = useId();
  const minServings = baseServings * MIN_SCALE_FACTOR;
  const maxServings = baseServings * MAX_SCALE_FACTOR;
  const current = baseServings * scaleFactor;
  const formattedCurrent = formatKitchenNumber(current, false);

  const [raw, setRaw] = useState(formattedCurrent);
  const [editing, setEditing] = useState(false);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    if (!editing) {
      setRaw(formattedCurrent);
      setInvalid(false);
      onInvalidChange(false);
    }
  }, [formattedCurrent, editing, onInvalidChange]);

  useEffect(() => {
    setRaw(formattedCurrent);
    setInvalid(false);
    onInvalidChange(false);
  }, [syncSeq, baseServings, onInvalidChange]);

  const handleChange = (next: string) => {
    setRaw(next);
    const parsed = parseKitchenNumber(next);
    if (parsed !== null && parsed >= minServings - 1e-9 && parsed <= maxServings + 1e-9) {
      onScaleChange(parsed / baseServings);
      setInvalid(false);
      onInvalidChange(false);
      return;
    }
    const isErr = !isPartialNumberDraft(next);
    setInvalid(isErr);
    onInvalidChange(isErr);
  };

  const reconcile = () => {
    setEditing(false);
    setRaw(formattedCurrent);
    setInvalid(false);
    onInvalidChange(false);
  };

  const handleStep = (delta: 1 | -1) => {
    const nextServings = stepTargetServings(current, delta, minServings, maxServings);
    const nextFactor = nextServings / baseServings;
    onScaleChange(nextFactor);
    setRaw(formatKitchenNumber(nextServings, false));
    setInvalid(false);
    onInvalidChange(false);
  };

  return (
    <div className="flex items-center gap-1 text-xs text-ink-muted">
      <span className="mr-0.5 hidden sm:inline">Servings:</span>
      <button
        type="button"
        aria-label="Decrease servings"
        disabled={current <= minServings + 1e-6}
        onClick={() => handleStep(-1)}
        className="flex h-7 w-7 items-center justify-center rounded-lg border border-border-warm bg-white text-ink transition hover:bg-sand disabled:opacity-40"
      >
        <Minus className="h-3 w-3" aria-hidden="true" />
      </button>
      <input
        type="text"
        inputMode="decimal"
        aria-label="Target servings"
        aria-invalid={invalid}
        aria-describedby={invalid ? errorId : undefined}
        value={raw}
        onFocus={() => setEditing(true)}
        onBlur={reconcile}
        onKeyDown={(e) => { if (e.key === 'Escape') { reconcile(); e.currentTarget.blur(); } }}
        onChange={(e) => handleChange(e.target.value)}
        className={`h-7 w-14 rounded-lg border px-1.5 text-center font-mono text-xs font-semibold text-ink focus:bg-white focus:outline-none ${
          invalid ? 'border-rose-400 bg-rose-50' : 'border-border-warm bg-white focus:border-terracotta'
        }`}
      />
      <button
        type="button"
        aria-label="Increase servings"
        disabled={current >= maxServings - 1e-6}
        onClick={() => handleStep(1)}
        className="flex h-7 w-7 items-center justify-center rounded-lg border border-border-warm bg-white text-ink transition hover:bg-sand disabled:opacity-40"
      >
        <Plus className="h-3 w-3" aria-hidden="true" />
      </button>
      {invalid && (
        <span id={errorId} role="alert" className="ml-1 text-[11px] text-rose-700">
          {formatKitchenNumber(minServings, false)}–{formatKitchenNumber(maxServings, false)}
        </span>
      )}
    </div>
  );
}

function MultiplierInput({
  scaleFactor, syncSeq, onScaleChange, onInvalidChange,
}: {
  scaleFactor: number; syncSeq: number;
  onScaleChange: (factor: number) => void; onInvalidChange: (invalid: boolean) => void;
}) {
  const errorId = useId();
  const formatted = formatScaleFactor(scaleFactor).replace(/×$/, '');
  const [raw, setRaw] = useState(formatted);
  const [editing, setEditing] = useState(false);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    if (!editing) {
      setRaw(formatted);
      setInvalid(false);
      onInvalidChange(false);
    }
  }, [formatted, editing, onInvalidChange]);

  useEffect(() => {
    setRaw(formatted);
    setInvalid(false);
    onInvalidChange(false);
  }, [syncSeq, onInvalidChange]);

  const handleChange = (next: string) => {
    setRaw(next);
    const parsed = parseKitchenNumber(next);
    if (parsed !== null && parsed >= MIN_SCALE_FACTOR - 1e-9 && parsed <= MAX_SCALE_FACTOR + 1e-9) {
      onScaleChange(parsed);
      setInvalid(false);
      onInvalidChange(false);
      return;
    }
    const isErr = !isPartialNumberDraft(next);
    setInvalid(isErr);
    onInvalidChange(isErr);
  };

  const reconcile = () => {
    setEditing(false);
    setRaw(formatted);
    setInvalid(false);
    onInvalidChange(false);
  };

  return (
    <div className="flex items-center gap-1 text-xs text-ink-muted">
      <label className="inline-flex items-center gap-1">
        <span className="hidden sm:inline">Scale:</span>
        <input
          type="text"
          inputMode="decimal"
          aria-label="Custom scale multiplier"
          aria-invalid={invalid}
          aria-describedby={invalid ? errorId : undefined}
          value={raw}
          onFocus={() => setEditing(true)}
          onBlur={reconcile}
          onKeyDown={(e) => { if (e.key === 'Escape') { reconcile(); e.currentTarget.blur(); } }}
          onChange={(e) => handleChange(e.target.value)}
          className={`h-7 w-14 rounded-lg border px-1.5 text-center font-mono text-xs font-semibold text-ink focus:bg-white focus:outline-none ${
            invalid ? 'border-rose-400 bg-rose-50' : 'border-border-warm bg-white focus:border-terracotta'
          }`}
        />
        <span className="font-mono font-semibold text-ink">×</span>
      </label>
      {invalid && (
        <span id={errorId} role="alert" className="text-[11px] text-rose-700">
          {MIN_SCALE_FACTOR}–{MAX_SCALE_FACTOR}×
        </span>
      )}
    </div>
  );
}

export function RecipeScaleControls({
  servings, scaleFactor, onScaleChange, onDraftScaled, compact = false,
}: RecipeScaleControlsProps) {
  const baseServings = parseBaseServings(servings);
  const [inputInvalid, setInputInvalid] = useState(false);
  const [syncSeq, setSyncSeq] = useState(0);
  const scaled = isScaled(scaleFactor);

  const selectPreset = (preset: number) => {
    onScaleChange(preset);
    setSyncSeq((n) => n + 1);
  };

  return (
    <div className={`space-y-2 rounded-xl border px-3 py-2 transition ${
      scaled ? 'border-terracotta/35 bg-terracotta-soft/35' : 'border-border-warm bg-cream/70'
    }`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Recipe scale presets">
          {SCALE_PRESETS.map((preset) => {
            const active = Math.abs(scaleFactor - preset) < PRESET_EPS;
            return (
              <button
                key={preset}
                type="button"
                aria-pressed={active}
                onClick={() => selectPreset(preset)}
                className={`rounded-lg border px-2 py-1 font-mono text-xs font-semibold transition ${
                  active
                    ? (preset === 1 ? 'border-ink bg-ink text-white' : 'border-terracotta bg-terracotta text-white')
                    : 'border-border-warm bg-white text-ink-muted hover:text-ink'
                }`}
              >
                {preset}×
              </button>
            );
          })}
        </div>

        {baseServings ? (
          <ServingsStepper
            baseServings={baseServings}
            scaleFactor={scaleFactor}
            syncSeq={syncSeq}
            onScaleChange={onScaleChange}
            onInvalidChange={setInputInvalid}
          />
        ) : (
          <MultiplierInput
            scaleFactor={scaleFactor}
            syncSeq={syncSeq}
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
              variant="secondary"
              size="xs"
              onClick={() => selectPreset(1)}
              icon={<RotateCcw className="h-3 w-3" aria-hidden="true" />}
            >
              Reset 1×
            </Button>
            {onDraftScaled && (
              <Button
                variant="softTerracotta"
                size="xs"
                disabled={inputInvalid}
                icon={<Sparkles className="h-3 w-3" aria-hidden="true" />}
                onClick={() => onDraftScaled(buildDraftScaleInstruction(scaleFactor, baseServings))}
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
