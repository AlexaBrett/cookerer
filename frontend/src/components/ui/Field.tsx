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
type ControlSize = 'sm' | 'md' | 'lg' | 'title';

interface SharedControlProps {
  surface?: ControlSurface;
  controlSize?: ControlSize;
  fullWidth?: boolean;
}

const CONTROL_SURFACE_CLS: Record<ControlSurface, string> = {
  cream: 'border-border-warm bg-cream text-ink focus:border-terracotta focus:bg-white',
  white: 'border-border-warm bg-white text-ink focus:border-terracotta',
};

const CONTROL_SIZE_CLS: Record<ControlSize, string> = {
  sm: 'rounded-lg px-2.5 py-1.5 text-xs',
  md: 'rounded-xl px-3 py-2 text-sm',
  lg: 'rounded-xl px-3.5 py-3 text-sm',
  title: 'rounded-xl px-3.5 py-2.5 text-base font-medium',
};

function controlClasses(surface: ControlSurface, size: ControlSize, fullWidth: boolean, className: string): string {
  return `${fullWidth ? 'w-full' : 'w-auto'} border focus:outline-none disabled:opacity-50 ${CONTROL_SURFACE_CLS[surface]} ${CONTROL_SIZE_CLS[size]} ${className}`.trim();
}

export const Input = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement> & SharedControlProps
>(function Input({ surface = 'cream', controlSize = 'md', fullWidth = true, className = '', ...rest }, ref) {
  return <input ref={ref} className={controlClasses(surface, controlSize, fullWidth, className)} {...rest} />;
});

export const Select = forwardRef<
  HTMLSelectElement,
  SelectHTMLAttributes<HTMLSelectElement> & SharedControlProps
>(function Select({ surface = 'white', controlSize = 'md', fullWidth = true, className = '', ...rest }, ref) {
  return <select ref={ref} className={controlClasses(surface, controlSize, fullWidth, className)} {...rest} />;
});

export const Textarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement> & SharedControlProps
>(function Textarea({ surface = 'white', controlSize = 'md', fullWidth = true, className = '', ...rest }, ref) {
  return <textarea ref={ref} className={controlClasses(surface, controlSize, fullWidth, className)} {...rest} />;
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
