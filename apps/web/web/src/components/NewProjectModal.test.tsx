// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectImportJob } from '@cindy/maker-shared/project-alias-sync';

import { api } from '../api';
import { I18nProvider } from '../i18n';
import { makeProjectId } from '../projects';
import type { RunnerDevice, RunnerProjectCatalog } from '../types';
import type { DeviceProjectImport } from '../useProjectImports';
import { NewProjectModal } from './NewProjectModal';

const runner = (deviceId: string, patch: Partial<RunnerDevice> = {}) =>
  ({ deviceId, name: deviceId, online: true, remoteControlEnabled: true, platform: 'darwin', ...patch }) as RunnerDevice;
const catalog = (deviceId: string, settingsVersion = 12) =>
  ({
    deviceId,
    directories: [],
    settings: { platform: 'darwin', aliases: [], settingsVersion, creationRoot: '/work' },
  }) as unknown as RunnerProjectCatalog;
const free = (name: string) => ({ requestedPath: `/work/${name}`, availablePath: `/work/${name}`, existing: null });
const lost = () => Object.assign(new Error('timed out'), { code: 'INVOKE_TIMEOUT', inFlight: true });
const refusal = (message: string) =>
  Object.assign(new Error(`[IPC_ERROR] ${message}`), { code: 'IPC_ERROR', deviceAnswered: true });
const job = { id: 'job-1', status: 'cloning', repositoryUrl: 'https://github.com/owner/app.git', directory: '/work/app' } as ProjectImportJob;

describe('NewProjectModal', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onCreated = vi.fn();
  const onCloning = vi.fn();
  let preview: ReturnType<typeof vi.spyOn<typeof api, 'previewProjectFolder'>>;
  let clone: ReturnType<typeof vi.spyOn<typeof api, 'cloneRunnerProject'>>;
  let makeFolder: ReturnType<typeof vi.spyOn<typeof api, 'createRunnerDirectory'>>;
  let save: ReturnType<typeof vi.spyOn<typeof api, 'saveRunnerProject'>>;

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    onCreated.mockClear();
    onCloning.mockClear();
    vi.spyOn(api, 'listRunnerDirectory').mockResolvedValue({ path: '/work', parent: '/', entries: [] });
    preview = vi.spyOn(api, 'previewProjectFolder').mockImplementation(async (_deviceId, name) => free(name));
    clone = vi.spyOn(api, 'cloneRunnerProject').mockResolvedValue(job);
    makeFolder = vi.spyOn(api, 'createRunnerDirectory').mockImplementation(async (_deviceId, path) => path);
    save = vi.spyOn(api, 'saveRunnerProject').mockImplementation(async (_deviceId, { dir }) => ({ dir }));
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  const render = (
    runners = [runner('mac')],
    { imports = [], version = 12 }: { imports?: DeviceProjectImport[]; version?: number } = {},
  ) =>
    act(async () =>
      root.render(
        <I18nProvider>
          <NewProjectModal
            runners={runners}
            catalogs={new Map(runners.map(({ deviceId }) => [deviceId, catalog(deviceId, version)]))}
            imports={imports}
            onClose={() => undefined}
            onCreated={onCreated}
            onCloning={onCloning}
          />
        </I18nProvider>,
      ),
    );
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((el) => el.textContent === label) as HTMLButtonElement;
  const press = (label: string) => act(async () => button(label).click());
  const from = (label: string) =>
    act(async () =>
      [...container.querySelectorAll<HTMLElement>('.nara-seg-item')].find((el) => el.textContent === label)!.click(),
    );
  const field = (id: string) => container.querySelector<HTMLInputElement>(`#nara-new-project-${id}`)!;
  const type = (id: string, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(id), value);
      field(id).dispatchEvent(new Event('input', { bubbles: true }));
    });
  const alert = () => container.querySelector('[role="alert"]')?.textContent;

  it('makes a project from a name in the folder its device picks', async () => {
    await render();
    await from('Blank');
    await type('name', 'app');
    await press('Create project');
    expect(makeFolder).toHaveBeenCalledWith('mac', '/work/app');
    expect(save).toHaveBeenCalledWith('mac', { dir: '/work/app', create: true });
    expect(onCreated).toHaveBeenCalledWith(makeProjectId('mac', '/work/app', 'darwin'), 'mac');
  });

  it('asks before it uses or goes around a folder with that name', async () => {
    preview.mockResolvedValue({ requestedPath: '/work/app', availablePath: '/work/app-2', existing: 'directory' });
    await render();
    await from('Blank');
    await type('name', 'app');
    await press('Create project');
    expect(alert()).toBe('Folder already exists /work/app');
    expect(makeFolder).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();

    save.mockRejectedValueOnce(refusal('[INVALID_PARAMS] nope'));
    await press('Use existing folder');
    expect(makeFolder).not.toHaveBeenCalled();
    expect(save).toHaveBeenLastCalledWith('mac', { dir: '/work/app', create: true });

    await press('Create app-2');
    expect(makeFolder).toHaveBeenCalledWith('mac', '/work/app-2');
    // The folder got another name than the project.
    expect(save).toHaveBeenLastCalledWith('mac', { dir: '/work/app-2', create: true, name: 'app' });
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('asks again when the folder it offered was taken meanwhile', async () => {
    const requestedPath = '/work/app';
    preview.mockResolvedValueOnce({ requestedPath, availablePath: '/work/app-2', existing: 'directory' });
    preview.mockResolvedValue({ requestedPath, availablePath: '/work/app-3', existing: 'directory' });
    await render();
    await from('Blank');
    await type('name', 'app');
    await press('Create project');
    await press('Create app-2');
    expect(makeFolder).not.toHaveBeenCalled();
    await press('Create app-3');
    expect(makeFolder).toHaveBeenCalledWith('mac', '/work/app-3');
  });

  it('looks for a folder anew when none was made, and only then', async () => {
    makeFolder.mockRejectedValueOnce(refusal('[EACCES] nope'));
    save.mockRejectedValueOnce(refusal('[INTERNAL] nope'));
    await render();
    await from('Blank');
    await type('name', 'app');
    await press('Create project');
    await press('Create project');
    expect(preview).toHaveBeenCalledTimes(2);
    // Now its own folder is in the way.
    await press('Create project');
    expect(preview).toHaveBeenCalledTimes(2);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('does not make a folder that was to be used, when asked again', async () => {
    preview.mockResolvedValue({ requestedPath: '/work/app', availablePath: '/work/app-2', existing: 'directory' });
    save.mockRejectedValueOnce(lost());
    await render();
    await from('Blank');
    await type('name', 'app');
    await press('Create project');
    await press('Use existing folder');
    await press('Create project');
    expect(save).toHaveBeenCalledTimes(2);
    expect(makeFolder).not.toHaveBeenCalled();
  });

  it('stays with the way around a taken name whose answer was lost', async () => {
    preview.mockResolvedValue({ requestedPath: '/work/app', availablePath: '/work/app-2', existing: 'directory' });
    save.mockRejectedValueOnce(lost());
    await render();
    await from('Blank');
    await type('name', 'app');
    await press('Create project');
    await press('Create app-2');
    expect(button('Use existing folder')).toBeUndefined();
    await press('Create project');
    expect(save.mock.calls.map(([, input]) => input.dir)).toEqual(['/work/app-2', '/work/app-2']);
  });

  it('cannot use something in the way that is no folder', async () => {
    preview.mockResolvedValue({ requestedPath: '/work/app', availablePath: '/work/app-2', existing: 'other' });
    await render();
    await from('Blank');
    await type('name', 'app');
    await press('Create project');
    expect(alert()).toBe('Name already in use /work/app');
    expect(button('Use existing folder')).toBeUndefined();
  });

  it('does not make a second folder when the answer about the first one was lost', async () => {
    save.mockRejectedValueOnce(lost());
    await render();
    await from('Blank');
    await type('name', 'app');
    await press('Create project');
    expect(alert()).toContain('nothing will be created twice');
    // The first folder now is in the way of its own name.
    preview.mockResolvedValue({ requestedPath: '/work/app', availablePath: '/work/app-2', existing: 'directory' });
    await press('Create project');
    expect(save.mock.calls.map(([, input]) => input.dir)).toEqual(['/work/app', '/work/app']);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('starts a clone and hands over to the list of clones', async () => {
    await render();
    await from('Repository');
    await type('repository', 'owner/app');
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await press('Create project');
    expect(preview).toHaveBeenCalledWith('mac', 'app');
    expect(clone).toHaveBeenCalledWith('mac', {
      repositoryUrl: 'https://github.com/owner/app.git',
      shallow: true,
      path: '/work/app',
      again: false,
    });
    expect(onCloning).toHaveBeenCalledWith('mac');
  });

  it('neither shows, keeps nor sends a password pasted with an address', async () => {
    await render();
    await from('Blank');
    // Pasted where the name goes, it moves on to the field for addresses.
    await type('name', 'https://bob:s3cret@github.com/owner/app');
    expect(field('repository').value).toBe('https://github.com/owner/app');
    expect(container.innerHTML).not.toContain('s3cret');
    expect(container.querySelector('[role="status"]')!.textContent).toContain('sign-in data was removed');
    await press('Create project');
    expect(JSON.stringify([preview.mock.calls, clone.mock.calls])).not.toContain('s3cret');
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('s3cret');
  });

  it('asks about the same folder again after a lost answer, on the same device', async () => {
    clone.mockRejectedValueOnce(lost());
    await render([runner('mac'), runner('mini')]);
    await from('Repository');
    await type('repository', 'owner/app');
    await press('Create project');
    expect(alert()).toContain('nothing will be created twice');

    await render([runner('mac', { online: false }), runner('mini')]);
    // Never left the browser: the first request may still have got through.
    clone.mockRejectedValueOnce(Object.assign(new Error('offline'), { inFlight: false }));
    preview.mockResolvedValue(free('app-2'));
    await press('Create project');
    // A refused look at what is there says nothing about the first request either.
    clone.mockRejectedValueOnce(refusal('[INTERNAL] nope'));
    await press('Create project');
    await press('Create project');
    expect(clone.mock.calls.map(([deviceId, { path, again }]) => [deviceId, path, again])).toEqual([
      ['mac', '/work/app', false],
      ['mac', '/work/app', true],
      ['mac', '/work/app', true],
      ['mac', '/work/app', true],
    ]);
  });

  it('goes on only once when the clone shows up while it is asked for again', async () => {
    clone.mockRejectedValueOnce(lost());
    await render();
    await from('Repository');
    await type('repository', 'owner/app');
    await press('Create project');
    let answer: (started: ProjectImportJob) => void = () => undefined;
    clone.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await press('Create project');
    await render(undefined, { imports: [{ device: runner('mac'), job }] });
    expect(onCloning).not.toHaveBeenCalled();
    onCloning.mockImplementationOnce(() => root.render(null));
    await act(async () => answer(job));
    expect(onCloning).toHaveBeenCalledTimes(1);
  });

  it('closes by itself when the clone shows up although its answer did not', async () => {
    clone.mockRejectedValueOnce(lost());
    await render();
    await from('Repository');
    await type('repository', 'owner/app');
    await press('Create project');
    // Another clone, and one that failed here before.
    for (const other of [{ ...job, directory: '/work/other' }, { ...job, status: 'failed' as const }]) {
      await render(undefined, { imports: [{ device: runner('mac'), job: other }] });
      expect(onCloning).not.toHaveBeenCalled();
    }
    await render(undefined, { imports: [{ device: runner('mac'), job }] });
    expect(onCloning).toHaveBeenCalledWith('mac');
  });

  it('says what a device refused, and looks for a folder anew', async () => {
    clone.mockRejectedValueOnce(refusal('[PRECONDITION_FAILED] Project directory preview changed'));
    await render();
    await from('Repository');
    await type('repository', 'owner/app');
    await press('Create project');
    expect(alert()).toBe('Destination folder already exists and is not empty.');
    preview.mockResolvedValue(free('app-2'));
    clone.mockRejectedValueOnce(refusal('[PRECONDITION_FAILED] Too many repository imports are already running'));
    await press('Create project');
    expect(clone).toHaveBeenLastCalledWith('mac', expect.objectContaining({ path: '/work/app-2', again: false }));
    expect(alert()).toContain('Too many clones are already running');
  });

  it('sends nothing for an address that is none, or to a device that is too old', async () => {
    await render();
    await from('Repository');
    await type('repository', 'not a repository');
    await press('Create project');
    expect(alert()).toContain('Enter a valid');
    await type('repository', 'owner/app');
    await render(undefined, { version: 11 });
    expect(alert()).toBe('Update Cindy on that device to manage its projects.');
    expect(button('Create project').disabled).toBe(true);
    expect(clone).not.toHaveBeenCalled();
  });
});
