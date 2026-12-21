import type { RefObject } from 'react';
import { ArrowLeft, BellOff, Bot, Clock, Flame, ListChecks, Scale, Sun, X } from 'lucide-react';
import { formatScaleFactor, isScaled } from '../../utils/recipeScaler';
import { Badge, Button, MiseEnPlaceToggle } from '../ui';
import type { CookStage } from '../CookModeView';

interface CookModeHeaderProps {
  recipeTitle: string;
  versionNumber: number;
  scaleFactor?: number;
  scaledServingsLabel?: string;
  stage: CookStage;
  onStageChange: (stage: CookStage) => void;
  miseEnPlaceEnabled: boolean;
  onToggleMiseEnPlace: (enabled: boolean) => void;
  useCookbookProse: boolean;
  wakeLockActive: boolean;
  ringingTimerCount: number;
  runningTimerCount: number;
  finishedTimerCount: number;
  onDismissAllRinging: () => void;
  donePrepChecklist: number;
  totalPrepChecklist: number;
  doneStepsCount: number;
  localStepsCount: number;
  activeStepsCount: number;
  hasChat: boolean;
  chatIsStreaming: boolean;
  chatMessageCount: number;
  showChatDrawer: boolean;
  chatToggleBtnRef: RefObject<HTMLButtonElement | null>;
  onToggleChatDrawer: () => void;
  showKitchenTools: boolean;
  kitchenToolsToggleBtnRef: RefObject<HTMLButtonElement | null>;
  onToggleKitchenTools: () => void;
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
      className="inline-flex max-w-[160px] items-center gap-1 rounded-full border border-terracotta/30 bg-terracotta-soft px-2 py-0.5 font-mono text-[11px] font-semibold text-terracotta-dark hover:bg-terracotta-tint"
    >
      <span className="truncate">{label}{scaledServingsLabel ? ` · ${scaledServingsLabel}` : ''}</span>
    </button>
  );
}

function resolveToolsButtonVariant(showKitchenTools: boolean, scaled: boolean) {
  if (showKitchenTools) return 'softSage' as const;
  return scaled ? 'softTerracotta' as const : 'secondary' as const;
}

export function CookModeHeader({
  recipeTitle, versionNumber, scaleFactor = 1, scaledServingsLabel, stage, onStageChange, miseEnPlaceEnabled, onToggleMiseEnPlace,
  useCookbookProse, wakeLockActive, ringingTimerCount, runningTimerCount, finishedTimerCount,
  onDismissAllRinging, donePrepChecklist, totalPrepChecklist, doneStepsCount, localStepsCount,
  activeStepsCount, hasChat, chatIsStreaming, chatMessageCount, showChatDrawer, chatToggleBtnRef,
  onToggleChatDrawer, showKitchenTools, kitchenToolsToggleBtnRef, onToggleKitchenTools, onRequestClose,
}: CookModeHeaderProps) {
  const backToPrepare = miseEnPlaceEnabled && stage === 'cook';
  const backLabel = backToPrepare ? 'Back to Prepare' : 'Back to recipe';
  const scaled = isScaled(scaleFactor);

  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border-warm bg-white px-4 py-2.5 sm:px-6">
      <div className="flex min-w-0 max-w-[200px] items-center gap-2.5 sm:max-w-xs lg:max-w-sm">
        <Button
          variant="secondary" size="icon"
          onClick={() => (backToPrepare ? onStageChange('prep') : onRequestClose())}
          aria-label={backLabel} title={backLabel}
          icon={<ArrowLeft className="h-4 w-4" />}
        />
        <div className="min-w-0">
          <h2 className="truncate font-display text-lg font-semibold leading-tight text-ink">{recipeTitle}</h2>
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
            <span className="font-mono">v{versionNumber}</span>
            <HeaderScaleBadge
              scaleFactor={scaleFactor}
              scaledServingsLabel={scaledServingsLabel}
              showKitchenTools={showKitchenTools}
              onOpenTools={onToggleKitchenTools}
            />
            {wakeLockActive && <Badge tone="amber"><Sun className="h-3 w-3" /> Screen awake</Badge>}
            <HeaderTimerStatus
              ringingTimerCount={ringingTimerCount} runningTimerCount={runningTimerCount}
              finishedTimerCount={finishedTimerCount} onDismissAllRinging={onDismissAllRinging}
              onOpenCookStage={() => onStageChange('cook')}
            />
          </div>
        </div>
      </div>

      {miseEnPlaceEnabled ? (
        <div className="flex rounded-xl border border-border-warm bg-cream p-1">
          {([
            { id: 'prep', label: '1. Prepare', icon: ListChecks, activeCls: 'bg-sage text-white shadow-sm', count: `${donePrepChecklist}/${totalPrepChecklist}` },
            { id: 'cook', label: '2. Cook', icon: Flame, activeCls: 'bg-terracotta text-white shadow-sm', count: `${doneStepsCount}/${localStepsCount}` },
          ] as const).map(({ id: sId, label, icon: Icon, activeCls, count }) => (
            <button
              key={sId} type="button" aria-pressed={stage === sId} onClick={() => onStageChange(sId)}
              className={`flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-semibold transition ${stage === sId ? activeCls : 'text-ink-muted hover:text-ink'}`}
            >
              <Icon className="h-4 w-4" />{label}
              <span className="ml-1 rounded-full bg-black/15 px-1.5 py-0.5 font-mono text-[11px]">{count}</span>
            </button>
          ))}
        </div>
      ) : (
        <Badge tone="terracotta" size="md">
          <Flame className="h-3.5 w-3.5" />{useCookbookProse ? 'Cookbook Mode' : 'Prep as You Go'}
          <span className="rounded-full bg-terracotta/15 px-1.5 py-0.5 font-mono text-[11px]">{doneStepsCount}/{activeStepsCount}</span>
        </Badge>
      )}

      <div className="flex items-center gap-2">
        <Button
          ref={kitchenToolsToggleBtnRef}
          variant={resolveToolsButtonVariant(showKitchenTools, scaled)} size="sm" className="h-9"
          title="Scale & Convert"
          aria-expanded={showKitchenTools}
          aria-label={
            scaled
              ? `Scaled ${formatScaleFactor(scaleFactor)} — ${showKitchenTools ? 'hide' : 'open'} Scale & Convert`
              : (showKitchenTools ? 'Hide Scale & Convert' : 'Open Scale & Convert')
          }
          onClick={onToggleKitchenTools}
          icon={<Scale className="h-4 w-4" aria-hidden="true" />}
        >
          <span className="hidden md:inline">{scaled ? `Scaled ${formatScaleFactor(scaleFactor)}` : 'Scale & Convert'}</span>
        </Button>
        {hasChat && (
          <Button
            ref={chatToggleBtnRef} variant={showChatDrawer ? 'softTerracotta' : 'secondary'} size="sm" className="h-9"
            aria-expanded={showChatDrawer} aria-label={showChatDrawer ? 'Close Chef Chat' : 'Open Chef Chat'}
            onClick={onToggleChatDrawer}
            icon={<Bot className={`h-4 w-4 ${chatIsStreaming ? 'animate-pulse text-terracotta' : ''}`} />}
          >
            <span className="hidden sm:inline">Chef Chat</span>
            {chatMessageCount > 0 && <span className="rounded-full bg-sand px-1.5 py-0.5 font-mono text-[10px] text-ink">{chatMessageCount}</span>}
          </Button>
        )}
        <MiseEnPlaceToggle enabled={miseEnPlaceEnabled} onChange={onToggleMiseEnPlace} surface="cream" />
        <Button variant="secondary" size="md" className="h-9" onClick={onRequestClose} aria-label="Exit cook mode" icon={<X className="h-4 w-4" />}>
          <span className="hidden sm:inline">Exit</span>
        </Button>
      </div>
    </header>
  );
}
