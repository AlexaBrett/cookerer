import type { ReactNode } from 'react';
import { Alert, Badge, Button, Paper, Progress } from '@mantine/core';
import { ArrowRight, Sparkles } from 'lucide-react';
import type { IngredientItem, PrepTaskItem } from '../../types/recipe';
import type { IngredientBowlBadge, PrepBowlGroup } from '../../utils/prepBowls';
import { formatScaleFactor, isScaled } from '../../utils/recipeScaler';
import { PrepBowlGrid } from '../PrepBowlGrid';
import { BowlPill, CheckRow, EmptyState } from '../ui';

interface CookPrepStageProps {
  scaleFactor?: number;
  prepPercent: number;
  prepError: string | null;
  savePrepButton: ReactNode;
  canGeneratePrep: boolean;
  generatingPrep: boolean;
  savingPrep?: boolean;
  onGeneratePrep: () => void;
  effectivePrepTasks: PrepTaskItem[];
  prepBowlGroups: PrepBowlGroup[];
  hasBowls: boolean;
  checkedPrep: Record<string, boolean>;
  checkedIngredients: Record<string, boolean>;
  groupedIngredients: [string, IngredientItem[]][];
  ingredientBowls: Map<string, IngredientBowlBadge[]>;
  onTogglePrepTask: (taskId: string) => void;
  onToggleBowlTasks: (taskIds: string[], checked: boolean) => void;
  onToggleIngredient: (ingId: string) => void;
  onStartCookSteps: () => void;
}

export function CookPrepStage({
  scaleFactor = 1, prepPercent, prepError, savePrepButton, canGeneratePrep, generatingPrep, savingPrep = false, onGeneratePrep,
  effectivePrepTasks, prepBowlGroups, hasBowls, checkedPrep, checkedIngredients,
  groupedIngredients, ingredientBowls, onTogglePrepTask, onToggleBowlTasks, onToggleIngredient,
  onStartCookSteps,
}: CookPrepStageProps) {
  const scaled = isScaled(scaleFactor);
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Paper withBorder p="md" className="border-sage/25 bg-sage-soft">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-xl font-semibold text-ink">Prepare First</h3>
            <p className="text-sm text-sage-dark">Measure ingredients and finish chopping before turning on the heat.</p>
          </div>
          <div className="text-right font-mono text-sm font-semibold text-sage-dark">{prepPercent}% ready</div>
        </div>
        <Progress aria-label="Preparation readiness" value={prepPercent} color="sage" size="md" radius="xl" className="mt-3" />
      </Paper>

      {prepError && <Alert color="red" role="alert">{prepError}</Alert>}

      <div className="grid gap-6 lg:grid-cols-2">
        <Paper component="section" withBorder p="md" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-display text-lg font-semibold text-ink">Prep Tasks</h4>
            <div className="flex items-center gap-1.5">
              {savePrepButton}
              {canGeneratePrep && (
                <Button variant="light" color="sage" size="compact-xs" onClick={onGeneratePrep} disabled={generatingPrep || savingPrep} aria-busy={generatingPrep || undefined} leftSection={<Sparkles className="h-3.5 w-3.5" />}>
                  {generatingPrep ? 'Organizing prep...' : 'Generate with AI'}
                </Button>
              )}
            </div>
          </div>
          {effectivePrepTasks.length === 0 ? (
            <EmptyState p="md" size="sm">
              No separate prep tasks listed. Check off your ingredients on the right, or click <strong>Generate with AI</strong> to build a color-coded prep bowl checklist.
            </EmptyState>
          ) : (
            <PrepBowlGrid groups={prepBowlGroups} hasBowls={hasBowls} tasks={effectivePrepTasks} checkedMap={checkedPrep} onToggleTask={onTogglePrepTask} onToggleBowl={onToggleBowlTasks} />
          )}
        </Paper>

        <Paper component="section" withBorder p="md" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-display text-lg font-semibold text-ink">Gather &amp; Measure Ingredients</h4>
            {scaled && <Badge variant="light" color="terracotta" size="sm" className="font-mono">{formatScaleFactor(scaleFactor)}</Badge>}
          </div>
          {groupedIngredients.map(([group, items]) => (
            <div key={group} className="space-y-2">
              {groupedIngredients.length > 1 && <h5 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">{group}</h5>}
              <ul className="space-y-1.5">
                {items.map((ing) => {
                  const done = !!checkedIngredients[ing.id];
                  const qty = [ing.amount, ing.unit].filter(Boolean).join(' ');
                  const bowls = ingredientBowls.get(ing.id) ?? [];
                  return (
                    <li key={ing.id}>
                      <CheckRow checked={done} onToggle={() => onToggleIngredient(ing.id)}>
                        <span className={`block text-base ${done ? 'line-through' : ''}`}>
                          {qty && <strong className={`font-semibold ${scaled && !done ? 'text-terracotta-dark' : ''}`}>{qty} </strong>}
                          {ing.item}
                          {ing.notes && <span className="text-sm text-ink-muted"> — {ing.notes}</span>}
                        </span>
                        {bowls.length > 0 && (
                          <span className="mt-1 flex flex-wrap gap-1">
                            {bowls.map((b) => <BowlPill key={b.key} name={b.name} bowlLetter={b.bowlLetter} theme={b.theme} />)}
                          </span>
                        )}
                      </CheckRow>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </Paper>
      </div>

      <div className="flex justify-end pt-2">
        <Button size="lg" radius="lg" onClick={onStartCookSteps} rightSection={<ArrowRight className="h-5 w-5" />}>
          {prepPercent === 100 ? 'All Prepped — Start Cooking' : 'Start Cooking Steps'}
        </Button>
      </div>
    </div>
  );
}
