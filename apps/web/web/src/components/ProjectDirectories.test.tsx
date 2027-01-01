// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDirectory } from '@cindy/maker-shared/project-alias-sync';

import { api } from '../api';
import { I18nProvider } from '../i18n';
import type { ProjectSummary } from '../projects';
import { ProjectDirectories } from './ProjectDirectories';

const docs: ProjectDirectory = { path: '/work/docs', access: 'read' };
const notes: ProjectDirectory = { path: '/work/notes', access: 'write' };
const project = {
  id: 'dev-mac::app',
  deviceId: 'dev-mac',
  deviceName: 'MacBook',
  deviceOnline: true,
  dir: '/work/app',
  platform: 'darwin',
  folderMissing: false,
  directoriesSource: {},
} as ProjectSummary;

describe('ProjectDirectories', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onChanged = vi.fn();

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    onChanged.mockClear();
    vi.useFakeTimers();
    vi.spyOn(api, 'listRunnerDirectory').mockImplementation(async (_deviceId, path) => ({
      path: path === '~' ? '/work' : path.replace(/^~/, '/work'),
      parent: '/',
      entries: [],
    }));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const render = (directories: readonly ProjectDirectory[], patch: Partial<ProjectSummary> = {}) =>
    act(async () => {
      root.render(
        <I18nProvider>
          <ProjectDirectories project={{ ...project, ...patch }} directories={directories} onChanged={onChanged} />
        </I18nProvider>,
      );
    });
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const click = (target: HTMLElement | null | undefined) => act(async () => target!.click());
  const rows = () =>
    [...container.querySelectorAll('.nara-project-directories > li')].map((row) =>
      [...row.querySelectorAll('span')].map((cell) => cell.textContent).join(' | '),
    );
  const alert = () => container.querySelector<HTMLElement>('[role="alert"]');
  const dialog = () => container.querySelector<HTMLElement>('[role="dialog"]');
  const grant = (label: 'Read only' | 'Read and write') =>
    [...dialog()!.querySelectorAll('button')].find((el) => el.textContent === label)!;
  /** Past the pause the picker makes before it reads what was typed. */
  const listed = () => act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
  const choose = async (path: string) => {
    await click(button('Add directory'));
    await listed();
    const input = dialog()!.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, `${path}/`);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await listed();
    expect(api.listRunnerDirectory).toHaveBeenLastCalledWith('dev-mac', path);
    return input;
  };

  it('shows what tasks may do in each directory and grants exactly the access pressed', async () => {
    const edit = vi.spyOn(api, 'editProjectDirectory').mockResolvedValue([docs, notes]);
    await render([docs]);
    expect(rows()).toEqual(['/work/docs | Read only']);
    const input = await choose('/work/notes');
    // Enter only moves on to the narrower choice; it does not make one.
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(edit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(grant('Read only'));

    await click(grant('Read and write'));
    expect(edit.mock.calls).toEqual([['dev-mac', '/work/app', { path: '/work/notes', access: 'write', askedAt: expect.any(Number) }]]);
    expect(dialog()).toBeNull();
    expect(rows()).toEqual(['/work/docs | Read only', '/work/notes | Read and write']);
    expect(onChanged).toHaveBeenCalledWith('dev-mac');

    // A redraw from the same read keeps the answer. A later read wins, also when another device
    // has put the list back to what it was before.
    await render([docs]);
    expect(rows()).toHaveLength(2);
    await render([docs], { directoriesSource: {} });
    expect(rows()).toEqual(['/work/docs | Read only']);
  });

  it('refuses a directory overlapping the project, and offers only the other access for one it has', async () => {
    await render([docs]);
    await choose('/work');
    expect(dialog()!.textContent).toContain('Overlaps');
    expect(grant('Read only').disabled && grant('Read and write').disabled).toBe(true);
    await click(button('Close'));
    await choose('/work/docs');
    expect(grant('Read only').disabled).toBe(true);
    expect(grant('Read and write').disabled).toBe(false);
  });

  it('grants nothing while a directory inside the chosen one is highlighted but not opened', async () => {
    vi.mocked(api.listRunnerDirectory).mockImplementation(async (_deviceId, path) => ({
      path,
      parent: '/',
      entries: path === '/work/notes' ? [{ name: 'private', path: '/work/notes/private' }] : [],
    }));
    const edit = vi.spyOn(api, 'editProjectDirectory').mockResolvedValue([docs]);
    await render([docs]);
    const input = await choose('/work/notes');
    expect(grant('Read only').disabled).toBe(false);
    const press = (key: string) =>
      act(async () => void input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
    await press('ArrowDown');
    expect(grant('Read only').disabled && grant('Read and write').disabled).toBe(true);
    await press('Enter');
    await listed();
    await click(grant('Read only'));
    expect(edit.mock.calls[0]![2]).toMatchObject({ path: '/work/notes/private', access: 'read' });
  });

  it('keeps the dialog open with the reason when the device refuses', async () => {
    vi.spyOn(api, 'editProjectDirectory').mockRejectedValue(
      new Error('[IPC_ERROR] [INVALID_PARAMS] Project directories must not overlap'),
    );
    await render([docs]);
    await choose('/work/notes');
    await click(grant('Read only'));
    expect(alert()?.title).toContain('must not overlap');
    expect(dialog()).not.toBeNull();
    expect(grant('Read only').disabled).toBe(false);
    expect(rows()).toEqual(['/work/docs | Read only']);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('keeps a directory listed until the device let go of it', async () => {
    let settle!: (directories: ProjectDirectory[]) => void;
    const edit = vi
      .spyOn(api, 'editProjectDirectory')
      .mockReturnValueOnce(new Promise((resolve) => (settle = resolve)));
    await render([docs, notes]);
    button('Remove docs')!.focus();
    await click(button('Remove docs'));
    await click(button('Remove notes'));
    expect(rows()).toHaveLength(2);
    expect(edit.mock.calls).toEqual([['dev-mac', '/work/app', { path: '/work/docs', access: null, askedAt: expect.any(Number) }]]);
    await act(async () => settle([notes]));
    expect(rows()).toEqual(['/work/notes | Read and write']);
    expect(document.activeElement).toBe(button('Add directory'));

    edit.mockRejectedValueOnce(new Error("[IPC_ERROR] ENOENT: no such file or directory, realpath '/gone'"));
    await click(button('Remove notes'));
    expect(alert()?.textContent).toContain('no longer exists');
    expect(alert()?.title).toContain('/gone');
    expect(rows()).toHaveLength(1);
  });

  it('offers nothing to change while the device is offline', async () => {
    await render([docs], { deviceOnline: false });
    expect(rows()).toEqual(['/work/docs | Read only']);
    expect(button('Add directory')!.disabled && button('Remove docs')!.disabled).toBe(true);
  });

  it('takes no eleventh directory, but still changes the access of one it has', async () => {
    await render(Array.from({ length: 10 }, (_, i) => ({ path: `/d${i}`, access: 'write' as const })));
    await choose('/work/notes');
    expect(dialog()!.textContent).toContain('Limit reached (10)');
    expect(grant('Read only').disabled && grant('Read and write').disabled).toBe(true);
    await click(button('Close'));
    await choose('/d3');
    expect(grant('Read only').disabled).toBe(false);
  });
});
