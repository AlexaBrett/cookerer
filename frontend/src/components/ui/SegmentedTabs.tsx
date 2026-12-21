import type { ReactNode } from 'react';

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
  disabled?: boolean;
  ariaLabelledBy?: string;
  ariaLabel?: string;
  className?: string;
}

const FOCUS_CLS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-terracotta';

export function SegmentedTabs<T extends string>({
  items,
  value,
  onChange,
  size = 'md',
  tone = 'white',
  surface = 'cream',
  disabled = false,
  ariaLabelledBy,
  ariaLabel,
  className = '',
}: SegmentedTabsProps<T>) {
  const compact = size === 'sm';
  const large = size === 'lg';
  const defaultActiveCls = tone === 'dark' ? 'bg-ink text-white shadow-xs' : 'bg-white text-ink shadow-xs';
  const containerSurface = surface === 'white' ? 'bg-white' : 'bg-cream';
  const containerSize = compact
    ? 'inline-flex gap-0.5 rounded-lg p-0.5'
    : large
      ? 'flex gap-1.5 rounded-2xl p-1.5'
      : 'flex gap-1 rounded-xl p-1';
  const btnSize = compact
    ? 'rounded-md px-2.5 py-1 text-xs font-medium'
    : large
      ? 'flex-1 rounded-xl px-3 py-2.5 text-sm font-semibold'
      : 'flex-1 rounded-lg px-2.5 py-2 text-xs font-semibold';

  return (
    <div
      role="group"
      aria-labelledby={ariaLabelledBy}
      aria-label={ariaLabel}
      className={`border border-border-warm ${containerSurface} ${containerSize} ${className}`.trim()}
    >
      {items.map((item) => {
        const active = item.id === value;
        const activeCls = item.activeClassName ?? defaultActiveCls;
        return (
          <button
            key={item.id}
            type="button"
            disabled={disabled}
            aria-pressed={active}
            onClick={() => onChange(item.id)}
            className={`flex items-center justify-center gap-1.5 transition disabled:opacity-50 ${FOCUS_CLS} ${btnSize} ${
              active ? activeCls : 'text-ink-muted hover:text-ink'
            }`}
          >
            {item.icon}
            <span className="truncate">{item.label}</span>
            {item.badge !== undefined && (
              <span className="ml-0.5 rounded-full bg-black/15 px-1.5 py-0.5 font-mono text-2xs">{item.badge}</span>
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
