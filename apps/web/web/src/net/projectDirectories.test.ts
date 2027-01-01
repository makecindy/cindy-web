import { describe, expect, it, vi } from 'vitest';
import type { EndpointHost } from './endpoints';
import { editProjectDirectory } from './projectDirectories';

const KEY = 'local:/work/app';
const docs = { path: '/work/docs', access: 'read' };
const notes = { path: '/work/notes', access: 'write' };

/** A device that keeps whole lists, the way the real one does. */
function makeHost(stored: unknown, patch: Record<string, unknown> = {}, key = KEY) {
  const device = { stored };
  const snapshot = () => ({
    platform: 'darwin',
    aliases: [],
    settingsSupported: true,
    settingsVersion: 6,
    ownerStamp: { dataOwnerId: 'owner-1', ownerGeneration: 3 },
    directories: { [key]: device.stored },
    ...patch,
  });
  const invoke = vi.fn(async (
    _deviceId: string,
    channel: string,
    args: unknown[],
    _opts?: { beforeDispatch?: () => void; preSend?: () => void },
  ): Promise<unknown> => {
    if (channel === 'sidebar-settings:set-project-info') {
      device.stored = (args[0] as { value: { directories: unknown } }).value.directories;
    }
    return snapshot();
  });
  const host = { scopeGeneration: 1, controller: { invoke } };
  const written = () =>
    invoke.mock.calls
      .filter(([, channel]) => channel === 'sidebar-settings:set-project-info')
      .map(([, , args]) => args[0]);
  const edit = (path: string, access: 'read' | 'write' | null, askedAt = Date.now()) =>
    editProjectDirectory(host as unknown as EndpointHost, 'dev-1', '/work/app', { path, access, askedAt });
  return { host, device, invoke, written, edit };
}

describe('editProjectDirectory', () => {
  it('sends the whole list back with the account stamp it was read under', async () => {
    const { edit, written } = makeHost([docs]);
    await expect(edit('/work/notes', 'write')).resolves.toEqual([docs, notes]);
    expect(written()).toEqual([
      {
        projectKey: KEY,
        field: 'profile',
        value: { directories: [docs, notes] },
        create: false,
        dataOwnerId: 'owner-1',
        ownerGeneration: 3,
      },
    ]);
  });

  it('keeps edits made at once and edits from another device, with the access each one had', async () => {
    const { edit, device } = makeHost([docs]);
    const [, second] = await Promise.all([edit('/work/notes', 'write'), edit('/work/design', 'read')]);
    expect(second).toEqual([docs, notes, { path: '/work/design', access: 'read' }]);

    device.stored = [notes, { path: '/from/phone', access: 'read' }];
    await expect(edit('/work/notes', null)).resolves.toEqual([{ path: '/from/phone', access: 'read' }]);
  });

  it('runs edits one after another when a project is spelled in two ways', async () => {
    const { host, device } = makeHost([], { platform: 'win32' }, 'local:C:\\Work\\App');
    const edit = (dir: string, path: string) =>
      editProjectDirectory(host as unknown as EndpointHost, 'dev-1', dir, { path, access: 'read', askedAt: Date.now() });
    await Promise.all([edit('C:\\Work\\App', 'C:\\one'), edit('c:/work/app', 'C:\\two')]);
    expect(device.stored).toHaveLength(2);
  });

  it('changes the access of a directory already there instead of listing it twice', async () => {
    const { edit } = makeHost([docs, notes]);
    await expect(edit('/work/notes/', 'read')).resolves.toEqual([docs, { path: '/work/notes', access: 'read' }]);
  });

  it('writes nothing when the device already has it that way', async () => {
    const { edit, written } = makeHost([docs]);
    await expect(edit('/work/docs', 'read')).resolves.toEqual([docs]);
    await expect(edit('/work/gone', null)).resolves.toEqual([docs]);
    expect(written()).toEqual([]);
  });

  it('never saves over a list it cannot read', async () => {
    const newer = makeHost([{ path: '/work/docs', access: 'execute' }]);
    await expect(newer.edit('/work/notes', 'read')).rejects.toThrow('cannot be read');
    expect(newer.written()).toEqual([]);
    const older = makeHost([], { settingsVersion: 5 });
    await expect(older.edit('/work/notes', 'read')).rejects.toThrow('[PROJECT_DEVICE_OUTDATED]');
    expect(older.written()).toEqual([]);
  });

  it('passes a refusal on without a second try, and still runs the next edit', async () => {
    const { edit, invoke, written } = makeHost([docs]);
    const answer = invoke.getMockImplementation()!;
    let refuse = true;
    invoke.mockImplementation(async (...call) => {
      if (refuse && call[1] === 'sidebar-settings:set-project-info') {
        throw new Error('[IPC_ERROR] [INVALID_PARAMS] Project directories must not overlap');
      }
      return answer(...call);
    });
    await expect(edit('/work', 'write')).rejects.toThrow('must not overlap');
    expect(written()).toHaveLength(1);
    refuse = false;
    await expect(edit('/work/notes', 'write')).resolves.toEqual([docs, notes]);
  });

  it.each(['beforeDispatch', 'preSend'] as const)('does not grant access after the page was told that it failed (%s)', async (check) => {
    vi.useFakeTimers();
    const { edit, invoke, device } = makeHost([docs]);
    const answer = invoke.getMockImplementation()!;
    // That long passes between the write being asked for and it going out.
    invoke.mockImplementation(async (deviceId, channel, args, opts) => {
      if (channel === 'sidebar-settings:set-project-info') vi.setSystemTime(Date.now() + 10 * 60_000);
      opts![check]!();
      return answer(deviceId, channel, args);
    });
    await expect(edit('/work/notes', 'write')).rejects.toThrow('Timed out');
    expect(device.stored).toEqual([docs]);
    vi.useRealTimers();
  });

  it('does not grant access when another tab hands the request over too late', async () => {
    const { edit, invoke, device } = makeHost([docs]);
    await expect(edit('/work/notes', 'write', Date.now() - 10 * 60_000)).rejects.toThrow('Timed out');
    expect(invoke).not.toHaveBeenCalled();
    expect(device.stored).toEqual([docs]);
  });

  it('stops when the account changes between reading and writing', async () => {
    const { host, edit, invoke, written } = makeHost([docs]);
    const answer = invoke.getMockImplementation()!;
    invoke.mockImplementationOnce(async (...call) => {
      host.scopeGeneration = 2;
      return answer(...call);
    });
    await expect(edit('/work/notes', 'write')).rejects.toThrow('account changed');
    expect(written()).toEqual([]);
  });
});
