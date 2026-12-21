import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import { useLatestRef } from '../../hooks/useLatestRef';
import { Button } from './Button';

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
}

type ConfirmFn = (options: string | ConfirmOptions) => Promise<boolean>;

interface ConfirmContextValue {
  openConfirm: (options: string | ConfirmOptions, owner: symbol) => Promise<boolean>;
  cancelForOwner: (owner: symbol) => void;
}

const ConfirmContext = createContext<ConfirmContextValue | null>(null);

export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  const ctxRef = useLatestRef(ctx);
  const [owner] = useState(() => Symbol('confirm-owner'));

  useEffect(() => () => { ctxRef.current?.cancelForOwner(owner); }, [owner, ctxRef]);

  return useCallback<ConfirmFn>(
    (opts) => {
      if (ctxRef.current) return ctxRef.current.openConfirm(opts, owner);
      const msg = typeof opts === 'string' ? opts : opts.message;
      return Promise.resolve(window.confirm(msg));
    },
    [owner, ctxRef]
  );
}

interface PendingConfirm extends ConfirmOptions {
  id: number;
  owner: symbol;
  resolve: (value: boolean) => void;
}

function ConfirmModal({ pending, onDecision }: { pending: PendingConfirm; onDecision: (ok: boolean) => void }) {
  const titleId = useId();
  const messageId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  useDialogFocusTrap(dialogRef, () => onDecision(false), {
    lockScroll: true,
    initialFocusRef: pending.tone === 'danger' ? cancelBtnRef : undefined,
  });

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
        aria-labelledby={titleId}
        aria-describedby={messageId}
        className="w-full max-w-md rounded-2xl border border-border-warm bg-white p-5 shadow-xl outline-none"
      >
        <h2 id={titleId} className="font-display text-lg font-semibold text-ink">
          {pending.title ?? 'Confirm action'}
        </h2>
        <p id={messageId} className="mt-2 text-sm leading-relaxed text-ink-soft">
          {pending.message}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button ref={cancelBtnRef} variant="secondary" size="sm" onClick={() => onDecision(false)}>
            {pending.cancelLabel ?? 'Cancel'}
          </Button>
          <Button
            variant={pending.tone === 'danger' ? 'dangerSolid' : 'primary'}
            size="sm"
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
  const location = useLocation();
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const pendingRef = useRef<PendingConfirm | null>(null);
  const nextIdRef = useRef(0);
  const prevLocationKeyRef = useRef(location.key);

  const settle = useCallback((result: boolean) => {
    const cur = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    cur?.resolve(result);
  }, []);

  useEffect(() => {
    if (prevLocationKeyRef.current !== location.key) {
      prevLocationKeyRef.current = location.key;
      if (pendingRef.current) settle(false);
    }
  }, [location.key, settle]);

  useEffect(() => () => {
    const cur = pendingRef.current;
    pendingRef.current = null;
    cur?.resolve(false);
  }, []);

  const openConfirm = useCallback((raw: string | ConfirmOptions, owner: symbol) => {
    if (pendingRef.current) pendingRef.current.resolve(false);
    const opts: ConfirmOptions = typeof raw === 'string' ? { message: raw } : raw;
    return new Promise<boolean>((resolve) => {
      const next: PendingConfirm = { ...opts, id: ++nextIdRef.current, owner, resolve };
      pendingRef.current = next;
      setPending(next);
    });
  }, []);

  const cancelForOwner = useCallback((owner: symbol) => {
    if (pendingRef.current?.owner === owner) settle(false);
  }, [settle]);

  const contextValue = useMemo(() => ({ openConfirm, cancelForOwner }), [openConfirm, cancelForOwner]);

  return (
    <ConfirmContext.Provider value={contextValue}>
      {children}
      {pending && <ConfirmModal key={pending.id} pending={pending} onDecision={settle} />}
    </ConfirmContext.Provider>
  );
}
