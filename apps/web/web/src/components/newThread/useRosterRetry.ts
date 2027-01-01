import { useEffect } from 'react';
import { api } from '../../api';
import { describeReadError } from '../../net/channelErrors';
import type { ApplyMetaStateFn } from './types';

const RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 20_000, 30_000, 60_000];

export function useRosterRetry({
  enabled,
  accountScope,
  executorId,
  applyMetaState,
  setRosterLoadError,
}: {
  enabled: boolean;
  accountScope: string;
  executorId: string;
  applyMetaState: ApplyMetaStateFn;
  setRosterLoadError: (error: string) => void;
}): void {
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let reading = false;
    let attempt = 0;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (!active || reading || document.visibilityState === 'hidden') return;
      timer = window.setTimeout(read, RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]);
    };
    const read = async () => {
      attempt += 1;
      reading = true;
      try {
        const meta = await api.getRunnerMeta(executorId, { onlyStale: true });
        if (!active) return;
        applyMetaState(meta, executorId, { isLive: true });
        if (!meta.agentsLoadError) void api.getRunnerRemoteCatalogs(executorId).catch(() => undefined);
      } catch (err) {
        if (active) setRosterLoadError(describeReadError(err));
      } finally {
        reading = false;
      }
      schedule();
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [enabled, accountScope, executorId, applyMetaState]);
}
