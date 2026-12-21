import { useRef, type KeyboardEvent, type ReactNode } from 'react';

export interface TabItem<T extends string> {
  id: T;
  label: string;
  icon?: ReactNode;
  count?: number;
  badge?: string;
  activeClassName?: string;
}

interface SegmentedTabsProps<T extends string> {
  items: TabItem<T>[];
  value: T;
  onChange: (next: T) => void;
  size?: 'sm' | 'md' | 'lg';
  tone?: 'white' | 'dark';
  surface?: 'cream' | 'white';
  layout?: 'flex' | 'grid';
  disabled?: boolean;
  ariaLabelledBy?: string;
  ariaLabel?: string;
  className?: string;
}

const CONTAINER_SIZE_CLS = {
  sm: { flex: 'inline-flex gap-0.5 rounded-lg p-0.5', grid: 'grid gap-0.5 rounded-lg p-0.5' },
  md: { flex: 'flex gap-1 rounded-xl p-1', grid: 'grid gap-1.5 rounded-xl p-1' },
  lg: { flex: 'flex gap-1.5 rounded-2xl p-1.5', grid: 'grid gap-2 rounded-2xl p-1.5' },
} as const;

const BTN_SIZE_CLS = {
  sm: 'rounded-md px-2.5 py-1 text-xs font-medium',
  md: 'rounded-lg px-2.5 py-2 text-xs font-semibold',
  lg: 'rounded-xl px-3 py-2.5 text-sm font-semibold',
} as const;

export function SegmentedTabs<T extends string>({
  items,
  value,
  onChange,
  size = 'md',
  tone = 'white',
  surface = 'cream',
  layout = 'flex',
  disabled = false,
  ariaLabelledBy,
  ariaLabel,
  className = '',
}: SegmentedTabsProps<T>) {
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const defaultActiveCls = tone === 'dark' ? 'bg-ink text-white shadow-xs' : 'bg-white text-ink shadow-xs';
  const containerSurface = surface === 'white' ? 'bg-white' : 'bg-cream';
  const flexFill = layout === 'flex' && size !== 'sm' ? 'flex-1' : '';

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (disabled || items.length < 2) return;
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % items.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + items.length) % items.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = items.length - 1;
    if (nextIdx === -1) return;
    e.preventDefault();
    onChange(items[nextIdx].id);
    btnRefs.current[nextIdx]?.focus();
  };

  return (
    <div
      role="group"
      aria-labelledby={ariaLabelledBy}
      aria-label={ariaLabel}
      className={`border border-border-warm ${containerSurface} ${CONTAINER_SIZE_CLS[size][layout]} ${className}`.trim()}
    >
      {items.map((item, idx) => {
        const active = item.id === value;
        const activeCls = item.activeClassName ?? defaultActiveCls;
        return (
          <button
            key={item.id}
            ref={(el) => { btnRefs.current[idx] = el; }}
            type="button"
            disabled={disabled}
            aria-pressed={active}
            onClick={() => onChange(item.id)}
            onKeyDown={(e) => handleKeyDown(e, idx)}
            className={`flex items-center justify-center gap-1.5 transition disabled:opacity-50 focus-ring ${flexFill} ${BTN_SIZE_CLS[size]} ${
              active ? activeCls : 'text-ink-muted hover:text-ink'
            }`}
          >
            {item.icon}
            <span className="truncate">{item.label}</span>
            {item.badge !== undefined && (
              <span className={`ml-0.5 rounded-full px-1.5 py-0.5 font-mono text-2xs ${active ? 'bg-black/15' : 'bg-sand text-ink'}`}>
                {item.badge}
              </span>
            )}
            {item.count !== undefined && item.count > 0 && (
              <span className="rounded-full bg-sand px-1.5 py-0.5 font-mono text-2xs text-ink">
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
