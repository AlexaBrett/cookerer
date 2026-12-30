import { useId, useState } from 'react';
import { ActionIcon, Alert, Badge, Button, Modal, Paper, Popover } from '@mantine/core';
import { ChevronDown, ChevronRight, Clock, HelpCircle, ListChecks, MoreVertical, Sparkles } from 'lucide-react';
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

function formatPrepSummary(groups: PrepBowlGroup[], hasBowls: boolean, taskCount: number): string | null {
  if (taskCount === 0) return null;
  if (hasBowls) {
    const bowlCount = groups.filter((g) => g.bowlLetter != null).length || groups.length;
    return `${bowlCount} ${bowlCount === 1 ? 'bowl' : 'bowls'}`;
  }
  return `${taskCount} ${taskCount === 1 ? 'task' : 'tasks'}`;
}

function PrepareFirstOverflowMenu({
  hasTasks, generatingPrep, syncingModes, onOpenRegenerateModal, onGenerate,
}: {
  hasTasks: boolean;
  generatingPrep: boolean;
  syncingModes: boolean;
  onOpenRegenerateModal: () => void;
  onGenerate: () => void;
}) {
  const [opened, setOpened] = useState(false);
  const busy = generatingPrep || syncingModes;

  const handleSelect = () => {
    setOpened(false);
    if (hasTasks) {
      onOpenRegenerateModal();
    } else {
      onGenerate();
    }
  };

  return (
    <Popover opened={opened} onChange={setOpened} position="bottom-end" withArrow={false} shadow="md" width="auto">
      <Popover.Target>
        <ActionIcon
          variant="subtle"
          color="sage"
          size="sm"
          aria-label="Prepare First options"
          onClick={() => setOpened((v) => !v)}
        >
          <MoreVertical className="h-4 w-4" aria-hidden="true" />
        </ActionIcon>
      </Popover.Target>
      <Popover.Dropdown p={4} className="border-border-warm">
        <div role="menu" aria-label="Prepare First options">
          <button
            type="button"
            role="menuitem"
            disabled={!hasTasks && busy}
            onClick={handleSelect}
            className="flex w-full cursor-pointer items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-ink transition hover:bg-sage-soft focus-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            {hasTasks
              ? <HelpCircle className="h-3.5 w-3.5 shrink-0 text-sage" aria-hidden="true" />
              : <Sparkles className="h-3.5 w-3.5 shrink-0 text-sage" aria-hidden="true" />}
            <span>{hasTasks ? "Something doesn't look right?" : (generatingPrep ? 'Generating...' : 'Generate with AI')}</span>
          </button>
        </div>
      </Popover.Dropdown>
    </Popover>
  );
}

function PrepareFirstRegenerateModal({
  opened, generatingPrep, syncingModes, onRegenerate, onClose,
}: {
  opened: boolean;
  generatingPrep: boolean;
  syncingModes: boolean;
  onRegenerate: () => void;
  onClose: () => void;
}) {
  const busy = generatingPrep || syncingModes;
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={
        <span className="inline-flex items-center gap-2 font-display text-lg font-semibold text-ink">
          <HelpCircle className="h-4 w-4 shrink-0 text-sage" aria-hidden="true" />
          <span>How Prepare First generation works</span>
        </span>
      }
      size="md"
    >
      <div className="space-y-4">
        <div className="space-y-2.5 text-sm leading-relaxed text-ink-soft">
          <p>
            Your configured AI reads this recipe&apos;s ingredients and steps, groups upfront chopping and measuring
            into lettered prep bowls (<strong>Bowl A</strong>, <strong>Bowl B</strong>…), and tags the matching cooking
            steps. A second check verifies that quantities and instructions still match the original recipe.
          </p>
          <p className="text-ink-muted">
            If bowls look awkwardly grouped or a prep step is missing, you can have the AI take another pass. It saves
            as a new version, so your current version stays safe in version history.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-sand pt-3">
          <Button variant="subtle" color="ink" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            color="sage"
            size="sm"
            onClick={onRegenerate}
            disabled={busy}
            aria-busy={generatingPrep || undefined}
            leftSection={<Sparkles className="h-4 w-4" />}
          >
            {generatingPrep ? 'Generating...' : 'Regenerate with AI'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function PrepareFirstBody({
  contentId, data, groups, hasBowls, isStale, generatingPrep, syncingModes, onGenerate, onSyncFromCookbook,
}: {
  contentId: string;
  data: RecipeData;
  groups: PrepBowlGroup[];
  hasBowls: boolean;
  isStale: boolean;
  generatingPrep: boolean;
  syncingModes: boolean;
  onGenerate: () => void;
  onSyncFromCookbook: () => void;
}) {
  return (
    <div id={contentId} className="space-y-3">
      {isStale && (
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-sage-dark">
            No saved prep tasks yet — generate prep bowls with AI or launch <strong>Start Preparing</strong> to prepare from ingredient notes.
          </p>
          <Button
            variant="light"
            color="sage"
            size="compact-xs"
            onClick={onGenerate}
            disabled={generatingPrep || syncingModes}
            aria-busy={generatingPrep || undefined}
            leftSection={<Sparkles className="h-3.5 w-3.5" />}
          >
            {generatingPrep ? 'Generating...' : 'Generate with AI'}
          </Button>
        </div>
      ) : (
        <PrepBowlGrid groups={groups} hasBowls={hasBowls} tasks={data.prep_tasks} />
      )}
    </div>
  );
}

export function PrepareFirstCard({
  data, groups, hasBowls, scaleFactor = 1, generatingPrep, syncingModes, onGenerate, onSyncFromCookbook, onOpenCookMode,
}: PrepareFirstCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [showRegenerateModal, setShowRegenerateModal] = useState(false);
  const contentId = useId();
  const scaled = isScaled(scaleFactor);
  const summaryLabel = formatPrepSummary(groups, hasBowls, data.prep_tasks.length);
  const isStale = data.mode_sync_stale === 'mise_en_place';

  const handleGenerate = () => {
    setShowRegenerateModal(false);
    setExpanded(true);
    onGenerate();
  };

  return (
    <Paper component="section" withBorder p="md" className="space-y-3 border-sage/25 bg-sage-soft/60">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 flex-1 font-display text-lg font-semibold text-ink">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={contentId}
            onClick={() => setExpanded((v) => !v)}
            className="flex w-full cursor-pointer flex-wrap items-center gap-2 rounded-sm text-left hover:text-sage-dark focus-ring"
          >
            {expanded
              ? <ChevronDown className="h-4 w-4 shrink-0 text-sage" aria-hidden="true" />
              : <ChevronRight className="h-4 w-4 shrink-0 text-sage" aria-hidden="true" />}
            <ListChecks className="h-5 w-5 shrink-0 text-sage" aria-hidden="true" />
            <span>Prepare First</span>
            {summaryLabel && <Badge component="span" variant="light" color="sage" size="sm" className="font-mono">{summaryLabel}</Badge>}
            {scaled && <Badge component="span" variant="light" color="terracotta" size="sm" className="font-mono">{formatScaleFactor(scaleFactor)}</Badge>}
            {generatingPrep && <Badge component="span" variant="light" color="sage" size="sm">Generating...</Badge>}
            {!expanded && isStale && <Badge component="span" variant="light" color="yellow" size="sm">Out of sync</Badge>}
          </button>
        </h2>
        <div className="flex items-center gap-1.5">
          <Button color="sage" size="compact-xs" onClick={onOpenCookMode}>Start Preparing</Button>
          <PrepareFirstOverflowMenu
            hasTasks={data.prep_tasks.length > 0}
            generatingPrep={generatingPrep}
            syncingModes={syncingModes}
            onOpenRegenerateModal={() => setShowRegenerateModal(true)}
            onGenerate={handleGenerate}
          />
        </div>
      </div>

      <PrepareFirstRegenerateModal
        opened={showRegenerateModal}
        generatingPrep={generatingPrep}
        syncingModes={syncingModes}
        onRegenerate={handleGenerate}
        onClose={() => setShowRegenerateModal(false)}
      />

      {expanded && (
        <PrepareFirstBody
          contentId={contentId}
          data={data}
          groups={groups}
          hasBowls={hasBowls}
          isStale={isStale}
          generatingPrep={generatingPrep}
          syncingModes={syncingModes}
          onGenerate={handleGenerate}
          onSyncFromCookbook={onSyncFromCookbook}
        />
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
