import { forwardRef, type HTMLAttributes, type ReactNode } from 'react';

export type CardTone = 'default' | 'translucent' | 'sage' | 'sageSolid' | 'subtle' | 'dashed' | 'terracotta';
export type CardPadding = 'none' | 'sm' | 'md' | 'lg';
export type CardShadow = 'none' | '2xs' | 'sm' | 'md';

const TONE_CLASSES: Record<CardTone, string> = {
  default: 'border-border-warm bg-white',
  translucent: 'border-border-warm bg-white/75',
  sage: 'border-sage/25 bg-sage-soft/60',
  sageSolid: 'border-sage/25 bg-sage-soft',
  subtle: 'border-border-warm bg-cream',
  dashed: 'border-dashed border-border-muted bg-white/70',
  terracotta: 'border-terracotta/30 bg-white',
};

const PADDING_CLASSES: Record<CardPadding, string> = {
  none: '',
  sm: 'p-4',
  md: 'p-5',
  lg: 'p-6',
};

const SHADOW_CLASSES: Record<CardShadow, string> = {
  none: '',
  '2xs': 'shadow-2xs',
  sm: 'shadow-sm',
  md: 'shadow-md',
};

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  tone?: CardTone;
  padding?: CardPadding;
  shadow?: CardShadow;
  as?: 'div' | 'section';
  children?: ReactNode;
}

export const Card = forwardRef<HTMLDivElement, CardProps>(function Card(
  { tone = 'default', padding = 'md', shadow, as = 'div', className = '', children, ...rest },
  ref
) {
  const Tag = as;
  const resolvedShadow = shadow ?? (tone === 'default' || tone === 'terracotta' ? '2xs' : 'none');
  return (
    <Tag
      ref={ref}
      className={`rounded-2xl border ${TONE_CLASSES[tone]} ${PADDING_CLASSES[padding]} ${SHADOW_CLASSES[resolvedShadow]} ${className}`}
      {...rest}
    >
      {children}
    </Tag>
  );
});

export function EmptyState({
  tone = 'neutral',
  className = '',
  children,
}: {
  tone?: 'neutral' | 'sage';
  className?: string;
  children: ReactNode;
}) {
  const toneCls =
    tone === 'sage'
      ? 'border-sage/30 bg-sage-soft/40 text-sage-dark'
      : 'border-border-warm bg-white text-ink-muted';
  return (
    <p className={`rounded-xl border border-dashed px-4 py-3 text-xs ${toneCls} ${className}`.trim()}>
      {children}
    </p>
  );
}
