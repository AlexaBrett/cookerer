import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

export interface HoverCardProps {
  trigger: ReactNode;
  triggerAriaLabel?: string;
  align?: 'left' | 'right-sm' | 'field';
  width?: 'md' | 'lg';
  children: ReactNode;
}

const WIDTH_CLASSES = {
  md: { base: 'w-72', sm: 'sm:w-72' },
  lg: { base: 'w-80', sm: 'sm:w-80' },
} as const;

export function HoverCard({
  trigger,
  triggerAriaLabel,
  align = 'left',
  width = 'md',
  children,
}: HoverCardProps) {
  const tooltipId = useId();
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open]);

  const w = WIDTH_CLASSES[width];
  const wrapperPositionCls = align === 'field' ? 'static sm:relative' : 'relative';
  const popoverPositionCls =
    align === 'field'
      ? `inset-x-0 sm:inset-x-auto sm:left-0 ${w.sm}`
      : align === 'right-sm'
        ? `left-0 ${w.base} max-w-[calc(100vw-4.5rem)] sm:right-0 sm:left-auto`
        : `left-0 ${w.base} max-w-[calc(100vw-4.5rem)]`;

  return (
    <span
      ref={containerRef}
      className={`${wrapperPositionCls} inline-flex items-center`}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setOpen(true); }}
      onPointerLeave={(e) => { if (e.pointerType === 'mouse') setOpen(false); }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        type="button"
        aria-label={triggerAriaLabel}
        aria-describedby={tooltipId}
        aria-expanded={open}
        onFocus={(e) => {
          if (e.currentTarget.matches(':focus-visible')) setOpen(true);
        }}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex cursor-help items-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-terracotta/50"
      >
        {trigger}
      </button>
      <div
        id={tooltipId}
        role="tooltip"
        className={`absolute bottom-full z-30 pb-2 transition-opacity duration-150 ${popoverPositionCls} ${
          open ? 'pointer-events-auto visible opacity-100' : 'pointer-events-none invisible opacity-0'
        }`}
      >
        <div className="rounded-xl border border-border-warm bg-white p-3.5 text-left text-xs font-normal normal-case tracking-normal text-ink-muted shadow-lg">
          {children}
        </div>
      </div>
    </span>
  );
}
