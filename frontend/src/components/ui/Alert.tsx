import type { ReactNode } from 'react';

export type AlertTone = 'error' | 'warning' | 'success' | 'sage' | 'info';

const TONE_CLASSES: Record<AlertTone, string> = {
  error: 'border-rose-200 bg-rose-50 text-rose-800',
  warning: 'border-amber-300 bg-amber-50 text-amber-950',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  sage: 'border-[#3D6B56]/30 bg-[#EFF5F2] text-[#2E5443]',
  info: 'border-[#E5DDD2] bg-[#FAF7F2] text-[#1F1B18]',
};

interface AlertProps {
  tone?: AlertTone;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Alert({ tone = 'error', action, className = '', children }: AlertProps) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-sm ${TONE_CLASSES[tone]} ${className}`}
    >
      <div className="min-w-0 flex-1">{children}</div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
