import { useCallback, useEffect, useRef, useState } from 'react';
import type { Result, TaskError } from '../../contracts/result';

type Unsubscribe = () => void;
export interface Live<T> { data: T | undefined; error: TaskError | undefined; loading: boolean; reload: () => void }

/**
 * Subscribes before the first query (as the core contracts require) and re-queries on any invalidation.
 * Only the newest request may land, so late replies never overwrite fresher data.
 */
export function useLive<T>(query: () => Promise<Result<T>>, subscribe: Array<(listener: () => void) => Unsubscribe>, deps: unknown[]): Live<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<TaskError>();
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const queryRef = useRef(query);
  queryRef.current = query;
  const run = useCallback(() => {
    const mine = ++generation.current;
    void queryRef.current().then((result) => {
      if (mine !== generation.current) return;
      setLoading(false);
      if (result.ok) { setData(result.value); setError(undefined); } else setError(result.error);
    }, (reason: unknown) => {
      if (mine !== generation.current) return;
      setLoading(false);
      setError({ code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: String(reason) });
    });
  }, []);
  useEffect(() => {
    setLoading(true);
    const offs = subscribe.map((on) => on(run));
    run();
    return () => { generation.current++; offs.forEach((off) => off()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, loading, reload: run };
}

/** Re-renders when the civil date or minute changes, so “today” and the now-line roll over by themselves. */
export function useClock(stepMs = 30_000): number {
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setTick(Date.now()), stepMs); return () => clearInterval(id); }, [stepMs]);
  return tick;
}
