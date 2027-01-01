// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ fileBrowserRemoteOp: vi.fn(), gitReviewRemoteOp: vi.fn() }));
vi.mock('../../api', () => ({ api: mocks }));

import { clearAccountCaches } from '../../accountCacheReset';
import { I18nProvider } from '../../i18n';
import { clearResourceCache } from '../../workspace/useSilentResource';
import { ChangesPane } from './ChangesPane';
import { FilesPane } from './FilesPane';
import { workspaceToolsFor } from './WorkspacePanels';

let root: Root;
let host: HTMLDivElement;
const common = {
  deviceId: 'dev-1',
  workingDir: '/w',
  online: true,
  running: false,
  mediaContext: { executorId: 'dev-1', sessionId: 'sess-1', workingDir: '/w' } as never,
  onOpenFile: vi.fn(),
};

beforeEach(() => {
  clearAccountCaches();
  clearResourceCache();
  mocks.fileBrowserRemoteOp.mockReset();
  mocks.gitReviewRemoteOp.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const show = (node: React.ReactNode) => act(async () => root.render(<I18nProvider>{node}</I18nProvider>));
const files = (workingDir: string) => (
  <FilesPane {...common} workingDir={workingDir} renderPreview={() => null} />
);

it('explains an older device without offering a pointless retry', async () => {
  mocks.fileBrowserRemoteOp.mockRejectedValue(new Error('CHANNEL_NOT_ALLOWED: file-browser:remote-op'));
  await show(files('/old'));
  expect(host.querySelector('.nara-ws-notice')?.textContent).toBeTruthy();
  expect(host.querySelector('.nara-ws-retry')).toBeNull();
});

it('reads a folder only once it is opened', async () => {
  mocks.fileBrowserRemoteOp.mockImplementation(async (_device: string, request: { relPath: string }) =>
    request.relPath === ''
      ? [{ name: 'src', relPath: 'src', type: 'directory' }]
      : [{ name: 'a.ts', relPath: 'src/a.ts', type: 'file' }],
  );
  await show(files('/tree'));
  expect(mocks.fileBrowserRemoteOp).toHaveBeenCalledTimes(1);
  await act(async () => host.querySelector<HTMLButtonElement>('[data-tree-path="src"]')!.click());
  expect(mocks.fileBrowserRemoteOp).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[data-tree-path="src/a.ts"]')).not.toBeNull();
});

it('adds a file to the message or copies its path from the row menu', async () => {
  mocks.fileBrowserRemoteOp.mockResolvedValue([
    { name: 'src', relPath: 'src', type: 'directory' },
    { name: 'my notes.md', relPath: 'my notes.md', type: 'file' },
  ]);
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const onAddToMessage = vi.fn();
  const onToast = vi.fn();
  const pane = (add?: typeof onAddToMessage) => (
    <FilesPane {...common} workingDir="/menu" renderPreview={() => null} onAddToMessage={add} onToast={onToast} />
  );
  const items = () => [...document.querySelectorAll<HTMLButtonElement>('.nara-file-row-menu [role="menuitem"]')];
  const openMenu = (path: string) =>
    act(async () => {
      host
        .querySelector(`[data-tree-path="${path}"]`)!
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
  try {
    await show(pane(onAddToMessage));
    await openMenu('src');
    expect(items()).toHaveLength(2);
    await act(async () => items()[0]!.click());
    expect(onAddToMessage).toHaveBeenCalledWith({ type: 'dir', name: 'src', relPath: 'src' });
    expect(items()).toHaveLength(0);

    // A task that takes no input can still give out paths.
    await show(pane());
    await openMenu('my notes.md');
    expect(items()).toHaveLength(1);
    await act(async () => items()[0]!.click());
    expect(writeText).toHaveBeenCalledWith('/menu/my notes.md');
    expect(onToast).toHaveBeenCalledWith('Copied', 'info');
    // The keyboard stays with the file: on its button, from where the arrows leave that row.
    const row = host.querySelector('[data-tree-path="my notes.md"]')!;
    expect(document.activeElement).toBe(row.parentElement!.querySelector('.nara-file-row-more'));
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect((document.activeElement as HTMLElement).dataset.treePath).toBe('src');
  } finally {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('says calmly that a folder has no repository', async () => {
  mocks.gitReviewRemoteOp.mockResolvedValue({
    ok: true,
    result: { scope: { repoRoot: null, disabledReason: 'non-git' } },
  });
  await show(<ChangesPane {...common} sessionId="sess-plain" />);
  expect(host.querySelector('.nara-ws-segmented')).toBeNull();
  expect(host.querySelector('.nara-ws-notice')).not.toBeNull();
});

it('offers the tools only where they can work', () => {
  const thread = { executorId: 'dev-1', workingDir: '/w', remoteHostId: null };
  expect(workspaceToolsFor(thread as never)).toEqual({ changes: true, files: true });
  expect(workspaceToolsFor({ ...thread, remoteHostId: 'ssh-1' } as never)).toEqual({ changes: true, files: false });
  expect(workspaceToolsFor({ ...thread, workingDir: null } as never)).toEqual({ changes: false, files: false });
});

it('rereads an open lazy diff when the review refreshes, and says so when that fails', async () => {
  let line = 'first';
  let failing = false;
  mocks.gitReviewRemoteOp.mockImplementation(async (_device: string, request: { op: string }) => {
    if (request.op === 'file-diff') {
      if (failing) throw new Error('timed out');
      return {
        ok: true,
        result: {
          diff: {
            path: 'a.ts',
            status: 'modified',
            additions: 1,
            deletions: 1,
            hunks: [
              {
                header: '@@ -1 +1 @@',
                oldStart: 1,
                oldLines: 1,
                newStart: 1,
                newLines: 1,
                lines: [{ type: 'add', content: line, oldLineNumber: null, newLineNumber: 1 }],
              },
            ],
          },
        },
      };
    }
    return {
      ok: true,
      result: {
        scope: { repoRoot: '/repo', branch: 'topic' },
        status: { files: [] },
        diffs: {
          unstaged: [],
          staged: [],
          capped: {
            unstaged: { files: [{ path: 'a.ts', status: 'modified', additions: 1, deletions: 1 }] },
          },
        },
      },
    };
  });
  const pane = (running: boolean) => (
    <ChangesPane {...common} running={running} sessionId="sess-lazy" />
  );
  const finishTurn = async () => {
    await show(pane(true));
    await show(pane(false));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  };
  await show(pane(false));
  await act(async () => host.querySelector<HTMLButtonElement>('.nara-ws-file-toggle')!.click());
  expect(host.textContent).toContain('first');

  line = 'second';
  await finishTurn();
  expect(host.textContent).toContain('second');
  expect(host.textContent).not.toContain('first');

  failing = true;
  await finishTurn();
  expect(host.textContent).toContain('second');
  expect(host.querySelector('.nara-ws-retry')).not.toBeNull();
});

it('keeps FilesPane memory isolated across workingDir changes and clears it on account reset', async () => {
  mocks.fileBrowserRemoteOp.mockImplementation(async (_device: string, request: { relPath?: string; op?: string }) => {
    if (request.op === 'index') return { files: ['src/a.ts'], truncated: false };
    return request.relPath === ''
      ? [{ name: 'src', relPath: 'src', type: 'directory' }]
      : [{ name: 'a.ts', relPath: 'src/a.ts', type: 'file' }];
  });

  await show(files('/dir-a'));
  await act(async () => host.querySelector<HTMLButtonElement>('[data-tree-path="src"]')!.click());
  const input = host.querySelector<HTMLInputElement>('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'secret');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.querySelector<HTMLInputElement>('input')!.value).toBe('secret');

  await show(files('/dir-b'));
  expect(host.querySelector<HTMLInputElement>('input')!.value).toBe('');
  expect(host.querySelector('[data-tree-path="src/a.ts"]')).toBeNull();

  await show(files('/dir-a'));
  expect(host.querySelector<HTMLInputElement>('input')!.value).toBe('secret');

  await act(async () => clearAccountCaches());
  expect(host.querySelector<HTMLInputElement>('input')!.value).toBe('');
  expect(host.querySelector('[data-tree-path="src/a.ts"]')).toBeNull();
});

it('drops debounced content search queries immediately when FilesPane resets', async () => {
  vi.useFakeTimers();
  mocks.fileBrowserRemoteOp.mockImplementation(async (_device: string, request: { op?: string }) => {
    if (request.op === 'searchCollect') return { matches: [], truncated: false };
    return [{ name: 'a.ts', relPath: 'a.ts', type: 'file' }];
  });

  await show(files('/dir-search'));
  const contentBtn = () => host.querySelectorAll<HTMLButtonElement>('.nara-ws-segment')[1]!;
  await act(async () => contentBtn().click());
  const input = host.querySelector<HTMLInputElement>('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'token');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(
    mocks.fileBrowserRemoteOp.mock.calls.some(
      ([, req]) => req.op === 'searchCollect' && req.query === 'token',
    ),
  ).toBe(true);
  mocks.fileBrowserRemoteOp.mockClear();

  await act(async () => clearAccountCaches());
  await act(async () => contentBtn().click());
  expect(mocks.fileBrowserRemoteOp.mock.calls.some(([, req]) => req.op === 'searchCollect')).toBe(
    false,
  );
  vi.useRealTimers();
});

it('keeps ChangesPane memory isolated across sessions and clears it on account reset', async () => {
  mocks.gitReviewRemoteOp.mockResolvedValue({
    ok: true,
    result: {
      scope: { repoRoot: '/repo', branch: 'main' },
      status: { files: [] },
      diffs: { unstaged: [], staged: [] },
      commits: [],
    },
  });

  await show(<ChangesPane {...common} sessionId="sess-a" />);
  const commitsTab = () => host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[2]!;
  await act(async () => commitsTab().click());
  expect(commitsTab().getAttribute('aria-selected')).toBe('true');

  await show(<ChangesPane {...common} sessionId="sess-b" />);
  expect(commitsTab().getAttribute('aria-selected')).toBe('false');

  await show(<ChangesPane {...common} sessionId="sess-a" />);
  expect(commitsTab().getAttribute('aria-selected')).toBe('true');

  await act(async () => clearAccountCaches());
  expect(commitsTab().getAttribute('aria-selected')).toBe('false');
});

it('opens an image file along with the other images of its folder, from the tree and from a search', async () => {
  const onOpenFile = vi.fn();
  mocks.fileBrowserRemoteOp.mockImplementation(async (_device: string, request: { op?: string }) =>
    JSON.stringify(request).includes('listAllFiles')
      ? { files: ['art/b10.png', 'art/b2.png', 'art/notes.md', 'art/sub/c.png', 'art/a.jpg'], truncated: false }
      : [
          { name: 'old', relPath: 'old', type: 'directory' },
          { name: 'b10.png', relPath: 'b10.png', type: 'file' },
          { name: 'b2.png', relPath: 'b2.png', type: 'file' },
          { name: 'notes.md', relPath: 'notes.md', type: 'file' },
        ],
  );
  await show(<FilesPane {...common} workingDir="/pics" renderPreview={() => null} onOpenFile={onOpenFile} />);
  const names = () => onOpenFile.mock.lastCall!.map((arg: unknown) =>
    Array.isArray(arg) ? arg.map((file) => file.fileName) : (arg as { fileName: string }).fileName);
  await act(async () => host.querySelector<HTMLButtonElement>('[data-tree-path="b10.png"]')!.click());
  expect(names()).toEqual(['b10.png', ['b2.png', 'b10.png']]);
  await act(async () => host.querySelector<HTMLButtonElement>('[data-tree-path="notes.md"]')!.click());
  expect(names()).toEqual(['notes.md']);

  const input = host.querySelector<HTMLInputElement>('.nara-files-field input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'b2');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await vi.waitFor(() => expect(host.querySelector('.nara-ws-hit[title="art/b2.png"]')).not.toBeNull());
  await act(async () => host.querySelector<HTMLButtonElement>('.nara-ws-hit[title="art/b2.png"]')!.click());
  expect(names()).toEqual(['b2.png', ['a.jpg', 'b2.png', 'b10.png']]);
});
