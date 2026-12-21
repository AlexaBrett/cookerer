import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant =
  | 'primary'
  | 'sage'
  | 'secondary'
  | 'ghost'
  | 'ghostDanger'
  | 'textDanger'
  | 'danger'
  | 'softTerracotta'
  | 'softSage'
  | 'dark'
  | 'amber'
  | 'emerald';

export type ButtonSize = 'xs' | 'sm' | 'md' | 'cta' | 'lg' | 'icon' | 'iconLg' | 'iconSm' | 'iconXs';

const FOCUS_RING_CLS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-terracotta';

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: 'bg-terracotta text-white shadow-sm hover:bg-terracotta-dark',
  sage: 'bg-sage text-white shadow-sm hover:bg-sage-dark',
  secondary: 'border border-border-warm bg-white text-ink hover:bg-sand',
  ghost: 'text-ink-muted hover:bg-sand hover:text-ink',
  ghostDanger: 'text-ink-muted hover:bg-rose-50 hover:text-rose-700',
  textDanger: 'text-rose-700 hover:bg-rose-50',
  danger: 'border border-border-warm bg-white text-ink-muted hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700',
  softTerracotta: 'border border-terracotta/30 bg-terracotta-soft text-terracotta hover:bg-terracotta-tint',
  softSage: 'border border-sage/30 bg-white text-sage-dark hover:bg-sage-soft',
  dark: 'bg-ink text-white hover:bg-ink-soft',
  amber: 'bg-amber-700 text-white hover:bg-amber-800',
  emerald: 'bg-emerald-700 text-white shadow-sm hover:bg-emerald-800',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold',
  sm: 'gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold',
  md: 'gap-1.5 rounded-xl px-3.5 py-2 text-sm font-semibold',
  cta: 'gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold',
  lg: 'gap-2 rounded-2xl px-6 py-3.5 text-base font-semibold',
  icon: 'h-9 w-9 rounded-xl',
  iconLg: 'h-10 w-10 rounded-xl',
  iconSm: 'h-7 w-7 rounded-lg',
  iconXs: 'p-1 rounded-md',
};

export function buttonClasses({
  variant = 'secondary',
  size = 'md',
  className = '',
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
} = {}): string {
  return `inline-flex items-center justify-center transition disabled:opacity-50 ${FOCUS_RING_CLS} ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`.trim();
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    loading = false,
    icon,
    disabled,
    className = '',
    type = 'button',
    children,
    ...rest
  },
  ref
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={buttonClasses({ variant, size, className })}
      {...rest}
    >
      {loading ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" /> : icon}
      {children}
    </button>
  );
});
