// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../api';
import { I18nProvider } from '../i18n';
import type { UnifiedThread } from '../types';
import { ThreadExtraFolders } from './ThreadExtraFolders';

const thread: UnifiedThread = {
  id: 'dev-1::s1',
  sessionId: 's1',
  executorId: 'dev-1',
  executorName: 'Mac Studio',
  executorOnline: true,
  title: 'Folders',
  status: 'active',
  running: false,
  needsYou: false,
  workingDir: '/work/app',
  workspaceKind: 'project',
  updatedAt: 1,
  extraDirs: ['/work/design', '/work/notes'],
};

describe('ThreadExtraFolders', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  const render = (patch: Partial<UnifiedThread> = {}, canEdit = true) =>
    act(async () => {
      root.render(
        <I18nProvider>
          <ThreadExtraFolders thread={{ ...thread, ...patch }} canEdit={canEdit} />
        </I18nProvider>,
      );
    });
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const click = (target: HTMLElement | null) => act(async () => target!.click());
  const listed = () => [...container.querySelectorAll('.nara-rside-meta-path')].map((el) => el.textContent);
  const alert = () => container.querySelector<HTMLElement>('[role="alert"]');

  it('keeps a folder listed until the computer let go of it, and takes one removal at a time', async () => {
    let settle!: (dirs: string[]) => void;
    const remove = vi
      .spyOn(api, 'removeThreadExtraDir')
      .mockReturnValue(new Promise((resolve) => (settle = resolve)));
    await render();
    button('Remove design')!.focus();
    await click(button('Remove design'));
    await click(button('Remove notes'));
    expect(listed()).toEqual(['/work/design', '/work/notes']);
    expect(button('Remove design')!.getAttribute('aria-busy')).toBe('true');
    expect(remove.mock.calls).toEqual([['dev-1::s1', '/work/design']]);

    await act(async () => settle(['/work/notes']));
    expect(listed()).toEqual(['/work/notes']);
    expect(document.activeElement).toBe(button('Remove notes'));

    // What the computer says later wins over the answer to our own removal.
    await render({ extraDirs: ['/work/design'] });
    expect(listed()).toEqual(['/work/design']);
  });

  it('says so when the computer refused or cannot do it', async () => {
    const remove = vi.spyOn(api, 'removeThreadExtraDir').mockRejectedValueOnce(
      Object.assign(new Error('[IPC_ERROR] app-server 0.144.6 is needed'), { code: 'IPC_ERROR' }),
    );
    await render();
    await click(button('Remove design'));
    expect(alert()?.textContent).toBe('Failed to save additional directories');
    expect(alert()?.title).toContain('app-server 0.144.6 is needed');
    expect(listed()).toEqual(['/work/design', '/work/notes']);

    remove.mockRejectedValueOnce(
      Object.assign(new Error('[IPC_ERROR] [UNSUPPORTED_CAPABILITY] no'), { code: 'IPC_ERROR' }),
    );
    await click(button('Remove design'));
    expect(alert()?.textContent).toContain("can't be changed from here");

    // The answer got lost, but the computer had removed it.
    await render({ extraDirs: ['/work/notes'] });
    expect(alert()).toBeNull();
    // Someone adding the folder again is not that failure coming back.
    await render();
    expect(alert()).toBeNull();
  });

  it('mentions the next turn only for a removal made while the task runs', async () => {
    vi.spyOn(api, 'removeThreadExtraDir').mockResolvedValue(['/work/notes']);
    const note = () => container.querySelector('[role="status"]')?.textContent;
    await render({ running: true });
    expect(note()).toBeUndefined();
    await click(button('Remove design'));
    expect(note()).toBe('Applies from the next turn');
    await render({ running: false, extraDirs: ['/work/notes'] });
    expect(note()).toBeUndefined();

    // The turn in progress keeps the last folder too, so it does not just vanish.
    vi.spyOn(api, 'removeThreadExtraDir').mockResolvedValue([]);
    await render({ running: true, extraDirs: ['/work/notes'] });
    await click(button('Remove notes'));
    await render({ running: true, extraDirs: [] });
    expect(listed()).toEqual([]);
    expect(note()).toBe('Applies from the next turn');
    await render({ running: false, extraDirs: [] });
    expect(container.innerHTML).toBe('');
  });

  it('only lists the folders when the task cannot be changed', async () => {
    await render({}, false);
    expect(listed()).toEqual(['/work/design', '/work/notes']);
    expect(container.querySelector('button')).toBeNull();
  });

  it.each<[string, Partial<UnifiedThread>]>([
    ['it has none', { extraDirs: [] }],
    ['its computer does not report them', { extraDirs: undefined }],
    ['it has no project', { workspaceKind: 'dialogue' }],
    ['it runs over SSH', { remoteHostId: 'ssh-1' }],
    ['its agent runs on another device', { agentKind: 'acp', agentDeviceId: 'dev-2' }],
    ['it belongs to a buddy', { isBuddyThread: true }],
    ['it is an Orca worker', { orcaRole: 'worker' }],
  ])('shows nothing for a task when %s', async (_why, patch) => {
    await render(patch);
    expect(container.innerHTML).toBe('');
  });
});
