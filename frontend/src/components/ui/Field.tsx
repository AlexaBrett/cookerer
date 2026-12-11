import type { ReactNode } from 'react';

export const INPUT_BASE_CLS =
  'w-full rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] text-[#1F1B18] focus:border-[#C8553D] focus:bg-white focus:outline-none disabled:opacity-50';

export const INPUT_WHITE_BASE_CLS =
  'w-full rounded-xl border border-[#E5DDD2] bg-white text-[#1F1B18] focus:border-[#C8553D] focus:outline-none disabled:opacity-50';

export const INPUT_CLS = `${INPUT_BASE_CLS} px-3 py-2 text-sm`;
export const INPUT_WHITE_CLS = `${INPUT_WHITE_BASE_CLS} px-3 py-2 text-sm`;
export const LABEL_CLS = 'mb-1 block text-xs font-semibold uppercase tracking-wider text-[#6B6056]';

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
      {hint && <p className="mt-1 text-xs text-[#6B6056]">{hint}</p>}
    </div>
  );
}
