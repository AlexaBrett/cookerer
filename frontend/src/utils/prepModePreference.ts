import { useCallback, useEffect, useState } from 'react';

const STORAGE_KEY = 'cookerer:mise-en-place-enabled';
const CHANGE_EVENT = 'cookerer:prep-mode-change';

export function readMiseEnPlacePreference(): boolean {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'false') return false;
    if (raw === 'true') return true;
  } catch {
    // ignore private browsing / storage errors
  }
  return true;
}

export function writeMiseEnPlacePreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(new CustomEvent<boolean>(CHANGE_EVENT, { detail: enabled }));
}

export function useMiseEnPlacePreference(): [boolean, (enabled: boolean) => void] {
  const [enabled, setEnabledState] = useState<boolean>(() => readMiseEnPlacePreference());

  useEffect(() => {
    const onCustom = (e: Event) => {
      const custom = e as CustomEvent<boolean>;
      if (typeof custom.detail === 'boolean') {
        setEnabledState(custom.detail);
      } else {
        setEnabledState(readMiseEnPlacePreference());
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY || e.key === null) {
        setEnabledState(readMiseEnPlacePreference());
      }
    };
    window.addEventListener(CHANGE_EVENT, onCustom);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, onCustom);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const setEnabled = useCallback((next: boolean) => {
    setEnabledState(next);
    writeMiseEnPlacePreference(next);
  }, []);

  return [enabled, setEnabled];
}
