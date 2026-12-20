import type { ReactNode } from 'react';

export interface TabItem<T extends string> {
  id: T;
  label: string;
  icon?: ReactNode;
  count?: number;
}

interface SegmentedTabsProps<T extends string> {
  items: TabItem<T>[];
  value: T;
  onChange: (next: T) => void;
  size?: 'sm' | 'md';
  className?: string;
}

export function SegmentedTabs<T extends string>({
  items,
  value,
  onChange,
  size = 'md',
  className = '',
}: SegmentedTabsProps<T>) {
  const compact = size === 'sm';
  return (
    <div
      className={`border border-border-warm bg-cream ${
        compact ? 'inline-flex gap-0.5 rounded-lg p-0.5' : 'flex gap-1 rounded-xl p-1'
      } ${className}`}
    >
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(item.id)}
            className={`flex items-center justify-center gap-1.5 text-xs transition ${
              compact ? 'rounded-md px-2.5 py-1 font-medium' : 'flex-1 rounded-lg px-2.5 py-2 font-semibold'
            } ${active ? 'bg-white text-ink shadow-xs' : 'text-ink-muted hover:text-ink'}`}
          >
            {item.icon}
            <span>{item.label}</span>
            {item.count !== undefined && item.count > 0 && (
              <span className="rounded-full bg-sand px-1.5 py-0.5 font-mono text-[10px]">
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
