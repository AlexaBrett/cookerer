import type { RefObject } from 'react';
import { ArrowLeft, BellOff, Bot, Clock, Flame, ListChecks, Scale, Sun, X } from 'lucide-react';
import { formatScaleFactor, isScaled } from '../../utils/recipeScaler';
import { Badge, Button, MiseEnPlaceToggle, SegmentedTabs } from '../ui';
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
    localSteps: number;
    activeSteps: number;
  };
  chatDrawer: {
    enabled: boolean;
    isStreaming: boolean;
    messageCount: number;
    open: boolean;
    toggleBtnRef: RefObject<HTMLButtonElement | null>;
    onToggle: () => void;
  };
  kitchenTools: {
    open: boolean;
    toggleBtnRef: RefObject<HTMLButtonElement | null>;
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
        className="inline-flex animate-pulse items-center gap-1 rounded-full border border-emerald-400 bg-emerald-600 px-2.5 py-0.5 font-mono font-semibold text-white shadow-xs hover:bg-emerald-700"
      >
        <BellOff className="h-3 w-3" /> Silence ({ringingTimerCount} done!)
      </button>
    );
  }
  if (runningTimerCount === 0 && finishedTimerCount === 0) return null;
  const doneCls = finishedTimerCount > 0 ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-terracotta/30 bg-terracotta-soft text-terracotta';
  return (
    <button type="button" onClick={onOpenCookStage} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono ${doneCls}`}>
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
      className="inline-flex max-w-[160px] items-center gap-1 rounded-full border border-terracotta/30 bg-terracotta-soft px-2 py-0.5 font-mono text-2xs font-semibold text-terracotta-dark hover:bg-terracotta-tint"
    >
      <span className="truncate">{label}{scaledServingsLabel ? ` · ${scaledServingsLabel}` : ''}</span>
    </button>
  );
}

function resolveToolsButtonVariant(showKitchenTools: boolean, scaled: boolean) {
  if (showKitchenTools) return 'softSage' as const;
  return scaled ? 'softTerracotta' as const : 'secondary' as const;
}

function resolveToolsAriaLabel(scaled: boolean, scaleFactor: number, open: boolean): string {
  if (scaled) return `Scaled ${formatScaleFactor(scaleFactor)} — ${open ? 'hide' : 'open'} Scale & Convert`;
  return open ? 'Hide Scale & Convert' : 'Open Scale & Convert';
}

export function CookModeHeader({
  recipe, viewMode, timers, progress, chatDrawer, kitchenTools, onRequestClose,
}: CookModeHeaderProps) {
  const scaleFactor = recipe.scaleFactor ?? 1;
  const backToPrepare = viewMode.miseEnPlaceEnabled && viewMode.stage === 'cook';
  const backLabel = backToPrepare ? 'Back to Prepare' : 'Back to recipe';
  const scaled = isScaled(scaleFactor);

  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border-warm bg-white px-4 py-2.5 sm:px-6">
      <div className="flex min-w-0 max-w-[200px] items-center gap-2.5 sm:max-w-xs lg:max-w-sm">
        <Button
          variant="secondary" size="icon"
          onClick={() => (backToPrepare ? viewMode.onStageChange('prep') : onRequestClose())}
          aria-label={backLabel} title={backLabel}
          icon={<ArrowLeft className="h-4 w-4" />}
        />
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
            {viewMode.wakeLockActive && <Badge tone="amber"><Sun className="h-3 w-3" /> Screen awake</Badge>}
            <HeaderTimerStatus
              ringingTimerCount={timers.ringingCount} runningTimerCount={timers.runningCount}
              finishedTimerCount={timers.finishedCount} onDismissAllRinging={timers.onDismissAllRinging}
              onOpenCookStage={() => viewMode.onStageChange('cook')}
            />
          </div>
        </div>
      </div>

      {viewMode.miseEnPlaceEnabled ? (
        <SegmentedTabs
          value={viewMode.stage}
          onChange={viewMode.onStageChange}
          ariaLabel="Cook mode stage"
          items={[
            {
              id: 'prep',
              label: '1. Prepare',
              icon: <ListChecks className="h-4 w-4" aria-hidden="true" />,
              badge: `${progress.donePrep}/${progress.totalPrep}`,
              activeClassName: 'bg-sage text-white shadow-sm',
            },
            {
              id: 'cook',
              label: '2. Cook',
              icon: <Flame className="h-4 w-4" aria-hidden="true" />,
              badge: `${progress.doneSteps}/${progress.localSteps}`,
              activeClassName: 'bg-terracotta text-white shadow-sm',
            },
          ]}
        />
      ) : (
        <Badge tone="terracotta" size="md">
          <Flame className="h-3.5 w-3.5" />{viewMode.useCookbookProse ? 'Cookbook Mode' : 'Prep as You Go'}
          <span className="rounded-full bg-terracotta/15 px-1.5 py-0.5 font-mono text-2xs">{progress.doneSteps}/{progress.activeSteps}</span>
        </Badge>
      )}

      <div className="flex items-center gap-2">
        <Button
          ref={kitchenTools.toggleBtnRef}
          variant={resolveToolsButtonVariant(kitchenTools.open, scaled)} size="sm" className="h-9"
          title="Scale & Convert"
          aria-expanded={kitchenTools.open}
          aria-label={resolveToolsAriaLabel(scaled, scaleFactor, kitchenTools.open)}
          onClick={kitchenTools.onToggle}
          icon={<Scale className="h-4 w-4" aria-hidden="true" />}
        >
          <span className="hidden md:inline">{scaled ? `Scaled ${formatScaleFactor(scaleFactor)}` : 'Scale & Convert'}</span>
        </Button>
        {chatDrawer.enabled && (
          <Button
            ref={chatDrawer.toggleBtnRef} variant={chatDrawer.open ? 'softTerracotta' : 'secondary'} size="sm" className="h-9"
            aria-expanded={chatDrawer.open} aria-label={chatDrawer.open ? 'Close Chef Chat' : 'Open Chef Chat'}
            onClick={chatDrawer.onToggle}
            icon={<Bot className={`h-4 w-4 ${chatDrawer.isStreaming ? 'animate-pulse text-terracotta' : ''}`} />}
          >
            <span className="hidden sm:inline">Chef Chat</span>
            {chatDrawer.messageCount > 0 && <span className="rounded-full bg-sand px-1.5 py-0.5 font-mono text-2xs text-ink">{chatDrawer.messageCount}</span>}
          </Button>
        )}
        <MiseEnPlaceToggle enabled={viewMode.miseEnPlaceEnabled} onChange={viewMode.onToggleMiseEnPlace} surface="cream" />
        <Button variant="secondary" size="md" className="h-9" onClick={onRequestClose} aria-label="Exit cook mode" icon={<X className="h-4 w-4" />}>
          <span className="hidden sm:inline">Exit</span>
        </Button>
      </div>
    </header>
  );
}
