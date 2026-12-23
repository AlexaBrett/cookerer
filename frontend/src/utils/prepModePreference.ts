import { useCallback, useSyncExternalStore } from 'react';

const STORAGE_KEY = 'cookerer:mise-en-place-enabled';
const listeners = new Set<() => void>();
let memoryOverride: boolean | null = null;

function notifyListeners(): void {
  listeners.forEach((listener) => listener());
}

function handleStorageEvent(event: StorageEvent): void {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  memoryOverride = null;
  notifyListeners();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && typeof window !== 'undefined') {
    window.addEventListener('storage', handleStorageEvent);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== 'undefined') {
      window.removeEventListener('storage', handleStorageEvent);
    }
  };
}

function getSnapshot(): boolean {
  if (memoryOverride !== null) return memoryOverride;
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

function setPreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? 'true' : 'false');
    memoryOverride = null;
  } catch {
    memoryOverride = enabled;
  }
  notifyListeners();
}

export function resetMiseEnPlaceMemoryOverride(): void {
  memoryOverride = null;
}

export function useMiseEnPlacePreference(): [boolean, (enabled: boolean) => void] {
  const enabled = useSyncExternalStore(subscribe, getSnapshot, () => true);
  const setEnabled = useCallback((next: boolean) => setPreference(next), []);
  return [enabled, setEnabled];
}
