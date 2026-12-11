import { forwardRef, type HTMLAttributes, type ReactNode } from 'react';

export type CardTone = 'default' | 'translucent' | 'sage' | 'sageSolid' | 'subtle' | 'dashed' | 'terracotta';
export type CardPadding = 'none' | 'sm' | 'md' | 'lg';
export type CardShadow = 'none' | '2xs' | 'sm' | 'md';

const TONE_CLASSES: Record<CardTone, string> = {
  default: 'border-[#E5DDD2] bg-white',
  translucent: 'border-[#E5DDD2] bg-white/75',
  sage: 'border-[#3D6B56]/25 bg-[#EFF5F2]/60',
  sageSolid: 'border-[#3D6B56]/25 bg-[#EFF5F2]',
  subtle: 'border-[#E5DDD2] bg-[#FAF7F2]',
  dashed: 'border-dashed border-[#DFD5C7] bg-white/70',
  terracotta: 'border-[#C8553D]/30 bg-white',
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
