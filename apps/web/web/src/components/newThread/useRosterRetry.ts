import { useEffect } from 'react';
import { api } from '../../api';
import type { ApplyMetaStateFn } from './types';

const RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 20_000, 30_000, 60_000];

export function useRosterRetry({
  enabled,
  accountScope,
  executorId,
  applyMetaState,
}: {
  enabled: boolean;
  accountScope: string;
  executorId: string;
  applyMetaState: ApplyMetaStateFn;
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
      const meta = await api.getRunnerMeta(executorId, { onlyStale: true }).catch(() => null);
      reading = false;
      if (!active) return;
      if (meta) {
        applyMetaState(meta, executorId, { isLive: true });
        if (!meta.agentsLoadError) void api.getRunnerRemoteCatalogs(executorId).catch(() => undefined);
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
