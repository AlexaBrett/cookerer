import { useCallback, useEffect, useRef, useState } from 'react';
import { isAbortError } from '../utils/recipeHelpers';

export type TaskResult<T> =
  | { aborted: true }
  | { aborted: false; ok: true; value: T }
  | { aborted: false; ok: false; error: unknown };

export function useAbortableTask() {
  const [running, setRunning] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const abort = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
  }, []);

  useEffect(() => () => { abortRef.current?.abort(); abortRef.current = null; }, []);

  const run = useCallback(async <T>(
    fn: (signal: AbortSignal) => Promise<T>,
    opts?: { onError?: (err: unknown) => void; onFinally?: () => void }
  ): Promise<TaskResult<T>> => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    try {
      const value = await fn(controller.signal);
      return controller.signal.aborted ? { aborted: true } : { aborted: false, ok: true, value };
    } catch (error) {
      if (isAbortError(error) || controller.signal.aborted) return { aborted: true };
      opts?.onError?.(error);
      return { aborted: false, ok: false, error };
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setRunning(false);
        opts?.onFinally?.();
      }
    }
  }, []);

  return { running, run, abort };
}
