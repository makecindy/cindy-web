import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PROJECT_IMPORTS_CHANGED_CHANNEL,
  mergeProjectImportJobState,
  parseProjectImportJobs,
  type ProjectImportJob,
} from '@cindy/maker-shared/project-alias-sync';
import { api } from './api';
import { AsyncScope } from './asyncPrimitives';
import { readRemotePush } from './net/remoteEvents';
import { canCloneProjects } from './projectImports';
import type { RunnerDevice, RunnerProjectCatalog } from './types';
import { useMinuteClock } from './useMinuteClock';

export interface DeviceProjectImport {
  device: RunnerDevice;
  job: ProjectImportJob;
}

/**
 * The repositories the user's devices clone as new projects, whoever started them. A device keeps
 * this list and announces every change to it; it is read when a device can be reached (again), and
 * every minute for an announcement that got lost.
 */
export function useProjectImports({
  enabled,
  scope,
  runners,
  catalogs,
}: {
  enabled: boolean;
  /** The signed-in account; what was read under another one is dropped. */
  scope: string;
  runners: readonly RunnerDevice[];
  catalogs: ReadonlyMap<string, RunnerProjectCatalog>;
}): {
  /** Newest first; a finished clone stays in here for as long as its device remembers it. */
  imports: DeviceProjectImport[];
  /** Reads a device's list again after something was done to it here. */
  reload: (deviceId: string) => void;
} {
  const [loaded, setLoaded] = useState(() => ({ scope, jobs: new Map<string, ProjectImportJob[]>() }));
  const [reads] = useState(() => new AsyncScope());
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  /** Counts what each device was asked and announced; an answer to anything but the last is out of date. */
  const turnsRef = useRef(new Map<string, number>());
  const now = useMinuteClock();

  const nextTurn = useCallback((deviceId: string) => {
    const turn = (turnsRef.current.get(deviceId) ?? 0) + 1;
    turnsRef.current.set(deviceId, turn);
    return turn;
  }, []);

  const update = useCallback((deviceId: string, jobs: ProjectImportJob[]) => {
    const current = scopeRef.current;
    setLoaded((prev) => {
      const known = new Map(prev.scope === current ? prev.jobs : []);
      const before = known.get(deviceId) ?? [];
      const merged = jobs.map((job) => mergeProjectImportJobState(before.find(({ id }) => id === job.id), job));
      return { scope: current, jobs: known.set(deviceId, merged) };
    });
  }, []);

  const reload = useCallback(
    (deviceId: string) => {
      const token = reads.token();
      const turn = nextTurn(deviceId);
      void api.listProjectImports(deviceId).then(
        (jobs) => {
          if (token.isCurrent() && turnsRef.current.get(deviceId) === turn) update(deviceId, jobs);
        },
        // What is shown stays; the next minute asks again.
        () => undefined,
      );
    },
    [nextTurn, reads, update],
  );

  useEffect(
    () => () => {
      reads.reset();
      turnsRef.current.clear();
    },
    [scope, reads],
  );

  const askedIds = runners
    .filter((runner) => runner.online && runner.remoteControlEnabled)
    .filter((runner) => canCloneProjects(catalogs.get(runner.deviceId)?.settings))
    .map((runner) => runner.deviceId)
    .sort()
    .join('\u0000');

  useEffect(() => {
    if (!enabled) return;
    for (const deviceId of askedIds ? askedIds.split('\u0000') : []) reload(deviceId);
  }, [enabled, scope, askedIds, now, reload]);

  useEffect(() => {
    if (!enabled) return;
    return api.subscribeEvents((event) => {
      if (event.type !== 'remote-push') return;
      const push = readRemotePush(event.data);
      if (push?.kind === 'unknown' && push.channel === PROJECT_IMPORTS_CHANGED_CHANNEL) {
        nextTurn(push.deviceId);
        update(push.deviceId, parseProjectImportJobs(push.payload));
      }
    });
  }, [enabled, nextTurn, update]);

  const imports = useMemo(
    () =>
      loaded.scope !== scope
        ? []
        : runners
            .flatMap((device) => (loaded.jobs.get(device.deviceId) ?? []).map((job) => ({ device, job })))
            .sort((a, b) => b.job.startedAt - a.job.startedAt),
    [loaded, scope, runners],
  );
  return { imports, reload };
}
