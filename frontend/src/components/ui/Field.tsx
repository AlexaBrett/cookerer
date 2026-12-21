import {
  forwardRef,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';

export const INPUT_BASE_CLS =
  'w-full rounded-xl border border-border-warm bg-cream text-ink focus:border-terracotta focus:bg-white focus:outline-none disabled:opacity-50';

export const INPUT_WHITE_BASE_CLS =
  'w-full rounded-xl border border-border-warm bg-white text-ink focus:border-terracotta focus:outline-none disabled:opacity-50';

export const INPUT_CLS = `${INPUT_BASE_CLS} px-3 py-2 text-sm`;
export const INPUT_WHITE_CLS = `${INPUT_WHITE_BASE_CLS} px-3 py-2 text-sm`;
export const LABEL_CLS = 'mb-1 block text-xs font-semibold uppercase tracking-wider text-ink-muted';

type ControlSurface = 'cream' | 'white';
type ControlSize = 'sm' | 'md';

function controlClasses(surface: ControlSurface, size: ControlSize, className: string): string {
  const base = surface === 'white' ? INPUT_WHITE_BASE_CLS : INPUT_BASE_CLS;
  const pad = size === 'sm' ? 'rounded-lg px-2.5 py-1.5 text-xs' : 'px-3 py-2 text-sm';
  return `${base} ${pad} ${className}`.trim();
}

export const Input = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement> & { surface?: ControlSurface; controlSize?: ControlSize }
>(function Input({ surface = 'cream', controlSize = 'md', className = '', ...rest }, ref) {
  return <input ref={ref} className={controlClasses(surface, controlSize, className)} {...rest} />;
});

export const Select = forwardRef<
  HTMLSelectElement,
  SelectHTMLAttributes<HTMLSelectElement> & { surface?: ControlSurface; controlSize?: ControlSize }
>(function Select({ surface = 'white', controlSize = 'md', className = '', ...rest }, ref) {
  return <select ref={ref} className={controlClasses(surface, controlSize, className)} {...rest} />;
});

export const Textarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement> & { surface?: ControlSurface; controlSize?: ControlSize }
>(function Textarea({ surface = 'white', controlSize = 'md', className = '', ...rest }, ref) {
  return <textarea ref={ref} className={controlClasses(surface, controlSize, className)} {...rest} />;
});

interface FieldProps {
  label: string;
  labelSuffix?: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Field({ label, labelSuffix, htmlFor, hint, className = '', children }: FieldProps) {
  return (
    <div className={className}>
      {labelSuffix ? (
        <div className="relative mb-1 flex items-center gap-1.5">
          <label htmlFor={htmlFor} className="block text-xs font-semibold uppercase tracking-wider text-ink-muted">
            {label}
          </label>
          {labelSuffix}
        </div>
      ) : (
        <label htmlFor={htmlFor} className={LABEL_CLS}>
          {label}
        </label>
      )}
      {children}
      {hint && <p className="mt-1 text-xs text-ink-muted">{hint}</p>}
    </div>
  );
}
