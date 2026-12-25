import { useState, type ReactNode } from 'react';
import { Alert, Badge, Button, Paper } from '@mantine/core';
import { ListChecks, Sparkles } from 'lucide-react';
import type { TimerState } from '../../hooks/useKitchenTimer';
import type { IngredientItem, ModeSyncStale, PrepTaskItem, StepItem } from '../../types/recipe';
import { computeCookStepProgress } from '../../utils/cookContext';
import { formatPrepMinutes, type IngredientBowlBadge, type PrepAsYouGoPlan, type PrepBowlGroup } from '../../utils/prepBowls';
import { formatScaleFactor, isScaled } from '../../utils/recipeScaler';
import { CheckablePrepTaskList } from '../InlinePrepList';
import { BowlPill } from '../ui';
import { CookStepCard } from './CookStepCard';

interface CookStepsStageProps {
  scaleFactor?: number;
  ingredients: IngredientItem[];
  activeSteps: StepItem[];
  effectivePrepTasks: PrepTaskItem[];
  miseEnPlaceEnabled: boolean;
  useCookbookProse: boolean;
  modeSyncStale?: ModeSyncStale;
  prepUnsaved: boolean;
  prepError: string | null;
  hasParityWarning?: boolean;
  savePrepButton: ReactNode;
  canGeneratePrep: boolean;
  generatingPrep: boolean;
  savingPrep?: boolean;
  onGeneratePrep: () => void;
  prepAsYouGoPlan: PrepAsYouGoPlan;
  ingredientBowls: Map<string, IngredientBowlBadge[]>;
  bowlByLetter: Map<string, PrepBowlGroup>;
  checkedPrep: Record<string, boolean>;
  checkedSteps: Record<string, boolean>;
  timers: Record<string, TimerState>;
  onTogglePrepTask: (taskId: string) => void;
  onToggleStep: (stepId: string) => void;
  onToggleTimer: (stepId: string, minutes: number) => void;
  onResetTimer: (stepId: string, minutes: number) => void;
  onDismissRingingTimer: (stepId: string) => void;
}

function UpfrontPrepHint({ plan, hasTasks, canGeneratePrep }: { plan: PrepAsYouGoPlan; hasTasks: boolean; canGeneratePrep: boolean }) {
  if (!hasTasks) return null;
  if (plan.hasSchedule && !plan.hasPassiveGaps) {
    return <p className="text-xs text-sage-dark">Fast active cook — no safe idle timer gaps, so all prep stays upfront.</p>;
  }
  if (!plan.hasSchedule && plan.hasPassiveGaps && canGeneratePrep) {
    return <p className="text-xs text-sage-dark">Click <strong>Plan Prep-as-You-Go with AI</strong> to move lighter prep into safe simmering or roasting gaps automatically.</p>;
  }
  return null;
}

function UpfrontPrepCard({
  plan, checkedPrep, savePrepButton, canGeneratePrep, generatingPrep, savingPrep = false, onGeneratePrep, onTogglePrepTask,
}: {
  plan: PrepAsYouGoPlan; checkedPrep: Record<string, boolean>; savePrepButton: ReactNode;
  canGeneratePrep: boolean; generatingPrep: boolean; savingPrep?: boolean; onGeneratePrep: () => void; onTogglePrepTask: (id: string) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const doneUpfrontCount = plan.upfrontTasks.filter((t) => checkedPrep[t.id]).length;
  const hasTasks = plan.upfrontTasks.length > 0;
  const emptyMessage = plan.duringStepTasks.size > 0
    ? 'No heavy upfront prep needed — your prep is tucked safely into cooking gaps below.'
    : 'No prep tasks listed. Check Quick Peek Ingredients or plan with AI.';

  return (
    <Paper component="section" withBorder p="md" className="space-y-3 border-sage/25 bg-sage-soft/60">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ListChecks className="h-4 w-4 text-sage" />
          <h4 className="font-display text-base font-semibold text-ink">Before You Start</h4>
          <Badge variant="light" color="sage" size="sm" className="font-mono">{doneUpfrontCount}/{plan.upfrontTasks.length}</Badge>
          {plan.upfrontMinutes > 0 && <Badge variant="light" color="sage" size="sm" className="font-mono">~{formatPrepMinutes(plan.upfrontMinutes)} upfront</Badge>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {savePrepButton}
          {canGeneratePrep && !plan.hasSchedule && (
            <Button variant="light" color="sage" size="compact-xs" onClick={onGeneratePrep} disabled={generatingPrep || savingPrep} aria-busy={generatingPrep || undefined} leftSection={<Sparkles className="h-3.5 w-3.5" />}>
              {generatingPrep ? 'Planning...' : 'Plan Prep-as-You-Go with AI'}
            </Button>
          )}
          {hasTasks && (
            <Button variant="subtle" color="ink" size="compact-xs" aria-expanded={!collapsed} onClick={() => setCollapsed((v) => !v)}>
              {collapsed ? 'Show' : 'Hide'}
            </Button>
          )}
        </div>
      </div>
      <UpfrontPrepHint plan={plan} hasTasks={hasTasks} canGeneratePrep={canGeneratePrep} />
      {!collapsed && (hasTasks ? (
        <CheckablePrepTaskList tasks={plan.upfrontTasks} checkedMap={checkedPrep} bowlBadgeByTaskId={plan.bowlBadgeByTaskId} onToggle={onTogglePrepTask} showAdvanceBadge />
      ) : (
        <p className="text-xs text-sage-dark">{emptyMessage}</p>
      ))}
    </Paper>
  );
}

export function CookStepsStage({
  scaleFactor = 1, ingredients, activeSteps, effectivePrepTasks, miseEnPlaceEnabled, useCookbookProse, modeSyncStale,
  prepUnsaved, prepError, hasParityWarning = false, savePrepButton, canGeneratePrep, generatingPrep, savingPrep = false, onGeneratePrep,
  prepAsYouGoPlan, ingredientBowls, bowlByLetter, checkedPrep, checkedSteps, timers,
  onTogglePrepTask, onToggleStep, onToggleTimer, onResetTimer, onDismissRingingTimer,
}: CookStepsStageProps) {
  const [showIngredientsDrawer, setShowIngredientsDrawer] = useState(false);
  const scaled = isScaled(scaleFactor);
  const { currentStepIdx } = computeCookStepProgress(activeSteps, checkedSteps);

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-display text-2xl font-semibold text-ink">Cooking Steps</h3>
          {scaled && (
            <Badge variant="light" color="terracotta" size="sm" className="font-mono" title="Inline measurements scaled; cooking times & temperatures unchanged">
              {formatScaleFactor(scaleFactor)} · times unchanged
            </Badge>
          )}
        </div>
        <Button variant="default" size="sm" aria-expanded={showIngredientsDrawer} onClick={() => setShowIngredientsDrawer((v) => !v)}>
          {showIngredientsDrawer ? 'Hide Ingredients' : 'Quick Peek Ingredients'}
        </Button>
      </div>

      {showIngredientsDrawer && (
        <Paper withBorder p="md" shadow="sm">
          <ul className="grid gap-1.5 text-sm sm:grid-cols-2">
            {ingredients.map((ing) => {
              const qty = [ing.amount, ing.unit].filter(Boolean).join(' ');
              const bowls = ingredientBowls.get(ing.id) ?? [];
              return (
                <li key={ing.id} className="flex flex-wrap items-center gap-1.5 text-ink">
                  <span>
                    <span className={`font-semibold ${scaled ? 'text-terracotta-dark' : ''}`}>{qty}</span> {ing.item}
                    {ing.notes ? <span className="text-ink-muted"> ({ing.notes})</span> : null}
                  </span>
                  {miseEnPlaceEnabled && bowls.map((b) => <BowlPill key={b.key} name={b.name} bowlLetter={b.bowlLetter} theme={b.theme} compact />)}
                </li>
              );
            })}
          </ul>
        </Paper>
      )}

      {prepError && <Alert color="red" role="alert">{prepError}</Alert>}
      {useCookbookProse && savePrepButton && (
        <Alert color="sage" role="status" p="sm">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>
              {hasParityWarning
                ? 'Generated Cookbook prose and Prep Bowls — review parity warnings above before saving.'
                : 'Generated verified Cookbook prose and Prep Bowls.'}
            </span>
            {savePrepButton}
          </div>
        </Alert>
      )}
      {useCookbookProse && modeSyncStale === 'cookbook' && !prepUnsaved && (
        <Alert color="yellow" role="note" p="sm" className="text-xs">
          This recipe was edited in Prepare mode — exit Cook Mode and click <strong>Sync with AI</strong> on the recipe page to refresh Cookbook steps.
        </Alert>
      )}

      {!miseEnPlaceEnabled && !useCookbookProse && (effectivePrepTasks.length > 0 || canGeneratePrep) && (
        <UpfrontPrepCard
          plan={prepAsYouGoPlan} checkedPrep={checkedPrep} savePrepButton={savePrepButton}
          canGeneratePrep={canGeneratePrep} generatingPrep={generatingPrep} savingPrep={savingPrep}
          onGeneratePrep={onGeneratePrep} onTogglePrepTask={onTogglePrepTask}
        />
      )}

      <ol className="space-y-4">
        {activeSteps.map((step, idx) => (
          <CookStepCard
            key={step.id} step={step} idx={idx} done={!!checkedSteps[step.id]} isCurrent={idx === currentStepIdx} timer={timers[step.id]}
            miseEnPlaceEnabled={miseEnPlaceEnabled} bowlByLetter={bowlByLetter}
            inlinePrep={!miseEnPlaceEnabled && !useCookbookProse ? prepAsYouGoPlan.duringStepTasks.get(step.id) : undefined}
            checkedPrep={checkedPrep} bowlBadgeByTaskId={prepAsYouGoPlan.bowlBadgeByTaskId}
            onToggleStep={onToggleStep} onTogglePrepTask={onTogglePrepTask}
            onToggleTimer={onToggleTimer} onResetTimer={onResetTimer} onDismissRingingTimer={onDismissRingingTimer}
          />
        ))}
      </ol>
    </div>
  );
}
