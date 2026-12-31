import {
  parseProjectRepository,
  projectCreationFolderName,
  type ProjectCloneProgress,
  type ProjectImportJob,
} from '@cindy/maker-shared/project-alias-sync';

const STEP_MS = 700;
const STEPS: readonly ProjectCloneProgress[] = [
  { phase: 'connecting' },
  { phase: 'counting', percent: 100, done: 18_204, total: 18_204 },
  { phase: 'receiving', percent: 18, bytesText: '11.20 MiB', rateText: '4.10 MiB/s' },
  { phase: 'receiving', percent: 47, bytesText: '29.64 MiB', rateText: '5.32 MiB/s' },
  { phase: 'receiving', percent: 83, bytesText: '52.10 MiB', rateText: '5.18 MiB/s' },
  { phase: 'resolving', percent: 61 },
  { phase: 'checkout', percent: 90 },
];

export interface DemoCloneRequest {
  repositoryUrl: string;
  previewPath?: string;
  replaceImportId?: string;
  shallow?: boolean;
  value?: { name?: string };
}

/**
 * Clones of the demo devices. An address with `private` in it fails; the answer about one with
 * `lost` in it never arrives, though its clone runs.
 */
export function createDemoProjectImports(deps: {
  push(deviceId: string, jobs: ProjectImportJob[]): void;
  /** The path is still free; takes it. */
  reserve(deviceId: string, path: string): boolean;
  release(deviceId: string, path: string): void;
  register(deviceId: string, path: string, name: string): void;
  refuse(code: string, message: string): Error;
  loseAnswer(): Error;
}) {
  const byDevice = new Map<string, ProjectImportJob[]>();
  let count = 0;
  const list = (deviceId: string) => byDevice.get(deviceId) ?? [];
  const store = (deviceId: string, jobs: ProjectImportJob[]) => {
    byDevice.set(deviceId, jobs);
    deps.push(deviceId, jobs);
  };
  const patch = (deviceId: string, id: string, values: Partial<ProjectImportJob>) =>
    store(
      deviceId,
      list(deviceId).map((job) => (job.id === id ? { ...job, ...values, updatedAt: Date.now() } : job)),
    );
  const run = async (deviceId: string, id: string) => {
    for (const progress of STEPS) {
      patch(deviceId, id, { progress });
      await new Promise((resolve) => setTimeout(resolve, STEP_MS));
      const job = list(deviceId).find((entry) => entry.id === id);
      if (!job) return;
      if (job.status === 'cancelling') {
        deps.release(deviceId, job.directory);
        store(deviceId, list(deviceId).filter((entry) => entry.id !== id));
        return;
      }
      if (progress.phase === 'counting' && job.repositoryUrl.includes('private')) {
        deps.release(deviceId, job.directory);
        patch(deviceId, id, {
          status: 'failed',
          errorCode: 'auth_failed',
          errorDetail: "fatal: could not read Username for '[REDACTED_URL]': terminal prompts disabled",
          finishedAt: Date.now(),
        });
        return;
      }
    }
    const job = list(deviceId).find((entry) => entry.id === id)!;
    deps.register(deviceId, job.directory, job.name);
    patch(deviceId, id, { status: 'completed', createdProjectKey: `local:${job.directory}`, finishedAt: Date.now() });
  };

  return {
    list,
    start(deviceId: string, request: DemoCloneRequest): ProjectImportJob {
      const repository = parseProjectRepository(request.repositoryUrl);
      if (!repository) throw deps.refuse('INVALID_PARAMS', 'Invalid repository URL');
      const name = request.value?.name || repository.name;
      const directory = request.previewPath ?? `/workspace/${projectCreationFolderName(name)}`;
      if (!deps.reserve(deviceId, directory)) {
        throw deps.refuse('PRECONDITION_FAILED', 'Project directory preview changed');
      }
      const now = Date.now();
      const job: ProjectImportJob = {
        id: `demo-import-${(count += 1)}`,
        name,
        icon: null,
        repositoryUrl: repository.url,
        directory,
        ...(request.shallow ? { shallow: true } : {}),
        status: 'cloning',
        startedAt: now,
        updatedAt: now,
        progress: { phase: 'connecting' },
      };
      store(deviceId, [job, ...list(deviceId).filter((entry) => entry.id !== request.replaceImportId)]);
      void run(deviceId, job.id);
      if (repository.url.includes('lost')) throw deps.loseAnswer();
      return job;
    },
    cancel(deviceId: string, id: string) {
      const ok = list(deviceId).some((job) => job.id === id && job.status === 'cloning');
      if (ok) patch(deviceId, id, { status: 'cancelling' });
      return { ok };
    },
    dismiss(deviceId: string, id: string) {
      const ok = list(deviceId).some((job) => job.id === id && job.status !== 'cloning');
      if (ok) store(deviceId, list(deviceId).filter((job) => job.id !== id));
      return { ok };
    },
  };
}
