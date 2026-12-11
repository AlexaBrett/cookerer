import { useCallback, useEffect, useRef, useState } from 'react';
import { errMsg, isAbortError } from '../utils/recipeHelpers';

export type StatusMsg = { ok: boolean; msg: string } | null;

export function useProviderTest<TItem>(fallbackError: string) {
  const [items, setItems] = useState<TItem[]>([]);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<StatusMsg>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const abort = useCallback(() => {
    abortRef.current?.abort();
    setTesting(false);
  }, []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    setTesting(false);
    setStatus(null);
    setItems([]);
  }, []);

  const run = useCallback(
    async (fn: (signal: AbortSignal) => Promise<{ items: TItem[]; message: string }>) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setTesting(true);
      setStatus(null);
      try {
        const res = await fn(controller.signal);
        if (!mountedRef.current || controller.signal.aborted) return;
        setItems(res.items);
        setStatus({ ok: true, msg: res.message });
      } catch (err) {
        if (isAbortError(err) || !mountedRef.current || controller.signal.aborted) return;
        setItems([]);
        setStatus({ ok: false, msg: errMsg(err, fallbackError) });
      } finally {
        if (mountedRef.current && abortRef.current === controller) setTesting(false);
      }
    },
    [fallbackError]
  );

  return { items, testing, status, run, abort, reset };
}
