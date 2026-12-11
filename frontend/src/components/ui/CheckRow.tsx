import type { ReactNode } from 'react';
import { Check } from 'lucide-react';

interface CheckRowProps {
  checked: boolean;
  onToggle: () => void;
  size?: 'sm' | 'md';
  variant?: 'card' | 'list' | 'white';
  checkedBoxClassName?: string;
  uncheckedBoxClassName?: string;
  className?: string;
  children: ReactNode;
}

export function CheckRow({
  checked,
  onToggle,
  size = 'md',
  variant = 'card',
  checkedBoxClassName = 'border-[#3D6B56] bg-[#3D6B56] text-white',
  uncheckedBoxClassName = 'border-[#C8BEB0] bg-white',
  className = '',
  children,
}: CheckRowProps) {
  const rowCls =
    variant === 'list'
      ? `flex w-full items-start gap-3 px-3.5 py-3 text-left transition ${checked ? 'bg-[#FAF7F2]/70 text-[#6B6056]' : 'bg-white text-[#1F1B18] hover:bg-[#FAF7F2]/50'}`
      : variant === 'white'
      ? `flex w-full items-start gap-2.5 rounded-xl border px-3 py-2 text-left text-sm transition ${checked ? 'border-[#3D6B56]/25 bg-white/60 text-[#6B6056]' : 'border-white bg-white text-[#1F1B18] hover:border-[#3D6B56]/40'}`
      : `flex w-full items-start gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
          checked
            ? 'border-[#3D6B56]/30 bg-[#EFF5F2]/60 text-[#6B6056]'
            : 'border-[#E5DDD2] bg-[#FAF7F2]/50 text-[#1F1B18] hover:border-[#3D6B56]/50'
        }`;
  const boxSize = size === 'sm' ? 'h-4 w-4 rounded' : 'h-5 w-5 rounded-md';

  return (
    <button type="button" aria-pressed={checked} onClick={onToggle} className={`${rowCls} ${className}`}>
      <span aria-hidden="true" className={`mt-0.5 flex shrink-0 items-center justify-center border ${boxSize} ${checked ? checkedBoxClassName : uncheckedBoxClassName}`}>
        {checked && <Check className={size === 'sm' ? 'h-3 w-3' : 'h-3.5 w-3.5'} />}
      </span>
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  );
}
