// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../api';
import { I18nProvider } from '../i18n';
import type { RunnerDevice } from '../types';
import { SessionImportDialog } from './SessionImportDialog';

const clock = vi.hoisted(() => ({ now: 1 }));
vi.mock('../useMinuteClock', () => ({ useMinuteClock: () => clock.now }));

type Rec = Record<string, unknown>;

const lost = () => Object.assign(new Error('timed out'), { code: 'INVOKE_TIMEOUT', inFlight: true });
const refusal = (code: string) =>
  Object.assign(new Error(`[IPC_ERROR] [${code}] no`), { code: 'IPC_ERROR', deviceAnswered: true });
const candidate = (id: number, patch: Rec = {}) => ({
  key: `claude:${id}`,
  source: 'claude',
  title: `Session ${id}`,
  group: 'g1',
  groupName: 'atlas',
  dialogue: false,
  updatedAt: 1,
  archived: false,
  sizeBytes: 1024 ** 2,
  missingDir: false,
  unsupported: false,
  ...patch,
});
const jobOf = (requestId: string, status: string, items: Rec[]) => ({
  kind: 'job',
  requestId,
  status,
  items: items.map((item) => ({ source: 'claude', title: `Import ${item.key}`, status: 'queued', ...item })),
});

describe('SessionImportDialog', () => {
  let root: Root;
  let deviceId: string;
  let count = 0;
  /** What the computer says about `scan`, `scan:force`, `job:latest` and `job:<id>`. */
  let answers: Record<string, unknown>;
  let asked: string[];
  let send: ReturnType<typeof vi.fn<(actionId: string, input: Rec) => unknown>>;
  const onOpenSession = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as Rec).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    // The dialog remembers the import it follows on each device.
    deviceId = `mac-${(count += 1)}`;
    asked = [];
    answers = {
      'job:latest': { kind: 'job', requestId: 'latest', status: 'missing', items: [] },
      scan: { kind: 'scan', total: 2, candidates: [candidate(1), candidate(2)] },
    };
    vi.spyOn(api, 'remoteResourceGet').mockImplementation(async (_deviceId, request) => {
      const { id } = request.ref;
      asked.push(id);
      const data = answers[id] ?? (id === 'scan:force' ? answers.scan : undefined);
      if (data instanceof Error) throw data;
      return { blocks: [{ id: 'import', primitive: 'session-import', data }] } as never;
    });
    send = vi.fn();
    vi.spyOn(api, 'remoteResourceInvoke').mockImplementation(async (_deviceId, request) => {
      const result = send(request.actionId, request.input ?? {});
      if (result instanceof Error) throw result;
      return { result, effects: [] } as never;
    });
    onOpenSession.mockClear();
    root = createRoot(document.createElement('div'));
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const render = (online = true, account = 'cn:me') =>
    act(async () =>
      root.render(
        <I18nProvider>
          <SessionImportDialog
            account={account}
            device={{ deviceId, name: 'Mac', platform: 'darwin', online, remoteControlEnabled: true } as RunnerDevice}
            onOpenSession={onOpenSession}
            onClose={() => undefined}
          />
        </I18nProvider>,
      ),
    );
  const leave = () => {
    act(() => root.unmount());
    root = createRoot(document.createElement('div'));
  };
  const tick = () => act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
  const shown = () => document.body.textContent ?? '';
  const alert = () => document.querySelector('[role="alert"]')?.textContent;
  const button = (label: string) =>
    [...document.querySelectorAll('button')].find((el) => el.textContent!.startsWith(label)) as HTMLButtonElement;
  const press = (label: string) => act(async () => button(label).click());
  const box = (label: string) =>
    [...document.querySelectorAll('label')].find((el) => el.textContent!.startsWith(label))!.querySelector('input')!;
  const pick = (label: string) => act(async () => box(label).click());

  it('finds sessions, imports the chosen ones and shows how each went', async () => {
    await render();
    expect(shown()).toContain('Found 2 sessions on Mac');
    const [, request] = vi.mocked(api.remoteResourceGet).mock.calls[0]!;
    expect(request.client.primitives).toEqual(['session-import', 'session-import-sources-v2']);

    await pick('Session 1');
    send.mockReturnValue(jobOf('job-1', 'running', [{ key: 'claude:1', status: 'running', step: 'copy' }]));
    await press('Import 1 Session');
    expect(send).toHaveBeenCalledWith('import', { keys: ['claude:1'] });
    expect(shown()).toContain('0 / 1');

    answers['job:job-1'] = jobOf('job-1', 'done', [
      { key: 'claude:1', status: 'ready', mode: 'native', harness: 'cc', sessionId: 'imp-1' },
    ]);
    await tick();
    expect(shown()).toContain('Ready to continue in Claude Code');
    await press('Import claude:1');
    expect(onOpenSession).toHaveBeenCalledWith('imp-1');

    // Not `scan`, which would still list what was just imported.
    await press('Done');
    expect(asked.at(-1)).toBe('scan:force');
  });

  it('says what went wrong first', async () => {
    answers['job:latest'] = jobOf('job-1', 'running', [{ key: 'a' }, { key: 'b' }, { key: 'c' }]);
    answers['job:job-1'] = jobOf('job-1', 'done', [
      { key: 'a', status: 'ready', harness: 'codex', sessionId: 's' },
      { key: 'b', status: 'failed', issue: 'something new' },
      { key: 'c', status: 'action', issue: 'missing-dir', sessionId: 'imp-c' },
    ]);
    await render();
    await tick();
    const rows = [...document.querySelectorAll('.nara-session-import-list li')].map((el) => el.textContent);
    expect(rows).toEqual([
      expect.stringContaining('original folder no longer exists'),
      expect.stringContaining('history can’t be read'),
      expect.stringContaining('Codex picks it up'),
    ]);
    // It is imported and only needs a folder, so it opens like the others.
    await press('Import c');
    expect(onOpenSession).toHaveBeenCalledWith('imp-c');
  });

  it('shows an import that another device started, and stops it', async () => {
    answers['job:latest'] = answers['job:job-9'] = jobOf('job-9', 'running', [{ key: 'claude:1' }]);
    await render();
    expect(shown()).toContain('Importing 1 session');
    expect(asked).not.toContain('scan');
    send.mockReturnValueOnce({ cancelled: false });
    await press('Stop');
    expect(alert()).toBe('That didn’t work. Try again.');
    send.mockReturnValueOnce({ cancelled: true });
    await press('Stop');
    expect(send).toHaveBeenCalledWith('cancel', { requestId: 'job-9' });
    // The computer first finishes what it is at.
    await tick();
    expect(button('Stop').disabled).toBe(true);
    answers['job:job-9'] = jobOf('job-9', 'cancelled', [{ key: 'claude:1', status: 'cancelled' }]);
    await tick();
    expect(shown()).toContain('Stopped before importing');
    expect(button('Done')).toBeDefined();
  });

  it('comes back with the result of an import that ended meanwhile, once', async () => {
    await render();
    await pick('Session 1');
    send.mockReturnValue(jobOf('job-1', 'running', [{ key: 'claude:1' }]));
    await press('Import 1 Session');
    leave();
    answers['job:latest'] = jobOf('job-other', 'done', []);
    answers['job:job-1'] = jobOf('job-1', 'done', [{ key: 'claude:1', status: 'ready', sessionId: 's' }]);
    await render();
    expect(shown()).toContain('Imported 1 session');
    await press('Done');
    leave();
    await render();
    expect(shown()).not.toContain('Imported 1 session');
    expect(shown()).toContain('Found 2 sessions');
  });

  it('sends no more than a computer takes at once, and keeps the rest chosen', async () => {
    answers.scan = { kind: 'scan', total: 450, candidates: Array.from({ length: 450 }, (_, id) => candidate(id)) };
    await render();
    await pick('atlas');
    expect(shown()).toContain('450 selected. 400 are imported at once');
    // So many are only sent after a second press.
    await press('Import 400 Sessions');
    expect(send).not.toHaveBeenCalled();
    // It may be another 400 when the computer was away in between.
    await render(false);
    await render();
    await press('Import 400 Sessions');
    expect(send).not.toHaveBeenCalled();
    send.mockImplementation((_action, { keys }) =>
      jobOf('job-1', 'running', (keys as string[]).map((key) => ({ key }))),
    );
    await press('Import 400 Sessions');
    expect(send.mock.calls[0]![1].keys).toHaveLength(400);

    answers['job:job-1'] = jobOf('job-1', 'done', []);
    answers.scan = { kind: 'scan', total: 50, candidates: Array.from({ length: 50 }, (_, at) => candidate(400 + at)) };
    await tick();
    // The dialog invites to close it while the computer works.
    leave();
    await render();
    await press('Done');
    expect(button('Import 50 Sessions')).toBeDefined();
  });

  it('says that it lists only the latest of very many sessions', async () => {
    await render();
    expect(shown()).not.toContain('are listed');
    leave();
    answers.scan = { kind: 'scan', total: 1200, candidates: [candidate(1), candidate(2)] };
    await render();
    expect(shown()).toContain('Found 1200 sessions on Mac · The latest 2 are listed');
  });

  it('leaves a new import alone when stopping the last one fails late', async () => {
    answers['job:latest'] = jobOf('job-1', 'running', [{ key: 'x' }]);
    await render();
    let fail: (error: unknown) => void = () => undefined;
    vi.mocked(api.remoteResourceInvoke).mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    await press('Stop');
    answers['job:latest'] = answers['job:job-1'] = jobOf('job-1', 'done', [{ key: 'x', status: 'ready' }]);
    await tick();
    await press('Done');
    await pick('Session 1');
    send.mockReturnValue(jobOf('job-2', 'running', [{ key: 'claude:1' }]));
    await press('Import 1 Session');
    await act(async () => fail(lost()));
    expect(alert()).toBeUndefined();
  });

  it('chooses a folder without what cannot be imported', async () => {
    answers.scan = { kind: 'scan', total: 2, candidates: [candidate(1), candidate(2, { unsupported: true })] };
    await render();
    await pick('atlas');
    expect(box('Session 2').checked).toBe(false);
    expect(box('Session 2').disabled).toBe(true);
    expect(button('Import 1 Session')).toBeDefined();
  });

  it('finds an import whose answer was lost instead of starting another', async () => {
    // Imported before, with a failure; it is not what the lost request started.
    answers['job:latest'] = jobOf('job-old', 'done', [{ key: 'claude:1', status: 'failed' }]);
    await render();
    await pick('Session 1');
    send.mockReturnValueOnce(lost());
    await press('Import 1 Session');
    expect(alert()).toContain('No answer from the device');

    answers['job:latest'] = jobOf('job-new', 'running', [{ key: 'claude:1' }]);
    await press('Import 1 Session');
    expect(send).toHaveBeenCalledTimes(1);
    expect(shown()).toContain('Importing 1 session');
  });

  it('does not take a lost import of other sessions for the one asked for now', async () => {
    await render();
    await pick('Session 1');
    send.mockReturnValueOnce(lost());
    await press('Import 1 Session');
    await pick('Session 1');
    await pick('Session 2');
    // Whatever became of the first one has no say in this.
    answers['job:latest'] = refusal('INTERNAL');
    send.mockReturnValueOnce(jobOf('job-2', 'running', [{ key: 'claude:2' }]));
    await press('Import 1 Session');
    expect(send).toHaveBeenLastCalledWith('import', { keys: ['claude:2'] });
    expect(shown()).toContain('Import claude:2');
  });

  it('shows a lost import first and keeps what was chosen since then', async () => {
    await render();
    await pick('Session 1');
    send.mockReturnValueOnce(lost());
    await press('Import 1 Session');
    await pick('Session 2');
    answers['job:latest'] = jobOf('job-lost', 'running', [{ key: 'claude:1' }]);
    await press('Import 2 Sessions');
    expect(send).toHaveBeenCalledTimes(1);
    answers['job:latest'] = answers['job:job-lost'] = jobOf('job-lost', 'done', [{ key: 'claude:1', status: 'failed', issue: 'empty' }]);
    await tick();
    expect(shown()).toContain('has no messages');
    await press('Done');
    expect(button('Import 1 Session').disabled).toBe(false);
  });

  it('does not send again what came back with the computer during the retry', async () => {
    await render();
    await pick('Session 1');
    send.mockReturnValueOnce(lost());
    await press('Import 1 Session');
    let answer: (resource: unknown) => void = () => undefined;
    vi.mocked(api.remoteResourceGet).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve as typeof answer)),
    );
    await press('Import 1 Session');
    await render(false);
    const found = (answers['job:latest'] = jobOf('job-lost', 'running', [{ key: 'claude:1' }]));
    await render();
    expect(shown()).toContain('Importing 1 session');
    await act(async () => answer({ blocks: [{ id: 'import', primitive: 'session-import', data: found }] }));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('drops a retry that the computer went away from, once something else is chosen', async () => {
    await render();
    await pick('Session 1');
    send.mockReturnValueOnce(lost());
    await press('Import 1 Session');
    let answer: (resource: unknown) => void = () => undefined;
    vi.mocked(api.remoteResourceGet).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve as typeof answer)),
    );
    await press('Import 1 Session');
    await render(false);
    await render();
    await pick('Session 1');
    const none = answers['job:latest'];
    await act(async () => answer({ blocks: [{ id: 'import', primitive: 'session-import', data: none }] }));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('asks less often and says so when the progress cannot be read, until it can', async () => {
    answers['job:latest'] = jobOf('job-1', 'running', [{ key: 'claude:1' }]);
    answers['job:job-1'] = refusal('INTERNAL');
    await render();
    await tick();
    expect(alert()).toBeUndefined();
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    expect(alert()).toContain('Cannot read the progress');
    expect(asked.length).toBeLessThan(10);
    answers['job:job-1'] = jobOf('job-1', 'running', [{ key: 'claude:1', status: 'running', step: 'verify' }]);
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
    expect(alert()).toBeUndefined();
    expect(shown()).toContain('Checking it can continue');
  });

  it('says when a request was refused, and keeps the choice', async () => {
    await render();
    await pick('Session 1');
    send.mockReturnValue(refusal('INTERNAL'));
    await press('Import 1 Session');
    expect(alert()).toBe('That didn’t work. Try again.');
    expect(box('Session 1').checked).toBe(true);
  });

  it('explains an empty scan, and finds later sessions by itself', async () => {
    answers.scan = { kind: 'scan', total: 0, candidates: [] };
    await render();
    expect(shown()).toContain('No sessions to import');
    expect(shown()).toContain('Claude Code, Codex, Pi');
    // One missed look is no reason for an alarm.
    answers.scan = refusal('INTERNAL');
    clock.now += 1;
    await render();
    expect(alert()).toBeUndefined();
    answers.scan = { kind: 'scan', total: 1, candidates: [candidate(1)] };
    clock.now += 1;
    await render();
    expect(shown()).toContain('Found 1 session');
    // A list one is choosing from stays as it is.
    await pick('Session 1');
    const before = asked.length;
    clock.now += 1;
    await render();
    expect(asked).toHaveLength(before);
  });

  it('tells an outdated computer from a failed scan', async () => {
    answers['job:latest'] = refusal('NOT_FOUND');
    await render();
    expect(alert()).toContain('Update Cindy on that device');
    expect(button('Retry')).toBeUndefined();
    leave();
    answers['job:latest'] = refusal('INTERNAL');
    await render();
    expect(alert()).toContain('Couldn’t read sessions');
    // Trying again also finds an import that goes on there.
    answers['job:latest'] = jobOf('job-1', 'running', [{ key: 'claude:1' }]);
    await press('Retry');
    expect(alert()).toBeUndefined();
    expect(shown()).toContain('Importing 1 session');
  });

  it('keeps an import that was still being asked for when it closed', async () => {
    await render();
    await pick('Session 1');
    let accept: (response: unknown) => void = () => undefined;
    vi.mocked(api.remoteResourceInvoke).mockImplementationOnce(
      () => new Promise((resolve) => (accept = resolve as typeof accept)),
    );
    await press('Import 1 Session');
    leave();
    await render();
    expect(shown()).toContain('Looking for sessions');
    answers['job:job-1'] = jobOf('job-1', 'done', [{ key: 'claude:1', status: 'failed', issue: 'empty' }]);
    await act(async () => accept({ result: jobOf('job-1', 'running', [{ key: 'claude:1' }]), effects: [] }));
    expect(shown()).toContain('has no messages');
  });

  it('finds the result of a request whose answer was lost after it closed', async () => {
    await render();
    await pick('Session 1');
    let fail: (error: unknown) => void = () => undefined;
    vi.mocked(api.remoteResourceInvoke).mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    await press('Import 1 Session');
    leave();
    await act(async () => fail(lost()));
    answers['job:latest'] = jobOf('job-1', 'done', [{ key: 'claude:1', status: 'ready', sessionId: 's' }]);
    await render();
    expect(shown()).toContain('Imported 1 session');
  });

  it('keeps the choice for the same account only', async () => {
    await render();
    await pick('Session 1');
    leave();
    await render(true, 'cn:someone-else');
    expect(button('Import').disabled).toBe(true);
    leave();
    await render();
    expect(button('Import 1 Session').disabled).toBe(false);
  });

  it('starts the progress at the top of a list that was scrolled', async () => {
    await render();
    const body = document.querySelector<HTMLElement>('.nara-action-modal-body')!;
    const scrollTo = vi.fn();
    body.scrollTo = scrollTo as typeof body.scrollTo;
    await pick('Session 1');
    expect(scrollTo).not.toHaveBeenCalled();
    send.mockReturnValueOnce(jobOf('job-1', 'running', [{ key: 'claude:1' }]));
    await press('Import 1 Session');
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 });
  });

  it('looks afresh after an import, also when it was closed before the list came', async () => {
    answers['job:latest'] = jobOf('job-1', 'running', [{ key: 'claude:1' }]);
    await render();
    answers['job:latest'] = answers['job:job-1'] = jobOf('job-1', 'done', [{ key: 'claude:1', status: 'ready' }]);
    await tick();
    vi.mocked(api.remoteResourceGet).mockImplementationOnce(() => new Promise(() => undefined));
    await press('Done');
    leave();
    asked.length = 0;
    await render();
    expect(asked).toContain('scan:force');
  });

  it('looks afresh after an import that another device did', async () => {
    await render();
    expect(asked).toContain('scan');
    leave();
    answers['job:latest'] = jobOf('job-other', 'done', [{ key: 'claude:1', status: 'ready' }]);
    await render();
    expect(asked.at(-1)).toBe('scan:force');
    leave();
    await render();
    expect(asked.at(-1)).toBe('scan');
  });

  it('recovers from a failed look by itself', async () => {
    answers['job:latest'] = refusal('INTERNAL');
    await render();
    expect(alert()).toContain('Couldn’t read sessions');
    answers['job:latest'] = jobOf('latest', 'missing', []);
    clock.now += 1;
    await render();
    expect(alert()).toBeUndefined();
    expect(shown()).toContain('Found 2 sessions');
  });

  it('drops a quiet look at the computer when the user starts choosing', async () => {
    await render();
    let answer: (resource: unknown) => void = () => undefined;
    vi.mocked(api.remoteResourceGet).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve as typeof answer)),
    );
    clock.now += 1;
    await render();
    await pick('Session 1');
    const other = jobOf('job-other', 'running', [{ key: 'claude:1' }]);
    await act(async () => answer({ blocks: [{ id: 'import', primitive: 'session-import', data: other }] }));
    expect(button('Import 1 Session').disabled).toBe(false);
  });

  it('keeps the choice while the computer is away, without sessions that are gone', async () => {
    await render();
    await pick('Session 1');
    await pick('Session 2');
    await render(false);
    answers.scan = { kind: 'scan', total: 1, candidates: [candidate(2)] };
    await render();
    expect(shown()).toContain('Found 1 session');
    expect(button('Import 1 Session').disabled).toBe(false);
  });

  it('looks again when the computer is back', async () => {
    await render();
    await render(false);
    answers['job:latest'] = jobOf('job-1', 'running', [{ key: 'claude:1' }]);
    await render();
    expect(shown()).toContain('Importing 1 session');
  });

  it('forgets what it asked for before the computer went away', async () => {
    let answer: (resource: unknown) => void = () => undefined;
    vi.mocked(api.remoteResourceGet).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve as typeof answer)),
    );
    await render();
    await render(false);
    expect(document.querySelector('[role="status"]')).toBeNull();
    await render();
    expect(shown()).toContain('Found 2 sessions');
    const old = jobOf('job-old', 'running', [{ key: 'a' }]);
    await act(async () => answer({ blocks: [{ id: 'import', primitive: 'session-import', data: old }] }));
    expect(shown()).toContain('Found 2 sessions');
  });

  it('waits for a computer that went away and goes on when it is back', async () => {
    answers['job:latest'] = answers['job:job-1'] = jobOf('job-1', 'running', [{ key: 'claude:1' }]);
    await render();
    await render(false);
    expect(alert()).toContain('Mac is offline');
    expect(button('Stop').disabled).toBe(true);
    const before = asked.length;
    await tick();
    expect(asked).toHaveLength(before);
    answers['job:job-1'] = jobOf('job-1', 'done', [{ key: 'claude:1', status: 'ready', sessionId: 's' }]);
    await render();
    await tick();
    expect(shown()).toContain('Imported 1 session');
  });
});
