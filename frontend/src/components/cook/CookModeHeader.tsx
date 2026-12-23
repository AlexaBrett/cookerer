import { memo } from 'react';
import { ActionIcon, Badge, Button, SegmentedControl } from '@mantine/core';
import { ArrowLeft, BellOff, Bot, Clock, Flame, ListChecks, Scale, Sun, X } from 'lucide-react';
import { formatScaleFactor, isScaled } from '../../utils/recipeScaler';
import { MiseEnPlaceToggle } from '../ui';
import type { CookStage } from '../CookModeView';

export interface CookModeHeaderProps {
  recipe: {
    title: string;
    versionNumber: number;
    scaleFactor?: number;
    scaledServingsLabel?: string;
  };
  viewMode: {
    stage: CookStage;
    onStageChange: (stage: CookStage) => void;
    miseEnPlaceEnabled: boolean;
    onToggleMiseEnPlace: (enabled: boolean) => void;
    useCookbookProse: boolean;
    wakeLockActive: boolean;
  };
  timers: {
    ringingCount: number;
    runningCount: number;
    finishedCount: number;
    onDismissAllRinging: () => void;
  };
  progress: {
    donePrep: number;
    totalPrep: number;
    doneSteps: number;
    activeSteps: number;
  };
  chatDrawer: {
    enabled: boolean;
    isStreaming: boolean;
    messageCount: number;
    open: boolean;
    onToggle: () => void;
  };
  kitchenTools: {
    open: boolean;
    onToggle: () => void;
  };
  onRequestClose: () => void;
}

function HeaderTimerStatus({
  ringingTimerCount, runningTimerCount, finishedTimerCount, onDismissAllRinging, onOpenCookStage,
}: {
  ringingTimerCount: number; runningTimerCount: number; finishedTimerCount: number;
  onDismissAllRinging: () => void; onOpenCookStage: () => void;
}) {
  if (ringingTimerCount > 0) {
    return (
      <button
        type="button"
        onClick={() => { onDismissAllRinging(); onOpenCookStage(); }}
        className="inline-flex min-h-6 animate-pulse items-center gap-1 rounded-full border border-emerald-400 bg-emerald-700 px-2.5 py-1 font-mono font-semibold text-white shadow-xs hover:bg-emerald-800 focus-ring"
      >
        <BellOff className="h-3 w-3" /> Silence ({ringingTimerCount} done!)
      </button>
    );
  }
  if (runningTimerCount === 0 && finishedTimerCount === 0) return null;
  const doneCls = finishedTimerCount > 0 ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-terracotta/30 bg-terracotta-soft text-terracotta-dark';
  return (
    <button type="button" onClick={onOpenCookStage} className={`inline-flex min-h-6 items-center gap-1 rounded-full border px-2 py-1 font-mono focus-ring ${doneCls}`}>
      <Clock className="h-3 w-3" />
      {finishedTimerCount > 0 ? `${finishedTimerCount} timer done!` : `${runningTimerCount} running`}
    </button>
  );
}

function HeaderScaleBadge({
  scaleFactor, scaledServingsLabel, showKitchenTools, onOpenTools,
}: {
  scaleFactor: number; scaledServingsLabel?: string; showKitchenTools: boolean; onOpenTools: () => void;
}) {
  if (!isScaled(scaleFactor)) return null;
  const label = formatScaleFactor(scaleFactor);
  return (
    <button
      type="button"
      aria-expanded={showKitchenTools}
      aria-label={`Adjust recipe scale (currently ${label}${scaledServingsLabel ? `, ${scaledServingsLabel}` : ''})`}
      onClick={onOpenTools}
      title="Adjust or reset live recipe scale"
      className="inline-flex min-h-6 max-w-[160px] items-center gap-1 rounded-full border border-terracotta/30 bg-terracotta-soft px-2 py-1 font-mono text-2xs font-semibold text-terracotta-dark hover:bg-terracotta-tint focus-ring"
    >
      <span className="truncate">{label}{scaledServingsLabel ? ` · ${scaledServingsLabel}` : ''}</span>
    </button>
  );
}

function resolveToolsAriaLabel(scaled: boolean, scaleFactor: number, open: boolean): string {
  if (scaled) return `Scaled ${formatScaleFactor(scaleFactor)} — ${open ? 'hide' : 'open'} Scale & Convert`;
  return open ? 'Hide Scale & Convert' : 'Open Scale & Convert';
}

function resolveToolsButtonStyle(open: boolean, scaled: boolean) {
  if (open) return { variant: 'light' as const, color: 'sage' };
  if (scaled) return { variant: 'light' as const, color: 'terracotta' };
  return { variant: 'default' as const, color: undefined };
}

function HeaderRightActions({
  scaled, scaleFactor, kitchenTools, chatDrawer, viewMode, onRequestClose,
}: Pick<CookModeHeaderProps, 'kitchenTools' | 'chatDrawer' | 'viewMode' | 'onRequestClose'> & { scaled: boolean; scaleFactor: number }) {
  const toolsStyle = resolveToolsButtonStyle(kitchenTools.open, scaled);
  return (
    <div className="flex items-center gap-2">
      <Button
        variant={toolsStyle.variant}
        color={toolsStyle.color}
        size="xs"
        className="h-9"
        title="Scale & Convert"
        aria-expanded={kitchenTools.open}
        aria-label={resolveToolsAriaLabel(scaled, scaleFactor, kitchenTools.open)}
        onClick={kitchenTools.onToggle}
      >
        <span className="inline-flex items-center gap-1.5">
          <Scale className="h-4 w-4" aria-hidden="true" />
          <span className="hidden md:inline">{scaled ? `Scaled ${formatScaleFactor(scaleFactor)}` : 'Scale & Convert'}</span>
        </span>
      </Button>
      {chatDrawer.enabled && (
        <Button
          variant={chatDrawer.open ? 'light' : 'default'}
          color={chatDrawer.open ? 'terracotta' : undefined}
          size="xs"
          className="h-9"
          aria-expanded={chatDrawer.open}
          aria-label={chatDrawer.open ? 'Close Chef Chat' : 'Open Chef Chat'}
          onClick={chatDrawer.onToggle}
        >
          <span className="inline-flex items-center gap-1.5">
            <Bot className={`h-4 w-4 ${chatDrawer.isStreaming ? 'animate-pulse text-terracotta' : ''}`} aria-hidden="true" />
            <span className="hidden sm:inline">Chef Chat</span>
            {chatDrawer.messageCount > 0 && <span className="rounded-full bg-sand px-1.5 py-0.5 font-mono text-2xs text-ink">{chatDrawer.messageCount}</span>}
          </span>
        </Button>
      )}
      <MiseEnPlaceToggle enabled={viewMode.miseEnPlaceEnabled} onChange={viewMode.onToggleMiseEnPlace} surface="cream" />
      <Button variant="default" size="sm" className="h-9" onClick={onRequestClose} aria-label="Exit cook mode">
        <span className="inline-flex items-center gap-1.5">
          <X className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">Exit</span>
        </span>
      </Button>
    </div>
  );
}

export const CookModeHeader = memo(function CookModeHeader({
  recipe, viewMode, timers, progress, chatDrawer, kitchenTools, onRequestClose,
}: CookModeHeaderProps) {
  const scaleFactor = recipe.scaleFactor ?? 1;
  const backToPrepare = viewMode.miseEnPlaceEnabled && viewMode.stage === 'cook';
  const backLabel = backToPrepare ? 'Back to Prepare' : 'Back to recipe';
  const scaled = isScaled(scaleFactor);

  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border-warm bg-white px-4 py-2.5 sm:px-6">
      <div className="flex min-w-0 max-w-[200px] items-center gap-2.5 sm:max-w-xs lg:max-w-sm">
        <ActionIcon
          variant="default" size="lg"
          onClick={() => (backToPrepare ? viewMode.onStageChange('prep') : onRequestClose())}
          aria-label={backLabel} title={backLabel}
        >
          <ArrowLeft className="h-4 w-4" />
        </ActionIcon>
        <div className="min-w-0">
          <h2 className="truncate font-display text-lg font-semibold leading-tight text-ink">{recipe.title}</h2>
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
            <span className="font-mono">v{recipe.versionNumber}</span>
            <HeaderScaleBadge
              scaleFactor={scaleFactor}
              scaledServingsLabel={recipe.scaledServingsLabel}
              showKitchenTools={kitchenTools.open}
              onOpenTools={kitchenTools.onToggle}
            />
            {viewMode.wakeLockActive && <Badge variant="light" color="yellow" size="sm" leftSection={<Sun className="h-3 w-3" />}>Screen awake</Badge>}
            <HeaderTimerStatus
              ringingTimerCount={timers.ringingCount} runningTimerCount={timers.runningCount}
              finishedTimerCount={timers.finishedCount} onDismissAllRinging={timers.onDismissAllRinging}
              onOpenCookStage={() => viewMode.onStageChange('cook')}
            />
          </div>
        </div>
      </div>

      {viewMode.miseEnPlaceEnabled ? (
        <SegmentedControl
          size="xs"
          color={viewMode.stage === 'prep' ? 'sage' : 'terracotta'}
          value={viewMode.stage}
          onChange={(v) => viewMode.onStageChange(v as CookStage)}
          aria-label="Cook mode stage"
          data={[
            {
              value: 'prep',
              label: <span className="inline-flex items-center gap-1.5"><ListChecks className="h-4 w-4" aria-hidden="true" />1. Prepare <span className="font-mono text-2xs opacity-80">{progress.donePrep}/{progress.totalPrep}</span></span>,
            },
            {
              value: 'cook',
              label: <span className="inline-flex items-center gap-1.5"><Flame className="h-4 w-4" aria-hidden="true" />2. Cook <span className="font-mono text-2xs opacity-80">{progress.doneSteps}/{progress.activeSteps}</span></span>,
            },
          ]}
        />
      ) : (
        <Badge variant="light" color="terracotta" size="lg" leftSection={<Flame className="h-3.5 w-3.5" />}>
          {viewMode.useCookbookProse ? 'Cookbook Mode' : 'Prep as You Go'} · {progress.doneSteps}/{progress.activeSteps}
        </Badge>
      )}

      <HeaderRightActions
        scaled={scaled}
        scaleFactor={scaleFactor}
        kitchenTools={kitchenTools}
        chatDrawer={chatDrawer}
        viewMode={viewMode}
        onRequestClose={onRequestClose}
      />
    </header>
  );
});
