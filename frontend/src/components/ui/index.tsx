import type { ReactNode } from 'react';
import { Alert, Paper, Switch, Text, type PaperProps } from '@mantine/core';
import { modals } from '@mantine/modals';
import { Check } from 'lucide-react';
import type { BowlColorTheme } from '../../utils/prepBowls';

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
}

let confirmModalOpen = false;

export function resetConfirmModalLock(): void {
  confirmModalOpen = false;
}

export function confirmAction(opts: ConfirmOptions): Promise<boolean> {
  if (confirmModalOpen) return Promise.resolve(false);
  confirmModalOpen = true;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      confirmModalOpen = false;
      resolve(ok);
    };
    try {
      modals.openConfirmModal({
        title: <span className="font-display text-lg font-semibold text-ink">{opts.title}</span>,
        children: <Text size="sm" c="ink.6">{opts.message}</Text>,
        labels: { confirm: opts.confirmLabel ?? 'Confirm', cancel: opts.cancelLabel ?? 'Cancel' },
        confirmProps: { color: opts.tone === 'danger' ? 'red' : 'terracotta' },
        cancelProps: { variant: 'default' },
        onCancel: () => finish(false),
        onClose: () => finish(false),
        onConfirm: () => finish(true),
      });
    } catch {
      finish(false);
    }
  });
}

export function BowlPill({ name, bowlLetter, theme, compact = false }: {
  name: string;
  bowlLetter?: string | null;
  theme: BowlColorTheme;
  compact?: boolean;
}) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border py-0.5 text-2xs font-medium ${compact ? 'px-1.5' : 'px-2'} ${theme.pill}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${theme.dot}`} />
      {bowlLetter != null ? `${bowlLetter} · ${name}` : name}
    </span>
  );
}

export function CheckRow({
  checked, onToggle, size = 'md', variant = 'card',
  checkedBoxClassName = 'border-sage bg-sage text-white',
  uncheckedBoxClassName = 'border-border-strong bg-white',
  className = '', children,
}: {
  checked: boolean;
  onToggle: () => void;
  size?: 'sm' | 'md';
  variant?: 'card' | 'list' | 'white';
  checkedBoxClassName?: string;
  uncheckedBoxClassName?: string;
  className?: string;
  children: ReactNode;
}) {
  const rowCls =
    variant === 'list'
      ? `flex w-full items-start gap-3 px-3.5 py-3 text-left transition ${checked ? 'bg-cream/70 text-ink-muted' : 'bg-white text-ink hover:bg-cream/50'}`
      : variant === 'white'
      ? `flex w-full items-start gap-2.5 rounded-xl border px-3 py-2 text-left text-sm transition ${checked ? 'border-sage/25 bg-white/60 text-ink-muted' : 'border-white bg-white text-ink hover:border-sage/40'}`
      : `flex w-full items-start gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${checked ? 'border-sage/30 bg-sage-soft/60 text-ink-muted' : 'border-border-warm bg-cream/50 text-ink hover:border-sage/50'}`;
  const boxSize = size === 'sm' ? 'h-4 w-4 rounded' : 'h-5 w-5 rounded-md';

  return (
    <button type="button" aria-pressed={checked} onClick={onToggle} className={`focus-ring ${rowCls} ${className}`}>
      <span aria-hidden="true" className={`mt-0.5 flex shrink-0 items-center justify-center border ${boxSize} ${checked ? checkedBoxClassName : uncheckedBoxClassName}`}>
        {checked && <Check className={size === 'sm' ? 'h-3 w-3' : 'h-3.5 w-3.5'} />}
      </span>
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  );
}

export function MiseEnPlaceToggle({ enabled, onChange, surface = 'white', className = '' }: {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  surface?: 'white' | 'cream';
  className?: string;
}) {
  const pillCls = enabled
    ? 'border-sage/30 bg-sage-soft text-sage-dark hover:bg-sage-tint'
    : surface === 'cream'
    ? 'border-border-warm bg-cream text-ink-muted hover:bg-sand hover:text-ink'
    : 'border-border-warm bg-white text-ink-muted hover:bg-sand hover:text-ink';

  return (
    <Switch
      size="xs"
      color="sage"
      label="Mise en Place"
      labelPosition="left"
      checked={enabled}
      onChange={(e) => onChange(e.currentTarget.checked)}
      aria-label="Mise en Place mode"
      wrapperProps={{
        title: enabled
          ? 'Mise en Place On — prep bowls first & (Bowl A) tags in steps. Click to switch to Cookbook mode.'
          : 'Cookbook mode — flowing cookbook-style steps without bowl tags. Click to enable Mise en Place.',
      }}
      classNames={{
        root: `inline-flex ${className}`,
        body: `items-center gap-2 cursor-pointer rounded-xl border px-2.5 py-1.5 transition sm:px-3 ${pillCls}`,
        input: 'inset-0 cursor-pointer',
        label: 'p-0 whitespace-nowrap text-xs font-semibold leading-none',
        labelWrapper: 'text-xs',
      }}
    />
  );
}

export function ParityWarningBanner({
  notes,
  onDismiss,
  heading = 'Views updated with parity warnings — please double-check:',
  className = '',
}: {
  notes: string[] | null;
  onDismiss: () => void;
  heading?: string;
  className?: string;
}) {
  if (!notes?.length) return null;
  return (
    <Alert color="yellow" p="sm" withCloseButton closeButtonLabel="Dismiss parity warning" onClose={onDismiss} className={`text-xs ${className}`}>
      <p className="font-semibold">{heading}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-4">
        {notes.map((note, idx) => <li key={idx}>{note}</li>)}
      </ul>
    </Alert>
  );
}

export function EmptyState({
  tone = 'neutral', size = 'xs', p = 'sm', py, className = '', children,
}: {
  tone?: 'neutral' | 'sage';
  size?: 'xs' | 'sm';
  p?: PaperProps['p'];
  py?: PaperProps['py'];
  className?: string;
  children: ReactNode;
}) {
  return (
    <Paper
      withBorder
      p={p}
      py={py}
      radius="md"
      className={`border-dashed ${size === 'sm' ? 'text-sm' : 'text-xs'} ${
        tone === 'sage' ? 'border-sage/30 bg-sage-soft/40 text-sage-dark' : 'border-border-warm bg-white text-ink-muted'
      } ${className}`}
    >
      {children}
    </Paper>
  );
}
