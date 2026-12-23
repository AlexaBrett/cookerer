import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { resetConfirmModalLock } from '../src/components/ui';
import { resetMiseEnPlaceMemoryOverride } from '../src/utils/prepModePreference';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  resetConfirmModalLock();
  resetMiseEnPlaceMemoryOverride();
});

if (typeof globalThis.ResizeObserver === 'undefined') {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
}

if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
}
