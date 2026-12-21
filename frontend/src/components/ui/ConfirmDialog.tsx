import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import { Button } from './Button';

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
}

type ConfirmFn = (options: string | ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  return useCallback<ConfirmFn>(
    (opts) => {
      if (ctx) return ctx(opts);
      const msg = typeof opts === 'string' ? opts : opts.message;
      return Promise.resolve(window.confirm(msg));
    },
    [ctx]
  );
}

interface PendingConfirm extends ConfirmOptions {
  resolve: (value: boolean) => void;
}

function ConfirmModal({ pending, onDecision }: { pending: PendingConfirm; onDecision: (ok: boolean) => void }) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useDialogFocusTrap(dialogRef, () => onDecision(false), { lockScroll: false });

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-ink/40 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onDecision(false); }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-message"
        className="w-full max-w-md rounded-2xl border border-border-warm bg-white p-5 shadow-xl outline-none"
      >
        <h2 id="confirm-dialog-title" className="font-display text-lg font-semibold text-ink">
          {pending.title ?? 'Confirm action'}
        </h2>
        <p id="confirm-dialog-message" className="mt-2 text-sm leading-relaxed text-ink-soft">
          {pending.message}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={() => onDecision(false)}>
            {pending.cancelLabel ?? 'Cancel'}
          </Button>
          <Button
            variant="primary"
            size="sm"
            className={pending.tone === 'danger' ? 'bg-rose-600 hover:bg-rose-700' : ''}
            onClick={() => onDecision(true)}
          >
            {pending.confirmLabel ?? 'Continue'}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const pendingRef = useRef<PendingConfirm | null>(null);

  const settle = useCallback((result: boolean) => {
    const cur = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    cur?.resolve(result);
  }, []);

  const confirm = useCallback<ConfirmFn>((raw) => {
    if (pendingRef.current) {
      pendingRef.current.resolve(false);
    }
    const opts: ConfirmOptions = typeof raw === 'string' ? { message: raw } : raw;
    return new Promise<boolean>((resolve) => {
      const next: PendingConfirm = { ...opts, resolve };
      pendingRef.current = next;
      setPending(next);
    });
  }, []);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending && <ConfirmModal pending={pending} onDecision={settle} />}
    </ConfirmContext.Provider>
  );
}
