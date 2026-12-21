import { useEffect, type RefObject } from 'react';
import { useLatestRef } from './useLatestRef';

const FOCUSABLE_SEL =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const activeDialogStack: HTMLElement[] = [];

export function trapDialogTabKey(e: KeyboardEvent, dialog: HTMLElement) {
  const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SEL)).filter(
    (el) => !el.closest('[inert]')
  );
  if (focusables.length === 0) return;
  const [first, last] = [focusables[0], focusables[focusables.length - 1]];
  if (!dialog.contains(document.activeElement)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  } else if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

export function useDialogFocusTrap(
  dialogRef: RefObject<HTMLElement | null>,
  onEscape: () => void,
  { active = true, lockScroll = true }: { active?: boolean; lockScroll?: boolean } = {}
) {
  const onEscapeRef = useLatestRef(onEscape);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!active || !dialog) return;
    activeDialogStack.push(dialog);
    const prevFocused = document.activeElement as HTMLElement | null;
    const prevOverflow = lockScroll ? document.body.style.overflow : '';
    if (lockScroll) document.body.style.overflow = 'hidden';
    dialog.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || activeDialogStack[activeDialogStack.length - 1] !== dialog) return;
      if (e.key === 'Escape' && !e.repeat) {
        e.preventDefault();
        onEscapeRef.current();
      } else if (e.key === 'Tab') {
        trapDialogTabKey(e, dialog);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      const idx = activeDialogStack.lastIndexOf(dialog);
      if (idx !== -1) activeDialogStack.splice(idx, 1);
      if (lockScroll) document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
      prevFocused?.focus?.();
    };
  }, [active, lockScroll, dialogRef, onEscapeRef]);
}
