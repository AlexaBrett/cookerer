import { useCallback, useState } from 'react';
import { errMsg } from '../utils/recipeHelpers';
import { useAbortableTask } from './useAbortableTask';

export type StatusMsg = { ok: boolean; msg: string } | null;

export function useProviderTest<TItem>(fallbackError: string) {
  const [items, setItems] = useState<TItem[]>([]);
  const [status, setStatus] = useState<StatusMsg>(null);
  const task = useAbortableTask();

  const reset = useCallback(() => {
    task.abort();
    setStatus(null);
    setItems([]);
  }, [task.abort]);

  const run = useCallback(
    async (fn: (signal: AbortSignal) => Promise<{ items: TItem[]; message: string }>) => {
      setStatus(null);
      const res = await task.run(fn, {
        onError: (err) => {
          setItems([]);
          setStatus({ ok: false, msg: errMsg(err, fallbackError) });
        },
      });
      if (!res.aborted && res.ok) {
        setItems(res.value.items);
        setStatus({ ok: true, msg: res.value.message });
      }
    },
    [task.run, fallbackError]
  );

  return { items, testing: task.running, status, run, abort: task.abort, reset };
}
