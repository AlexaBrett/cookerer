import type { ReactNode } from 'react';

export const INPUT_BASE_CLS =
  'w-full rounded-xl border border-border-warm bg-cream text-ink focus:border-terracotta focus:bg-white focus:outline-none disabled:opacity-50';

export const INPUT_WHITE_BASE_CLS =
  'w-full rounded-xl border border-border-warm bg-white text-ink focus:border-terracotta focus:outline-none disabled:opacity-50';

export const INPUT_CLS = `${INPUT_BASE_CLS} px-3 py-2 text-sm`;
export const INPUT_WHITE_CLS = `${INPUT_WHITE_BASE_CLS} px-3 py-2 text-sm`;
export const LABEL_CLS = 'mb-1 block text-xs font-semibold uppercase tracking-wider text-ink-muted';

interface FieldProps {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Field({ label, htmlFor, hint, className = '', children }: FieldProps) {
  return (
    <div className={className}>
      <label htmlFor={htmlFor} className={LABEL_CLS}>
        {label}
      </label>
      {children}
      {hint && <p className="mt-1 text-xs text-ink-muted">{hint}</p>}
    </div>
  );
}
