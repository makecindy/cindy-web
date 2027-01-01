import { isScopedPeer } from '@cindy/device-link';
import { normalizeAgentDeviceId } from './modelPickerPure';
import type { UnifiedThread } from './types';

/** The computer's own plugin library, which it keeps in the same list and never lets us change. */
const LIBRARY_SLOT_PREFIX = 'cindy-library:';

/** The folders people added; undefined from a computer that does not report them. */
export function readExtraDirs(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const dirs = raw.filter(
    (dir): dir is string =>
      typeof dir === 'string' && dir.trim() !== '' && !dir.startsWith(LIBRARY_SLOT_PREFIX),
  );
  return [...new Set(dirs)];
}

/** Whether the folders in `extraDirs` are the ones this task's agent really gets. */
export function usesExtraDirs(thread: UnifiedThread): boolean {
  return (
    Boolean(thread.workingDir) &&
    thread.workspaceKind !== 'dialogue' &&
    // The computer checks these folders on its own disk, not on an SSH host behind it.
    !thread.remoteHostId &&
    !(thread.agentKind === 'acp' && normalizeAgentDeviceId(thread.agentDeviceId, thread.executorId)) &&
    !thread.isBuddyThread &&
    thread.orcaRole !== 'worker' &&
    thread.source !== 'review' &&
    !isScopedPeer(thread.executorId)
  );
}
