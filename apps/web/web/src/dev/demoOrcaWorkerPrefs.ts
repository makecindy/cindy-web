import type { OrcaWorkerPermissionPreference } from '@cindy/device-link';
import { isFullAccessLeadPermissionMode, type OrcaWorkerPermissionMode } from '@cindy/maker-shared/orca-team';

/** What each computer remembers for new Workers. Studio starts with a permission set by hand. */
export function createDemoOrcaWorkerPrefs(refuse: (code: string, message: string) => Error) {
  const overrides = new Map<string, OrcaWorkerPermissionMode | null>([['runner-studio', 'auto']]);
  const read = (deviceId: string): OrcaWorkerPermissionPreference => ({
    defaultMode: 'bypassPermissions',
    override: overrides.get(deviceId) ?? null,
    canSkipFullAccessConfirmation: true,
    followsLeadPermissionDefault: true,
  });
  return {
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
