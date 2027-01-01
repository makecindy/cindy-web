import {
  ORCA_WORKER_ROLES_MAX,
  parseOrcaWorkerRolesMutation,
  type OrcaWorkerPermissionPreference,
  type OrcaWorkerRoleEntry,
} from '@cindy/device-link';
import {
  isFullAccessLeadPermissionMode,
  ORCA_PREDEFINED_WORKER_ROLES,
  type OrcaWorkerPermissionMode,
} from '@cindy/maker-shared/orca-team';

/** Model groups of the computers that have some. */
export function demoModelGroups(deviceId: string): { id: string; name: string }[] {
  if (deviceId !== 'runner-studio') return [];
  return [
    { id: 'daily', name: 'Daily work' },
    { id: 'deep', name: 'Hard problems' },
  ];
}

/** What each computer remembers for new Workers. Studio starts with things set by hand. */
export function createDemoOrcaWorkerPrefs(refuse: (code: string, message: string) => Error) {
  const overrides = new Map<string, OrcaWorkerPermissionMode | null>([['runner-studio', 'auto']]);
  const rolesByDevice = new Map<string, OrcaWorkerRoleEntry[]>([
    [
      'runner-studio',
      [
        {
          role: 'Lighting artist',
          task: 'Compare the night battle with the reference shots and list what is too dark.',
          permission: 'auto',
          model: {
            agent: 'claude-code',
            agentDeviceId: null,
            model: 'claude-opus-5-6',
            effort: 'high',
            fast: false,
            providerId: 'anthropic',
          },
        },
        { role: 'tester', task: 'Play the night battle for two minutes and report every frame above 16 ms.' },
      ],
    ],
  ]);
  const removed = new Set<string>();
  const rolesOf = (deviceId: string): OrcaWorkerRoleEntry[] => {
    const known = rolesByDevice.get(deviceId) ?? [];
    const builtins = ORCA_PREDEFINED_WORKER_ROLES.filter((role) => !known.some((entry) => entry.role === role));
    const listed = builtins.filter((role) => !removed.has(`${deviceId} ${role}`));
    return [...known, ...listed.map((role) => ({ role }))].slice(0, ORCA_WORKER_ROLES_MAX);
  };
  const read = (deviceId: string): OrcaWorkerPermissionPreference => ({
    defaultMode: 'bypassPermissions',
    override: overrides.get(deviceId) ?? null,
    canSkipFullAccessConfirmation: true,
    followsLeadPermissionDefault: true,
  });
  return {
    roles: (deviceId: string) => ({ roles: rolesOf(deviceId) }),
    applyRoles(deviceId: string, raw: unknown) {
      const mutation = parseOrcaWorkerRolesMutation(raw);
      const known = rolesOf(deviceId);
      const others = known.filter((entry) => entry.role !== mutation.role);
      if (mutation.kind === 'forget') {
        removed.add(`${deviceId} ${mutation.role}`);
        rolesByDevice.set(deviceId, others);
        return { ok: true };
      }
      const { kind: _kind, choice: _choice, role, task, permission, ...route } = mutation;
      const before = known.find((entry) => entry.role === role);
      const { role: _role, task: _task, permission: _permission, ...routeBefore } = before ?? { role };
      const kept = permission ?? before?.permission;
      removed.delete(`${deviceId} ${role}`);
      rolesByDevice.set(deviceId, [
        {
          role,
          ...(task === undefined ? {} : { task }),
          ...(kept ? { permission: kept } : {}),
          // One route replaces the other.
          ...(Object.keys(route).length ? route : routeBefore),
        },
        ...others,
      ]);
      return { ok: true };
    },
    permission(deviceId: string, request?: { kind?: string; confirmedFullAccess?: boolean }) {
      if (request === undefined) return read(deviceId);
      if (request.kind !== 'reset') throw refuse('INVALID_PARAMS', 'Invalid Worker permission preference operation');
      if (!request.confirmedFullAccess && overrides.get(deviceId) !== 'bypassPermissions')
        throw refuse('PERMISSION_DENIED', 'Full access confirmation required');
      overrides.set(deviceId, null);
      return read(deviceId);
    },
    /** The permission of a Worker that is being made. One that was asked for stays for the next. */
    created(deviceId: string, asked: OrcaWorkerPermissionMode | undefined, leadMode: string | null | undefined) {
      if (asked) overrides.set(deviceId, asked);
      const { defaultMode, override } = read(deviceId);
      return asked ?? (isFullAccessLeadPermissionMode(leadMode) ? 'bypassPermissions' : (override ?? defaultMode));
    },
  };
}
