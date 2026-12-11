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

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: 'bg-[#C8553D] text-white shadow-sm hover:bg-[#A9422D]',
  sage: 'bg-[#3D6B56] text-white shadow-sm hover:bg-[#2E5443]',
  secondary: 'border border-[#E5DDD2] bg-white text-[#1F1B18] hover:bg-[#F2ECE3]',
  ghost: 'text-[#6B6056] hover:bg-[#F2ECE3] hover:text-[#1F1B18]',
  ghostDanger: 'text-[#6B6056] hover:bg-rose-50 hover:text-rose-700',
  textDanger: 'text-rose-700 hover:bg-rose-50',
  danger: 'border border-[#E5DDD2] bg-white text-[#6B6056] hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700',
  softTerracotta: 'border border-[#C8553D]/30 bg-[#FDF1EE] text-[#C8553D] hover:bg-[#FBE4DF]',
  softSage: 'border border-[#3D6B56]/30 bg-white text-[#2E5443] hover:bg-[#EFF5F2]',
  dark: 'bg-[#1F1B18] text-white hover:bg-[#3A332E]',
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
      className={`inline-flex items-center justify-center transition disabled:opacity-50 ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
      {...rest}
    >
      {loading ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" /> : icon}
      {children}
    </button>
  );
});
