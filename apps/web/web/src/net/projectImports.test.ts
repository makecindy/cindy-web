import { describe, expect, it, vi } from 'vitest';
import type { ProjectImportJob } from '@cindy/maker-shared/project-alias-sync';
import type { EndpointHost } from './endpoints';
import { actOnProjectImport, cloneRunnerProject } from './projectImports';
import type { BrowserRuntimeContext } from './runtime/context';
import { createRunnerDirectory } from './runtime/projects';
import { isAnswerLost } from './uncertainDelivery';

const URL = 'https://github.com/owner/app.git';
const PATH = '/Users/dev/Projects/app';
const stamp = { dataOwnerId: 'owner-1', ownerGeneration: 3 };

function job(patch: Partial<ProjectImportJob> = {}): ProjectImportJob {
  return {
    id: 'job-1',
    name: 'app',
    icon: null,
    repositoryUrl: URL,
    directory: PATH,
    status: 'cloning',
    startedAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

function makeHost({
  jobs = [] as ProjectImportJob[],
  folders = [] as string[],
  gone = [] as string[],
  settingsVersion = 12,
} = {}) {
  const invoke = vi.fn(
    async (
      _deviceId: string,
      channel: string,
      _args: unknown[],
      _opts?: { beforeDispatch?: () => void; maxTimeoutMs?: number },
    ): Promise<unknown> => {
      switch (channel) {
        case 'sidebar-settings:list-project-imports':
          return jobs;
        case 'local-db:recent-workdirs:list':
          return [...folders.map((path) => ({ path, exists: true })), ...gone.map((path) => ({ path, exists: false }))];
        case 'sidebar-settings:set-project-info':
          return { importJob: job({ id: 'job-new' }) };
        case 'sidebar-settings:get-project-aliases':
          return { platform: 'darwin', aliases: [], settingsSupported: true, settingsVersion, ownerStamp: stamp };
        default:
          return { ok: true };
      }
    },
  );
  const host = { scopeGeneration: 1, controller: { invoke } };
  const sent = (channel: string) =>
    invoke.mock.calls.filter(([, name]) => name === `sidebar-settings:${channel}`).map(([, , args]) => args[0]);
  return { host: host as unknown as EndpointHost & typeof host, invoke, sent };
}

const input = { repositoryUrl: URL, shallow: true, path: PATH, again: false };

describe('cloneRunnerProject', () => {
  it('starts one background clone bound to the folder it was previewed for', async () => {
    const { host, invoke, sent } = makeHost();
    await expect(cloneRunnerProject(host, 'dev-1', { ...input, name: 'My app' })).resolves.toMatchObject({
      id: 'job-new',
    });
    expect(sent('set-project-info')).toEqual([
      {
        create: true,
        asyncImport: true,
        field: 'profile',
        projectKey: 'local:',
        previewPath: PATH,
        repositoryUrl: URL,
        shallow: true,
        value: { name: 'My app' },
        ...stamp,
      },
    ]);
    // The transport gives a clone an hour, and the dialog would wait as long for a lost answer.
    expect(invoke.mock.calls.at(-1)![3]!.maxTimeoutMs).toBeLessThan(60_000);
  });

  it('finds what a request with a lost answer started instead of cloning again', async () => {
    const running = makeHost({ jobs: [job({ repositoryUrl: 'https://host/other.git' }), job()] });
    await expect(cloneRunnerProject(running.host, 'dev-1', { ...input, again: true })).resolves.toEqual(job());
    expect(running.sent('set-project-info')).toEqual([]);

    // Finished, and forgotten by the device by now.
    const done = makeHost({ folders: [PATH] });
    await expect(cloneRunnerProject(done.host, 'dev-1', { ...input, again: true })).resolves.toBeNull();
    expect(done.sent('set-project-info')).toEqual([]);

    // Neither an earlier failure nor a project whose folder was deleted is that clone.
    const lost = makeHost({ jobs: [job({ status: 'failed' })], folders: ['/elsewhere'], gone: [PATH] });
    await cloneRunnerProject(lost.host, 'dev-1', { ...input, again: true });
    expect(lost.sent('set-project-info')).toHaveLength(1);
  });

  it('asks nothing of a device that cannot clone in the background', async () => {
    const { host, sent } = makeHost({ settingsVersion: 11 });
    await expect(cloneRunnerProject(host, 'dev-1', input)).rejects.toThrow('[PROJECT_DEVICE_OUTDATED]');
    expect(sent('set-project-info')).toEqual([]);
  });

  it('does not send a clone that waited past an account change', async () => {
    const { host, invoke } = makeHost();
    invoke.mockImplementation(async (_deviceId, _channel, _args, opts) => {
      host.scopeGeneration = 2;
      opts!.beforeDispatch!();
    });
    await expect(cloneRunnerProject(host, 'dev-1', input)).rejects.toThrow('The account changed');
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe('actOnProjectImport', () => {
  it('retries a failed clone in its place, with everything it was started with', async () => {
    const directories = [{ path: '/work/docs', access: 'read' as const }];
    const failed = job({
      status: 'failed',
      icon: 'symbol:Rocket:blue',
      shallow: true,
      directories,
      notificationsMuted: true,
    });
    const { host, sent } = makeHost({ jobs: [failed] });
    await actOnProjectImport(host, 'dev-1', 'job-1', 'retry');
    expect(sent('set-project-info')).toEqual([
      expect.objectContaining({
        replaceImportId: 'job-1',
        projectKey: 'local:',
        previewPath: PATH,
        repositoryUrl: URL,
        shallow: true,
        value: { name: 'app', icon: 'symbol:Rocket:blue', directories, notificationsMuted: true },
        ...stamp,
      }),
    ]);
  });

  it('keeps a folder that was chosen for the clone', async () => {
    const { host, sent } = makeHost({ jobs: [job({ status: 'failed', explicitDirectory: PATH })] });
    await actOnProjectImport(host, 'dev-1', 'job-1', 'retry');
    expect(sent('set-project-info')[0]).toMatchObject({ projectKey: `local:${PATH}` });
    expect(sent('set-project-info')[0]).not.toHaveProperty('previewPath');
  });

  it('does not start a clone that was already started again', async () => {
    const { host, sent } = makeHost({ jobs: [job({ id: 'job-2' })] });
    await actOnProjectImport(host, 'dev-1', 'job-1', 'retry');
    expect(sent('set-project-info')).toEqual([]);
  });

  it('cancels and dismisses under the account stamp', async () => {
    const { host, sent } = makeHost({ jobs: [job()] });
    await actOnProjectImport(host, 'dev-1', 'job-1', 'cancel');
    await actOnProjectImport(host, 'dev-1', 'job-1', 'dismiss');
    expect(sent('cancel-project-import')).toEqual([{ importId: 'job-1', ...stamp }]);
    expect(sent('dismiss-project-import')).toEqual([{ importId: 'job-1', ...stamp }]);
  });
});

describe('making a folder for a project', () => {
  it.each([
    ['fs:mkdir-p', false],
    ['fs:stat-path', true],
  ])('tells whether the folder can be there when %s fails', async (failing, mayBeThere) => {
    const invoke = async (_deviceId: string, channel: string) => {
      if (channel === failing) throw Object.assign(new Error('device offline'), { inFlight: false });
      return null;
    };
    const runtime = {
      runOrProxy: (_method: string, _args: unknown[], run: () => Promise<string>) => run(),
      controller: { invoke },
    } as unknown as BrowserRuntimeContext;
    const error = await createRunnerDirectory(runtime, 'dev-1', PATH).catch((err: unknown) => err);
    expect(isAnswerLost(error)).toBe(mayBeThere);
  });
});
