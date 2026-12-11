import { forwardRef, type HTMLAttributes, type ReactNode } from 'react';

export type CardTone = 'default' | 'sage' | 'sageSolid' | 'subtle' | 'dashed' | 'terracotta';
export type CardPadding = 'none' | 'sm' | 'md' | 'lg';

const TONE_CLASSES: Record<CardTone, string> = {
  default: 'border-[#E5DDD2] bg-white shadow-2xs',
  sage: 'border-[#3D6B56]/25 bg-[#EFF5F2]/60',
  sageSolid: 'border-[#3D6B56]/25 bg-[#EFF5F2]',
  subtle: 'border-[#E5DDD2] bg-[#FAF7F2]',
  dashed: 'border-dashed border-[#DFD5C7] bg-white/70',
  terracotta: 'border-[#C8553D]/30 bg-white shadow-2xs',
};

const PADDING_CLASSES: Record<CardPadding, string> = {
  none: '',
  sm: 'p-4',
  md: 'p-5',
  lg: 'p-6',
};

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  tone?: CardTone;
  padding?: CardPadding;
  as?: 'div' | 'section';
  children?: ReactNode;
}

export const Card = forwardRef<HTMLDivElement, CardProps>(function Card(
  { tone = 'default', padding = 'md', as = 'div', className = '', children, ...rest },
  ref
) {
  const Tag = as;
  return (
    <Tag
      ref={ref}
      className={`rounded-2xl border ${TONE_CLASSES[tone]} ${PADDING_CLASSES[padding]} ${className}`}
      {...rest}
    >
      {children}
    </Tag>
  );
});
