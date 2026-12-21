import type { ReactNode } from 'react';
import type { BowlColorTheme } from '../../utils/prepBowls';

export type BadgeTone = 'neutral' | 'terracotta' | 'overlay' | 'sage' | 'amber' | 'rose' | 'emerald';
export type BadgeSize = 'sm' | 'md';

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'border-border-warm bg-cream text-ink-muted',
  terracotta: 'border-terracotta/30 bg-terracotta-soft text-terracotta',
  overlay: 'border-white/60 bg-cream/90 text-terracotta shadow-xs backdrop-blur-xs',
  sage: 'border-sage/25 bg-sage-soft text-sage-dark',
  amber: 'border-amber-300 bg-amber-50 text-amber-900',
  rose: 'border-rose-200 bg-rose-50 text-rose-800',
  emerald: 'border-emerald-300 bg-emerald-50 text-emerald-800',
};

const SIZE_CLASSES: Record<BadgeSize, string> = {
  sm: 'rounded-full px-2 py-0.5 text-2xs',
  md: 'rounded-xl px-3 py-1.5 text-xs',
};

interface BadgeProps {
  tone?: BadgeTone;
  size?: BadgeSize;
  mono?: boolean;
  title?: string;
  className?: string;
  children: ReactNode;
}

export function Badge({
  tone = 'neutral',
  size = 'sm',
  mono = false,
  title,
  className = '',
  children,
}: BadgeProps) {
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 border font-semibold ${SIZE_CLASSES[size]} ${
        mono ? 'font-mono' : ''
      } ${TONE_CLASSES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

interface BowlPillProps {
  name: string;
  bowlLetter?: string | null;
  theme: BowlColorTheme;
  compact?: boolean;
}

export function BowlPill({ name, bowlLetter, theme, compact = false }: BowlPillProps) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border py-0.5 text-2xs font-medium ${
        compact ? 'px-1.5' : 'px-2'
      } ${theme.pill}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${theme.dot}`} />
      {bowlLetter != null ? `${bowlLetter} · ${name}` : name}
    </span>
  );
}
