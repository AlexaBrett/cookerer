import { useEffect, type RefObject } from 'react';
import { useLatestRef } from './useLatestRef';

const FOCUSABLE_SEL =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const activeDialogStack: HTMLElement[] = [];
let scrollLockCount = 0;
let savedBodyOverflow = '';

function isVisibleFocusable(el: HTMLElement): boolean {
  if (el.closest('[inert]')) return false;
  if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
  return getComputedStyle(el).visibility !== 'hidden';
}

export function trapDialogTabKey(e: KeyboardEvent, dialog: HTMLElement) {
  const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SEL)).filter(isVisibleFocusable);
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
  {
    active = true,
    lockScroll = true,
    initialFocusRef,
  }: { active?: boolean; lockScroll?: boolean; initialFocusRef?: RefObject<HTMLElement | null> } = {}
) {
  const onEscapeRef = useLatestRef(onEscape);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!active || !dialog) return;
    activeDialogStack.push(dialog);
    const prevFocused = document.activeElement as HTMLElement | null;
    if (lockScroll) {
      if (scrollLockCount === 0) savedBodyOverflow = document.body.style.overflow;
      scrollLockCount += 1;
      document.body.style.overflow = 'hidden';
    }
    (initialFocusRef?.current ?? dialog).focus();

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
      if (lockScroll) {
        scrollLockCount = Math.max(0, scrollLockCount - 1);
        if (scrollLockCount === 0) document.body.style.overflow = savedBodyOverflow;
      }
      window.removeEventListener('keydown', onKeyDown);
      if (prevFocused?.isConnected) prevFocused.focus();
    };
  }, [active, lockScroll, dialogRef, initialFocusRef, onEscapeRef]);
}
