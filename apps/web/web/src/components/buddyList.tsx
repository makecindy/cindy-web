import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useI18n } from '../i18n';

/**
 * A list kept on a buddy's computer. `items` is null while its real state is unknown.
 * Use it in a component keyed by buddy and computer, so an answer for another buddy never lands.
 */
export function useBuddyList<T>(
  active: boolean,
  read: () => Promise<T[]>,
  describe: (cause: unknown) => string,
  trackWork: (delta: 1 | -1) => void,
) {
  const [items, setItems] = useState<T[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const mounted = useRef(true);
  const seq = useRef(0);
  const latest = useRef<Promise<T[] | null>>(Promise.resolve(null));
  const describeRef = useRef(describe);
  describeRef.current = describe;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Resolves to the list on screen, or null when it could not be read. */
  const load = useCallback((): Promise<T[] | null> => {
    const mine = ++seq.current;
    const run = (async () => {
      let next: T[] | null = null;
      let failure: string | null = null;
      try {
        next = await read();
      } catch (cause) {
        failure = describeRef.current(cause);
      }
      if (!mounted.current) return null;
      if (mine !== seq.current) return latest.current;
      // After a failure, not knowing is better than switches that may be wrong.
      setItems(next);
      setLoadError(failure);
      setLoading(false);
      return next;
    })();
    latest.current = run;
    setLoading(true);
    return run;
  }, [read]);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  const working = busy !== null;
  useEffect(() => {
    if (!working) return;
    trackWork(1);
    return () => trackWork(-1);
  }, [working, trackWork]);

  /** Runs one change and always ends with what the computer says, also when its answer got lost. */
  const change = async (
    key: string,
    act: () => Promise<void>,
    apply: (items: T[]) => T[],
    done: (items: T[]) => boolean,
  ) => {
    setBusy(key);
    setError(null);
    try {
      await act();
      if (!mounted.current) return;
      setItems((current) => current && apply(current));
      void load();
    } catch (cause) {
      if (!mounted.current) return;
      const current = await load();
      if (!mounted.current) return;
      if (current && !done(current)) setError(describeRef.current(cause));
    }
    setBusy(null);
  };

  return { items, loading, loadError, error, setError, busy, setBusy, mounted, load, change };
}

export function BuddyListNotice({
  message,
  onRetry,
  retryDisabled,
}: {
  message: string | null;
  onRetry?: () => void;
  retryDisabled?: boolean;
}) {
  const { t } = useI18n();
  if (!message) return null;
  return (
    <div className="nara-buddy-settings-alert" role="alert">
      <AlertTriangle size={14} aria-hidden="true" />
      <span className="nara-buddy-settings-alert-text">{message}</span>
      {onRetry && (
        <button
          type="button"
          className="nara-btn-secondary nara-buddy-settings-inline-btn"
          disabled={retryDisabled}
          onClick={onRetry}
        >
          {t('buddy.settings.retry')}
        </button>
      )}
    </div>
  );
}
