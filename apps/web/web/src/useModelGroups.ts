import { useEffect, useState } from 'react';
import { api } from './api';
import type { ModelGroupOption } from './types';

interface ModelGroups {
  /** `null`: not known, because the computer was not asked, did not answer, or has no groups to choose. */
  groups: readonly ModelGroupOption[] | null;
  asking: boolean;
}

export function useModelGroups(executorId: string | null): ModelGroups {
  const [read, setRead] = useState<{ executorId: string; groups: ModelGroups['groups'] } | null>(null);
  useEffect(() => {
    if (!executorId) {
      // The groups may change while the computer is away.
      setRead(null);
      return;
    }
    let cancelled = false;
    const settle = (groups: ModelGroups['groups']) => {
      if (!cancelled) setRead({ executorId, groups });
    };
    void api.getModelGroups(executorId).then(settle, () => settle(null));
    return () => {
      cancelled = true;
    };
  }, [executorId]);
  const answered = read !== null && read.executorId === executorId;
  return { groups: answered ? read.groups : null, asking: executorId !== null && !answered };
}
