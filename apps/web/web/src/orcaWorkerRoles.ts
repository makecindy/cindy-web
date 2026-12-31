import {
  ORCA_WORKER_ROLE_TASK_MAX_LENGTH,
  type OrcaWorkerRoleEntry,
  type OrcaWorkerRolesMutation,
} from '@cindy/device-link';
import { useEffect, useRef, useState } from 'react';
import { ORCA_PREDEFINED_WORKER_ROLES, type OrcaWorkerPermissionMode } from '@cindy/maker-shared/orca-team';
import { api } from './api';

type RoleAgent = 'claude-code' | 'codex' | 'pi' | 'acp';

/** The model a role was last given, in the words of a request for a new Worker. */
export interface OrcaRoleRoute {
  /** Missing when a model group decides everything. */
  agent?: RoleAgent;
  model?: string;
  providerId?: string;
  agentDeviceId?: string | null;
  effort?: string;
  fast?: boolean | 'ultrafast';
  modelGroup?: string;
  routeTaskEffort?: string | null;
}

export const BUILTIN_ORCA_ROLE_ENTRIES: readonly OrcaWorkerRoleEntry[] = ORCA_PREDEFINED_WORKER_ROLES.map(
  (role) => ({ role }),
);

export function orcaRoleRoute(
  entry: OrcaWorkerRoleEntry | undefined,
  supports: { modelGroups: boolean } = { modelGroups: true },
): OrcaRoleRoute | null {
  const saved = entry?.pluginEngine ?? entry?.model;
  const group = saved ?? entry;
  const groupFields = supports.modelGroups && group?.modelGroup
    ? {
        modelGroup: group.modelGroup,
        ...(group.routeTaskEffort === undefined ? {} : { routeTaskEffort: group.routeTaskEffort }),
      }
    : null;
  if (!saved) return groupFields;
  return {
    agent: 'agent' in saved ? saved.agent : 'acp',
    model: saved.model,
    agentDeviceId: saved.agentDeviceId,
    ...(saved.providerId ? { providerId: saved.providerId } : {}),
    ...(saved.effort ? { effort: saved.effort } : {}),
    ...('fast' in saved && saved.fast ? { fast: saved.fast } : {}),
    ...groupFields,
  };
}

/** What the computer keeps for the role of a Worker that was just made. Left out: keep what it has. */
export function rememberOrcaRole(submitted: {
  role: string;
  task?: string;
  permission?: OrcaWorkerPermissionMode;
  /** Only a model picked by hand, for a Worker on the computer that keeps the roles. */
  model?: { agent: RoleAgent; model: string; providerId: string | null };
  modelGroup?: string;
}): OrcaWorkerRolesMutation {
  const { role, task, permission, model, modelGroup } = submitted;
  const route = model && { model: model.model, agentDeviceId: null };
  return {
    kind: 'remember',
    role,
    ...(task && task.length <= ORCA_WORKER_ROLE_TASK_MAX_LENGTH ? { task } : {}),
    ...(permission ? { permission } : {}),
    ...(modelGroup ? { modelGroup } : {}),
    ...(!model || !route
      ? {}
      : model.agent !== 'acp'
        ? { model: { ...route, agent: model.agent, providerId: model.providerId, effort: '', fast: false } }
        : model.providerId
          ? { pluginEngine: { ...route, providerId: model.providerId } }
          : {}),
  };
}

/** The roles that a computer keeps for new Workers, newest first. `null`: it did not tell. */
export function useOrcaWorkerRoles(executorId: string, enabled: boolean) {
  const [roles, setRoles] = useState<readonly OrcaWorkerRoleEntry[] | null>(null);
  const [reads, setReads] = useState(0);
  const refusedRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void api.getOrcaWorkerRoles(executorId).then(
      (next) => {
        if (cancelled) return;
        refusedRef.current = false;
        setRoles(next);
      },
      () => {
        if (!cancelled) refusedRef.current = true;
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, executorId, reads]);

  const forget = async (role: string): Promise<boolean> => {
    try {
      await api.applyOrcaWorkerRoles(executorId, { kind: 'forget', role });
    } catch (error) {
      if (!mountedRef.current) return false;
      setReads((count) => count + 1);
      throw error;
    }
    if (mountedRef.current) setRoles((current) => current && current.filter((entry) => entry.role !== role));
    return mountedRef.current;
  };
  /** The Worker exists by now, so a computer that cannot remember its role is no reason to complain. */
  const remember = async (mutation: OrcaWorkerRolesMutation, options: { dropModel?: boolean } = {}) => {
    if (refusedRef.current) return;
    const apply = (next: OrcaWorkerRolesMutation) => api.applyOrcaWorkerRoles(executorId, next).catch(() => undefined);
    // A computer keeps the model of a role that comes without one, and has no word for "no model any more".
    // It has to forget the role first.
    if (options.dropModel) await apply({ kind: 'forget', role: mutation.role });
    await apply(mutation);
  };

  return { roles, forget, remember };
}
