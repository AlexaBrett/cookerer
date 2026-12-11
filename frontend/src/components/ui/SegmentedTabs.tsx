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
  className?: string;
}

export function SegmentedTabs<T extends string>({
  items,
  value,
  onChange,
  className = '',
}: SegmentedTabsProps<T>) {
  return (
    <div
      className={`flex gap-1 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] p-1 ${className}`}
    >
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(item.id)}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-semibold transition ${
              active
                ? 'bg-white text-[#1F1B18] shadow-xs'
                : 'text-[#6B6056] hover:text-[#1F1B18]'
            }`}
          >
            {item.icon}
            <span>{item.label}</span>
            {item.count !== undefined && item.count > 0 && (
              <span className="rounded-full bg-[#F2ECE3] px-1.5 py-0.5 font-mono text-[10px]">
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
