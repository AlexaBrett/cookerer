import type { ReactNode } from 'react';
import { Check } from 'lucide-react';

interface CheckRowProps {
  checked: boolean;
  onToggle: () => void;
  size?: 'sm' | 'md';
  variant?: 'card' | 'list' | 'white';
  checkedBoxClassName?: string;
  uncheckedBoxClassName?: string;
  className?: string;
  children: ReactNode;
}

export function CheckRow({
  checked,
  onToggle,
  size = 'md',
  variant = 'card',
  checkedBoxClassName = 'border-sage bg-sage text-white',
  uncheckedBoxClassName = 'border-border-strong bg-white',
  className = '',
  children,
}: CheckRowProps) {
  const rowCls =
    variant === 'list'
      ? `flex w-full items-start gap-3 px-3.5 py-3 text-left transition ${checked ? 'bg-cream/70 text-ink-muted' : 'bg-white text-ink hover:bg-cream/50'}`
      : variant === 'white'
      ? `flex w-full items-start gap-2.5 rounded-xl border px-3 py-2 text-left text-sm transition ${checked ? 'border-sage/25 bg-white/60 text-ink-muted' : 'border-white bg-white text-ink hover:border-sage/40'}`
      : `flex w-full items-start gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
          checked
            ? 'border-sage/30 bg-sage-soft/60 text-ink-muted'
            : 'border-border-warm bg-cream/50 text-ink hover:border-sage/50'
        }`;
  const boxSize = size === 'sm' ? 'h-4 w-4 rounded' : 'h-5 w-5 rounded-md';

  return (
    <button
      type="button"
      aria-pressed={checked}
      onClick={onToggle}
      className={`focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-terracotta ${rowCls} ${className}`}
    >
      <span aria-hidden="true" className={`mt-0.5 flex shrink-0 items-center justify-center border ${boxSize} ${checked ? checkedBoxClassName : uncheckedBoxClassName}`}>
        {checked && <Check className={size === 'sm' ? 'h-3 w-3' : 'h-3.5 w-3.5'} />}
      </span>
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  );
}
