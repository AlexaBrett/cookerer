import type { ReactNode } from 'react';

export type AlertTone = 'error' | 'warning' | 'success' | 'sage' | 'info';
export type AlertSize = 'sm' | 'md' | 'lg';

const TONE_CLASSES: Record<AlertTone, string> = {
  error: 'border-rose-200 bg-rose-50 text-rose-800',
  warning: 'border-amber-300 bg-amber-50 text-amber-950',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  sage: 'border-[#3D6B56]/30 bg-[#EFF5F2] text-[#2E5443]',
  info: 'border-[#E5DDD2] bg-[#FAF7F2] text-[#1F1B18]',
};

const SIZE_CLASSES: Record<AlertSize, string> = {
  sm: 'rounded-xl px-3.5 py-2.5 text-xs',
  md: 'rounded-xl px-4 py-2.5 text-sm',
  lg: 'rounded-2xl p-6 text-sm',
};

interface AlertProps {
  tone?: AlertTone;
  size?: AlertSize;
  live?: boolean;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Alert({
  tone = 'error',
  size = 'md',
  live = false,
  action,
  className = '',
  children,
}: AlertProps) {
  const role = tone === 'error' ? 'alert' : live ? 'status' : undefined;
  return (
    <div
      role={role}
      aria-live={role === 'status' ? 'polite' : undefined}
      className={`flex flex-wrap items-center justify-between gap-2 border ${TONE_CLASSES[tone]} ${SIZE_CLASSES[size]} ${className}`}
    >
      <div className="min-w-0 flex-1">{children}</div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
