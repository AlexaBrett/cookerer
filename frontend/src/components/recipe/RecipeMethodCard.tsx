import { Alert, Badge, Button, Paper } from '@mantine/core';
import { Clock, ListChecks, Sparkles } from 'lucide-react';
import type { RecipeData, StepItem } from '../../types/recipe';
import {
  formatPrepMinutes,
  groupInlinePrepTasks,
  type InlinePrepGroup,
  type PrepAsYouGoPlan,
  type PrepBowlGroup,
} from '../../utils/prepBowls';
import { formatScaleFactor, isScaled } from '../../utils/recipeScaler';
import { InlinePrepGroups, WhileRunningPrepCard } from '../InlinePrepList';
import { PrepBowlGrid } from '../PrepBowlGrid';
import { StepTextWithBowls } from '../StepTextWithBowls';
import { EmptyState } from '../ui';

interface PrepareFirstCardProps {
  data: RecipeData;
  groups: PrepBowlGroup[];
  hasBowls: boolean;
  scaleFactor?: number;
  generatingPrep: boolean;
  syncingModes: boolean;
  onGenerate: () => void;
  onSyncFromCookbook: () => void;
  onOpenCookMode: () => void;
}

export function PrepareFirstCard({
  data, groups, hasBowls, scaleFactor = 1, generatingPrep, syncingModes, onGenerate, onSyncFromCookbook, onOpenCookMode,
}: PrepareFirstCardProps) {
  const scaled = isScaled(scaleFactor);
  return (
    <Paper component="section" withBorder p="md" className="space-y-3 border-sage/25 bg-sage-soft/60">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ListChecks className="h-5 w-5 text-sage" />
          <h2 className="font-display text-lg font-semibold text-ink">Prepare First</h2>
          {scaled && <Badge variant="light" color="terracotta" size="sm" className="font-mono">{formatScaleFactor(scaleFactor)}</Badge>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="light"
            color="sage"
            size="compact-xs"
            onClick={onGenerate}
            disabled={generatingPrep || syncingModes}
            aria-busy={generatingPrep || undefined}
            leftSection={<Sparkles className="h-3.5 w-3.5" />}
          >
            {generatingPrep ? 'Generating...' : data.prep_tasks.length > 0 ? 'Regenerate with AI' : 'Generate with AI'}
          </Button>
          <Button color="sage" size="compact-xs" onClick={onOpenCookMode}>Start Preparing</Button>
        </div>
      </div>

      {data.mode_sync_stale === 'mise_en_place' && (
        <Alert color="yellow" role="note" p="sm">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>Updated in <strong>Cookbook</strong> mode — Prep Bowls &amp; steps may be out of sync.</span>
            <Button
              color="yellow"
              size="compact-xs"
              onClick={onSyncFromCookbook}
              disabled={syncingModes || generatingPrep}
              aria-busy={syncingModes || undefined}
              leftSection={<Sparkles className="h-3.5 w-3.5" />}
            >
              {syncingModes ? 'Syncing...' : 'Sync with AI'}
            </Button>
          </div>
        </Alert>
      )}

      {data.prep_tasks.length === 0 ? (
        <p className="text-xs text-sage-dark">
          No saved prep tasks yet — click <strong>Generate with AI</strong> or launch <strong>Prepare &amp; Cook</strong> to prepare from ingredient notes.
        </p>
      ) : (
        <PrepBowlGrid groups={groups} hasBowls={hasBowls} tasks={data.prep_tasks} />
      )}
    </Paper>
  );
}

function MethodStepItem({
  step, idx, useCookbookProse, miseEnPlaceEnabled, bowlByLetter, prepAsYouGoPlan,
}: {
  step: StepItem;
  idx: number;
  useCookbookProse: boolean;
  miseEnPlaceEnabled: boolean;
  bowlByLetter: Map<string, PrepBowlGroup>;
  prepAsYouGoPlan: PrepAsYouGoPlan;
}) {
  const inlinePrep = !useCookbookProse && !miseEnPlaceEnabled ? prepAsYouGoPlan.duringStepTasks.get(step.id) : undefined;
  const inlineGroups = inlinePrep ? groupInlinePrepTasks(inlinePrep.tasks, prepAsYouGoPlan.bowlBadgeByTaskId) : [];

  return (
    <li className="flex items-start gap-3.5">
      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border-warm bg-cream font-mono text-xs font-semibold text-terracotta">
        {idx + 1}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <p className={`${useCookbookProse ? 'text-[15px]' : 'text-sm'} leading-relaxed text-ink`}>
          {useCookbookProse ? step.text : (
            <StepTextWithBowls text={step.text} miseEnPlaceEnabled={miseEnPlaceEnabled} bowlByLetter={bowlByLetter} />
          )}
        </p>
        {step.timer_minutes != null && step.timer_minutes > 0 && (
          <Badge variant="light" color="ink" size="sm" leftSection={<Clock className="h-3 w-3" />} className="font-mono">{step.timer_minutes} min</Badge>
        )}
        {inlinePrep && inlineGroups.length > 0 && (
          <WhileRunningPrepCard totalMinutes={inlinePrep.totalMinutes} timerMinutes={inlinePrep.timerMinutes}>
            <InlinePrepGroups groups={inlineGroups} compact />
          </WhileRunningPrepCard>
        )}
      </div>
    </li>
  );
}

interface RecipeMethodCardProps {
  data: RecipeData;
  scaleFactor?: number;
  miseEnPlaceEnabled: boolean;
  useCookbookProse: boolean;
  bowlByLetter: Map<string, PrepBowlGroup>;
  prepAsYouGoPlan: PrepAsYouGoPlan;
  upfrontInlineGroups: InlinePrepGroup[];
  generatingPrep: boolean;
  syncingModes: boolean;
  onGenerate: () => void;
  onSyncFromPrep: () => void;
}

function PrepAsYouGoBanners({
  data, useCookbookProse, miseEnPlaceEnabled, upfrontInlineGroups, upfrontMinutes,
}: {
  data: RecipeData; useCookbookProse: boolean; miseEnPlaceEnabled: boolean;
  upfrontInlineGroups: InlinePrepGroup[]; upfrontMinutes: number;
}) {
  if (useCookbookProse || miseEnPlaceEnabled) return null;
  return (
    <>
      {data.prep_tasks.length === 0 && (
        <EmptyState tone="sage">
          Click <strong>Generate Cookbook Mode</strong> to create flowing cookbook prose verified against your Prep Bowls.
        </EmptyState>
      )}
      {upfrontInlineGroups.length > 0 && (
        <div className="space-y-2.5 rounded-xl border border-sage/30 bg-sage-soft/65 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <ListChecks className="h-4 w-4 text-sage" />
              <h3 className="text-sm font-semibold text-ink">Before You Start</h3>
            </div>
            {upfrontMinutes > 0 && <Badge variant="light" color="sage" size="sm" className="font-mono">~{formatPrepMinutes(upfrontMinutes)} upfront</Badge>}
          </div>
          <p className="text-xs text-sage-dark">
            Click <strong>Generate Cookbook Mode</strong> above to turn this into flowing cookbook-style steps verified against your ingredients.
          </p>
          <InlinePrepGroups groups={upfrontInlineGroups} />
        </div>
      )}
    </>
  );
}

export function RecipeMethodCard({
  data, scaleFactor = 1, miseEnPlaceEnabled, useCookbookProse, bowlByLetter, prepAsYouGoPlan,
  upfrontInlineGroups, generatingPrep, syncingModes, onGenerate, onSyncFromPrep,
}: RecipeMethodCardProps) {
  const activeSteps = useCookbookProse ? (data.cookbook_steps ?? []) : data.steps;
  const generateLabel = generatingPrep ? 'Generating...' : useCookbookProse ? 'Regenerate with AI' : 'Generate Cookbook Mode';
  const scaled = isScaled(scaleFactor);
  const busy = generatingPrep || syncingModes;

  return (
    <Paper component="section" withBorder p="lg" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-display text-xl font-semibold text-ink">Method</h2>
          {!miseEnPlaceEnabled && !useCookbookProse && <Badge variant="light" color="sage" size="sm">Prep as You Go</Badge>}
          {scaled && (
            <Badge variant="light" color="terracotta" size="sm" className="font-mono" title="Inline measurements scaled; cooking times & temperatures unchanged">
              {formatScaleFactor(scaleFactor)} · times unchanged
            </Badge>
          )}
        </div>
        {!miseEnPlaceEnabled && (
          <Button variant="light" color="sage" size="compact-xs" onClick={onGenerate} disabled={busy} aria-busy={generatingPrep} leftSection={<Sparkles className="h-3.5 w-3.5" />}>
            {generateLabel}
          </Button>
        )}
      </div>

      {useCookbookProse && data.mode_sync_stale === 'cookbook' && (
        <Alert color="yellow" role="note" p="sm">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>Updated in <strong>Prepare</strong> mode — Cookbook prose may be out of sync.</span>
            <Button color="yellow" size="compact-xs" onClick={onSyncFromPrep} disabled={busy} aria-busy={syncingModes} leftSection={<Sparkles className="h-3.5 w-3.5" />}>
              {syncingModes ? 'Syncing...' : 'Sync with AI'}
            </Button>
          </div>
        </Alert>
      )}

      <PrepAsYouGoBanners
        data={data}
        useCookbookProse={useCookbookProse}
        miseEnPlaceEnabled={miseEnPlaceEnabled}
        upfrontInlineGroups={upfrontInlineGroups}
        upfrontMinutes={prepAsYouGoPlan.upfrontMinutes}
      />

      <ol className="space-y-4">
        {activeSteps.map((step, idx) => (
          <MethodStepItem
            key={step.id}
            step={step}
            idx={idx}
            useCookbookProse={useCookbookProse}
            miseEnPlaceEnabled={miseEnPlaceEnabled}
            bowlByLetter={bowlByLetter}
            prepAsYouGoPlan={prepAsYouGoPlan}
          />
        ))}
      </ol>
    </Paper>
  );
}
