import {
  PROJECT_ALIASES_GET_CHANNEL,
  PROJECT_IMPORTS_CANCEL_CHANNEL,
  PROJECT_IMPORTS_DISMISS_CHANNEL,
  PROJECT_IMPORTS_LIST_CHANNEL,
  PROJECT_SETTINGS_SET_CHANNEL,
  parseHostProjectAliasesSnapshot,
  parseProjectImportJob,
  parseProjectImportJobs,
  type ProjectImportJob,
} from '@cindy/maker-shared/project-alias-sync';
import {
  canCloneProjects,
  type CloneProjectInput,
  type ProjectFolderPreview,
  type ProjectImportAction,
} from '../projectImports';
import { PROJECT_DEVICE_OUTDATED } from '../projects';
import type { EndpointHost } from './endpoints';
import { RUNNER_INVOKE_BUDGET_MS } from './runtime/constants';

/** Asks a device under the account the request was made for. */
function asker(host: EndpointHost, deviceId: string) {
  const { scopeGeneration } = host;
  const assertSameAccount = () => {
    if (host.scopeGeneration !== scopeGeneration) throw new Error('The account changed');
  };
  return (channel: string, args: unknown[]) =>
    host.controller.invoke(deviceId, channel, args, {
      noResultCache: true,
      // A clone would otherwise get an hour, though the device answers as soon as it has started.
      maxTimeoutMs: RUNNER_INVOKE_BUDGET_MS,
      beforeDispatch: assertSameAccount,
      preSend: assertSameAccount,
    });
}

type Ask = ReturnType<typeof asker>;

async function readOwnerStamp(ask: Ask) {
  const settings = parseHostProjectAliasesSnapshot(await ask(PROJECT_ALIASES_GET_CHANNEL, []));
  if (!settings?.ownerStamp || !canCloneProjects(settings)) throw new Error(PROJECT_DEVICE_OUTDATED);
  return settings.ownerStamp;
}

async function listImports(ask: Ask): Promise<ProjectImportJob[]> {
  return parseProjectImportJobs(await ask(PROJECT_IMPORTS_LIST_CHANNEL, []));
}

export function parseProjectFolderPreview(raw: unknown): ProjectFolderPreview {
  const found = (raw as { folderAvailability?: Record<string, unknown> } | null)?.folderAvailability;
  const { requestedPath, availablePath, existingKind } = found ?? {};
  if (typeof requestedPath !== 'string' || typeof availablePath !== 'string' || !availablePath) {
    throw new Error(PROJECT_DEVICE_OUTDATED);
  }
  return {
    requestedPath,
    availablePath,
    existing: existingKind === 'directory' ? 'directory' : existingKind ? 'other' : null,
  };
}

/** Starts a clone; null when the project it was for is already there. */
export async function cloneRunnerProject(
  host: EndpointHost,
  deviceId: string,
  input: CloneProjectInput,
): Promise<ProjectImportJob | null> {
  const ask = asker(host, deviceId);
  if (input.again) {
    const started = (await listImports(ask)).find(
      (job) =>
        job.status !== 'failed' && job.directory === input.path && job.repositoryUrl === input.repositoryUrl,
    );
    if (started) return started;
    // A device forgets a clone soon after it is done; its project stays.
    const listed = await ask('local-db:recent-workdirs:list', []);
    if (Array.isArray(listed) && listed.some((row) => row?.path === input.path && row.exists !== false)) return null;
  }
  const stamp = await readOwnerStamp(ask);
  return startClone(ask, {
    projectKey: 'local:',
    previewPath: input.path,
    repositoryUrl: input.repositoryUrl,
    shallow: input.shallow,
    value: input.name ? { name: input.name } : {},
    ...stamp,
  });
}

async function startClone(ask: Ask, request: Record<string, unknown>): Promise<ProjectImportJob> {
  const reply = (await ask(PROJECT_SETTINGS_SET_CHANNEL, [
    { create: true, asyncImport: true, field: 'profile', ...request },
  ])) as { importJob?: unknown } | null;
  const job = parseProjectImportJob(reply?.importJob);
  if (!job) throw new Error('Unexpected answer to a clone');
  return job;
}

/** Cancels a running clone, or dismisses or retries a failed one. One that has moved on is left alone. */
export async function actOnProjectImport(
  host: EndpointHost,
  deviceId: string,
  importId: string,
  action: ProjectImportAction,
): Promise<void> {
  const ask = asker(host, deviceId);
  const stamp = await readOwnerStamp(ask);
  if (action !== 'retry') {
    await ask(action === 'cancel' ? PROJECT_IMPORTS_CANCEL_CHANNEL : PROJECT_IMPORTS_DISMISS_CHANNEL, [
      { importId, ...stamp },
    ]);
    return;
  }
  const job = (await listImports(ask)).find((entry) => entry.id === importId);
  // Another device, or a try whose answer was lost, has started it again.
  if (job?.status === 'failed') {
    await startClone(ask, {
      replaceImportId: importId,
      ...(job.explicitDirectory
        ? { projectKey: `local:${job.explicitDirectory}` }
        : { projectKey: 'local:', previewPath: job.directory }),
      repositoryUrl: job.repositoryUrl,
      shallow: job.shallow === true,
      value: {
        name: job.name,
        ...(job.icon !== null ? { icon: job.icon } : {}),
        ...(job.directories?.length ? { directories: job.directories } : {}),
        ...(job.notificationsMuted !== undefined ? { notificationsMuted: job.notificationsMuted } : {}),
      },
      ...stamp,
    });
  }
}
