/** Repositories a device clones as new projects: what the page may show of them, and in which words. */
import {
  HOST_PROJECT_SETTINGS_VERSION_ASYNC_IMPORT,
  type ProjectCloneProgress,
  type ProjectImportFailureReason,
  type ProjectImportJob,
} from '@cindy/maker-shared/project-alias-sync';
import type { MessageKey } from './i18n';
import type { RunnerProjectCatalog } from './types';

/** From this version on a device says which folder a new project would get. */
const SETTINGS_VERSION_FOLDER_PREVIEW = 8;

export interface ProjectFolderPreview {
  /** The folder the name stands for. */
  requestedPath: string;
  /** The same one, or a numbered one next to it when something is already there. */
  availablePath: string;
  /** What is in the way; only a directory can be used as it is. */
  existing: 'directory' | 'other' | null;
}

export interface CloneProjectInput {
  /** Without credentials, as `parseProjectRepository` writes it. */
  repositoryUrl: string;
  name?: string;
  shallow: boolean;
  /** The folder it goes into, from a preview. The device refuses any other, so it clones only once. */
  path: string;
  /** The answer to the same request was lost: the clone may already be there. */
  again: boolean;
}

export type ProjectImportAction = 'cancel' | 'dismiss' | 'retry';

export function canNameProjects(catalog: RunnerProjectCatalog | undefined): boolean {
  return (catalog?.settings?.settingsVersion ?? 0) >= SETTINGS_VERSION_FOLDER_PREVIEW;
}

export function canCloneProjects(settings: { settingsVersion?: number } | null | undefined): boolean {
  return (settings?.settingsVersion ?? 0) >= HOST_PROJECT_SETTINGS_VERSION_ASYNC_IMPORT;
}

/**
 * An address without the password or token in it. A device refuses such an address, and it must not
 * stay on the screen either. The user name of an SSH address is no secret and is needed.
 */
export function withoutCredentials(address: string): string {
  return address
    .replace(/^(\s*https?:\/\/)[^/?#\s]*@/i, '$1')
    .replace(/^(\s*ssh:\/\/[^/:@\s]*)[^/\s]*@/i, '$1@')
    .replace(/^(\s*)[^/\s@:]+:[^/\s]*@/, '$1')
    .replace(/^(\s*)[^/\s@:]+@(?=[^/\s@:]+\/)/, '$1')
    .replace(/^(\s*[^?#\s]*\/[^?#\s]*)[?#].*(?:token|key|secret|passw|auth).*$/i, '$1');
}

/** What git said, without the parts of an address that sign in. */
export function readableGitError(detail: string): string {
  return detail
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s'"]*@/gi, '$1')
    .replace(/(https?:\/\/[^?#\s'"]*)[?#][^\s'"]*/gi, '$1');
}

const FAILURE_KEYS: Record<ProjectImportFailureReason, MessageKey> = {
  stalled_timeout: 'projects.clone.err.stalled',
  timeout: 'projects.clone.err.timeout',
  auth_failed: 'projects.clone.err.auth',
  not_found: 'projects.clone.err.notFound',
  network_error: 'projects.clone.err.network',
  disk_full: 'projects.clone.err.diskFull',
  directory_not_empty: 'projects.clone.err.notEmpty',
  cancelled: 'projects.clone.err.unknown',
  unknown: 'projects.clone.err.unknown',
};

export function projectImportFailureKey(job: ProjectImportJob): MessageKey {
  return FAILURE_KEYS[job.errorCode ?? 'unknown'];
}

export function cloneProgressText(
  progress: ProjectCloneProgress | undefined,
  t: (key: MessageKey) => string,
): string {
  if (!progress || progress.phase === 'connecting') return t('projects.clone.connecting');
  const phase = t(`projects.clone.phase.${progress.phase}`);
  const amount =
    progress.percent !== undefined
      ? `${phase} ${progress.percent}%`
      : progress.done
        ? `${phase} ${progress.done.toLocaleString()}`
        : phase;
  return [amount, progress.bytesText, progress.rateText].filter(Boolean).join(' · ');
}
