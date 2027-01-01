// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer, type RemoteActionInvokeRequest } from '@cindy/device-link';
import { I18nProvider } from '../i18n';
import { EMPTY_STREAMING } from '../streamingReconcile';
import type { RawMessage, UnifiedThread } from '../types';
import { ThreadView } from './ThreadView';

const host = vi.hoisted(() => vi.fn());
vi.mock('../api', async (original) => {
  const real = await original<typeof import('../api')>();
  return { ...real, api: { ...real.api, remoteResourceInvoke: host } };
});

const THREAD = {
  id: 'dev-1::task',
  sessionId: 'task',
  executorId: 'dev-1',
  executorName: 'Laptop',
  executorOnline: true,
  title: 'Task',
  preview: null,
  workingDir: '/work/cindy',
  projectDir: '/work/cindy',
  projectName: 'cindy',
  remoteHostId: 'box',
  agentKind: 'cc',
  model: 'opus',
  status: 'active',
  pinned: false,
  running: false,
  needsYou: false,
  waitingOn: 'none',
  pendingInteractionCount: 0,
  createdAt: 1,
  updatedAt: 1,
} as UnifiedThread;
const memory = (key: string, title: string, scope?: string) => ({ kind: 'memory', key, title, action: 'created', scope });
const MESSAGES: RawMessage[] = [
  { id: 'm0', clientId: 'm0', role: 'user', content: 'Hi', createdAt: 1 },
  {
    id: 'm1',
    clientId: 'm1',
    role: 'assistant',
    content: 'Done.',
    createdAt: 2,
    agentMeta: {
      botLearning: [
        memory('project_pnpm.md', 'Uses pnpm', 'project'),
        memory('user_quiet.md', 'Quiet hours', 'user'),
        memory('project_old.md', 'From an older computer'),
      ],
    },
  },
];

const ok = (value: unknown) => ({ effects: [], result: { ok: true, value } });
const refusal = (code: string, message: string) => ({ effects: [], result: { ok: false, code, message } });
const lost = () => Object.assign(new Error('Request timed out'), { code: 'RPC_TIMEOUT', uncertainDelivery: true });
const refusedOutside = (code: string) =>
  Object.assign(new Error(`[IPC_ERROR] [${code}] remote resource collection maker-memory not found`), {
    code: 'IPC_ERROR',
    deviceAnswered: true,
  });

describe('a memory opened from the conversation', () => {
  let container: HTMLElement;
  let root: Root;
  /** What the computer has. */
  let stored: { title: string; body: string; updatedAt: string } | null;

  const answer = (request: RemoteActionInvokeRequest) => {
    const input = request.input as Record<string, string>;
    if (!stored) return refusal('NOT_FOUND', 'Memory not found');
    const detail = () => ({ filename: input.filename, type: 'project', ...stored });
    if (request.actionId === 'read')
      return ok({
        scopeKey: '/work/cindy',
        scope: input.scope === 'user' ? null : { scopeKey: '/work/cindy', kind: 'project', count: 1, name: 'cindy' },
        detail: detail(),
      });
    if (input.expectedUpdatedAt !== stored.updatedAt) return refusal('PRECONDITION_FAILED', 'bot-memory-changed');
    stored = request.actionId === 'delete' ? null : { title: input.title!, body: input.body!, updatedAt: 'v-mine' };
    return ok(stored ? detail() : { deleted: true });
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    stored = { title: 'Uses pnpm', body: 'Run pnpm.', updatedAt: 'v1' };
    host.mockReset().mockImplementation(async (_device: string, request: RemoteActionInvokeRequest) => answer(request));
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const show = (thread: UnifiedThread = THREAD, accountScope = 'me') =>
    act(async () =>
      root.render(
        <I18nProvider initialLocale="en">
          <ThreadView
            activeThread={thread}
            accountScope={accountScope}
            featureTabs={[]}
            activeTabId="chat"
            messages={MESSAGES}
            streaming={EMPTY_STREAMING}
            pendingInteractions={[]}
            inTurn={false}
            loadingMessages={false}
            shortcuts={{ sendMessage: 'Enter', closeTab: 'Mod+W' }}
            onSelectTab={() => undefined}
            onCloseTab={() => undefined}
            onSend={async () => undefined}
            onAbort={async () => undefined}
            onResolveInteraction={async () => undefined}
            onArchiveToggle={async () => undefined}
          />
        </I18nProvider>,
      ),
    );
  const rows = () => [...container.querySelectorAll<HTMLElement>('.nara-learned-note')];
  const openable = () => rows().filter((row) => row.tagName === 'BUTTON').map((row) => row.textContent);
  const dialog = () => document.querySelector('[role="dialog"]');
  const problem = () => dialog()?.querySelector('[role="alert"]')?.textContent ?? null;
  const body = () => dialog()?.querySelector('textarea') ?? null;
  const click = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click());
  const button = (label: string) =>
    [...(dialog()?.querySelectorAll('button') ?? [])].find(
      (item) => item.textContent === label || item.getAttribute('aria-label') === label,
    );
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(body(), value);
      body()!.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const open = async (index = 0) => {
    await show();
    await click(rows()[index]);
  };
  const requests = (actionId: string) =>
    host.mock.calls.map(([, request]) => request as RemoteActionInvokeRequest).filter((item) => item.actionId === actionId);
  /** The next write reaches the computer (or not) and its answer is lost. */
  const loseNextWrite = (arrives: boolean) =>
    host.mockImplementationOnce(async (_device: string, request: RemoteActionInvokeRequest) => {
      if (arrives) answer(request);
      throw lost();
    });

  it('asks the computer of the task for it, a project memory by where the task runs', async () => {
    await open();
    expect(openable()).toEqual(['Remembered: Uses pnpm', 'Remembered: Quiet hours']);
    expect(rows()[2]!.textContent).toContain('From an older computer');
    expect(host.mock.calls[0]![0]).toBe('dev-1');
    expect(requests('read')[0]!.input).toEqual({
      filename: 'project_pnpm.md',
      scope: 'project',
      task: { workingDir: '/work/cindy', remoteHostId: 'box' },
    });
    expect(body()!.value).toBe('Run pnpm.');
    // A task can move to another project, so the dialog names the one the memory was found in.
    expect(dialog()!.querySelector('.nara-memory-dialog-project')?.textContent).toBe('cindy');
    await click(button('Close'));
    await click(rows()[1]);
    expect(dialog()!.querySelector('.nara-memory-dialog-project')).toBeNull();
    expect(requests('read')[1]!.input).toEqual({ filename: 'user_quiet.md', scope: 'user' });
  });

  it('is plain text in a task that somebody else shares', async () => {
    const peer = sharedTaskHostPeer('share-1', 'dev-9');
    await show({ ...THREAD, id: `${peer}::task`, executorId: peer });
    expect(rows()).toHaveLength(3);
    expect(openable()).toEqual([]);
  });

  it('saves the version that was read', async () => {
    await open();
    expect(button('Save')!.disabled).toBe(true);
    await type('Run pnpm, never npm.');
    await click(button('Save'));
    expect(requests('update')[0]!.input).toEqual({
      scopeKey: '/work/cindy',
      filename: 'project_pnpm.md',
      title: 'Uses pnpm',
      body: 'Run pnpm, never npm.',
      expectedUpdatedAt: 'v1',
    });
    expect(dialog()).toBeNull();
  });

  it('asks before it drops an edit', async () => {
    const asked = () => document.querySelector('.nara-confirm-dialog');
    const answerWith = (label: string) =>
      click([...asked()!.querySelectorAll('button')].find((item) => item.textContent === label));
    const escape = () =>
      act(async () =>
        void document.activeElement!.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        ),
      );
    await open();
    await escape();
    expect(dialog()).toBeNull();

    await click(rows()[0]);
    await type('Half an edit');
    await click(button('Close'));
    expect(asked()?.textContent).toContain('Discard unsaved changes?');
    await answerWith('Cancel');
    expect(asked()).toBeNull();
    expect(body()!.value).toBe('Half an edit');

    await escape();
    await escape();
    expect(asked()).toBeNull();
    expect(body()!.value).toBe('Half an edit');
    await escape();
    await answerWith('Discard');
    expect(dialog()).toBeNull();
    expect(requests('update')).toHaveLength(0);
  });

  it('shows a newer version and replaces it only when told to', async () => {
    await open();
    stored = { title: 'Uses pnpm 11', body: 'Run pnpm 11.', updatedAt: 'v2' };
    await type('Mine.');
    await click(button('Save'));
    expect(stored.body).toBe('Run pnpm 11.');
    expect(problem()).toBe('This memory was changed in the meantime.');
    expect(dialog()!.textContent).toContain('Run pnpm 11.');
    expect(body()!.value).toBe('Mine.');
    expect(button('Save')).toBeUndefined();
    await click(button('Keep my changes'));
    expect(requests('update').map((item) => (item.input as { expectedUpdatedAt: string }).expectedUpdatedAt)).toEqual(['v1', 'v2']);
    expect(stored.body).toBe('Mine.');
    expect(dialog()).toBeNull();
  });

  it('keeps the text through a second conflict, even when it is the original one again', async () => {
    await open();
    stored = { title: 'Uses pnpm 11', body: 'Run pnpm 11.', updatedAt: 'v2' };
    await type('Mine.');
    await click(button('Save'));
    await type('Run pnpm.');
    stored = { title: 'Uses pnpm 12', body: 'Run pnpm 12.', updatedAt: 'v3' };
    await click(button('Keep my changes'));
    expect(body()!.value).toBe('Run pnpm.');
    expect(dialog()!.textContent).toContain('Run pnpm 12.');
    host.mockResolvedValueOnce(refusal('PRECONDITION_FAILED', 'bot-memory-changed')).mockRejectedValueOnce(lost());
    await click(button('Keep my changes'));
    await click(button('Save'));
    expect(dialog()!.textContent).toContain('Run pnpm 12.');
    await click(button('Keep my changes'));
    expect(stored.body).toBe('Run pnpm.');
  });

  it('does not offer an outdated newer version when the current one cannot be read', async () => {
    await open();
    stored = { title: 'Uses pnpm 11', body: 'Run pnpm 11.', updatedAt: 'v2' };
    await type('Mine.');
    await click(button('Save'));
    stored = { title: 'Uses pnpm 12', body: 'Run pnpm 12.', updatedAt: 'v3' };
    host.mockResolvedValueOnce(refusal('PRECONDITION_FAILED', 'bot-memory-changed')).mockRejectedValueOnce(lost());
    await click(button('Keep my changes'));
    expect(button('Use latest')).toBeUndefined();
    expect(body()!.value).toBe('Mine.');
    await click(button('Save'));
    expect(dialog()!.textContent).toContain('Run pnpm 12.');
    expect(stored.body).toBe('Run pnpm 12.');
  });

  it('can take the newer version instead', async () => {
    await open();
    stored = { title: 'Uses pnpm 11', body: 'Run pnpm 11.', updatedAt: 'v2' };
    await type('Mine.');
    await click(button('Save'));
    await click(button('Use latest'));
    expect(body()!.value).toBe('Run pnpm 11.');
    expect(problem()).toBeNull();
    expect(requests('update')).toHaveLength(1);
  });

  it('deletes only after a confirmation, and not a version it did not show', async () => {
    await open();
    await click(button('Delete memory'));
    expect(requests('delete')).toHaveLength(0);
    stored = { title: 'Uses pnpm', body: 'Run pnpm 11.', updatedAt: 'v2' };
    await click(button('Delete'));
    expect(stored).not.toBeNull();
    expect(body()!.value).toBe('Run pnpm 11.');
    expect(problem()).toBe('This memory was changed in the meantime.');
    expect(button('Save')!.disabled).toBe(true);
    await click(button('Delete memory'));
    await click(button('Delete'));
    expect(stored).toBeNull();
    expect(dialog()).toBeNull();
  });

  it('looks what happened when an answer is lost, and never writes twice by itself', async () => {
    await open();
    await type('Mine.');
    loseNextWrite(false);
    await click(button('Save'));
    expect(problem()).toBe('No answer from the computer. The change may still finish there.');
    expect(body()!.value).toBe('Mine.');
    expect(requests('update')).toHaveLength(1);
    loseNextWrite(true);
    await click(button('Save'));
    expect(requests('update')).toHaveLength(2);
    expect(dialog()).toBeNull();

    await click(rows()[0]);
    await click(button('Delete memory'));
    loseNextWrite(true);
    await click(button('Delete'));
    expect(requests('delete')).toHaveLength(1);
    expect(dialog()).toBeNull();
  });

  it('keeps the text when the computer refuses it', async () => {
    await open();
    await type('Mine.');
    host.mockResolvedValueOnce(refusal('PERMISSION_DENIED', 'Not allowed'));
    await click(button('Save'));
    expect(problem()).toBe('Not saved. Your text is still here.');
    expect(body()!.value).toBe('Mine.');
  });

  it('tells a deleted memory from a computer that cannot serve memories', async () => {
    stored = null;
    await open();
    expect(problem()).toBe('This memory no longer exists.');
    expect(body()).toBeNull();
    await click(button('Close'));
    host.mockRejectedValueOnce(refusedOutside('NOT_FOUND'));
    await click(rows()[0]);
    expect(problem()).toBe('Update Cindy on Laptop to open memories here.');
  });

  it('keeps the text while the computer is offline and opens it after a reconnect', async () => {
    await show({ ...THREAD, executorOnline: false });
    await click(rows()[0]);
    expect(problem()).toBe('Laptop is offline');
    expect(host).not.toHaveBeenCalled();
    await show();
    await type('Mine.');
    await show({ ...THREAD, executorOnline: false });
    expect(button('Save')!.disabled).toBe(true);
    expect(body()!.value).toBe('Mine.');
    await show();
    expect(body()!.value).toBe('Mine.');
    expect(requests('read')).toHaveLength(1);
  });

  it('asks nothing more for a write that fails after the account changed', async () => {
    await open();
    await type('Mine.');
    let reject!: (error: unknown) => void;
    host.mockImplementationOnce(() => new Promise((_done, fail) => (reject = fail)));
    await click(button('Save'));
    await show(THREAD, 'somebody-else');
    const before = host.mock.calls.length;
    await act(async () => reject(lost()));
    expect(host.mock.calls).toHaveLength(before);
  });

  it.each([
    ['another task', { ...THREAD, id: 'dev-1::other', sessionId: 'other' }, 'me'],
    ['another account', THREAD, 'somebody-else'],
  ])('closes for %s, also when its answer comes later', async (_name, thread, account) => {
    let resolve!: (value: unknown) => void;
    host.mockImplementationOnce(() => new Promise((done) => (resolve = done)));
    await open();
    expect(dialog()).not.toBeNull();
    await show(thread, account);
    expect(dialog()).toBeNull();
    await act(async () => resolve(ok({ scopeKey: 's', scope: null, detail: { filename: 'project_pnpm.md', type: 'project', ...stored } })));
    expect(dialog()).toBeNull();
    await show();
    expect(dialog()).toBeNull();
  });
});
