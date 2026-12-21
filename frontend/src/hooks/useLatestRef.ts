import { useLayoutEffect, useRef, type RefObject } from 'react';

/** React 19 concurrent-safe ref synced to the latest value in useLayoutEffect. */
export function useLatestRef<T>(value: T): RefObject<T> {
  const ref = useRef<T>(value);
  useLayoutEffect(() => {
    ref.current = value;
  }, [value]);
  return ref;
}
