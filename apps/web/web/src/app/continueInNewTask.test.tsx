// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { api } from '../api';
import type { NaraSerializedAttachment } from '../attachments';
import { threadDraftSync } from '../draftSync';
import type { ForkThreadResult, RawMessage, ThreadsResponse, UnifiedThread } from '../types';
import { usePendingThreadCreations } from './usePendingThreadCreations';
import { useThreadActions } from './useThreadActions';

const SOURCE = { id: 'dev-1::s1', sessionId: 's1', executorId: 'dev-1' } as UnifiedThread;
const MADE: ForkThreadResult = { threadId: 'dev-1::s2', executorId: 'dev-1', sessionId: 's2' };
const COPY = { ...SOURCE, id: 'dev-1::s2', sessionId: 's2' } as UnifiedThread;

describe('continuing an unreadable task in a new one', () => {
  let root: Root;
  let latest: ReturnType<typeof useThreadActions>;
  let messages: RawMessage[];
  let fork: MockInstance<typeof api.forkReadableHistory>;
  const openThread = vi.fn(async () => undefined);
  const authSessionGenRef = { current: 1 };

  function Harness() {
    const shared = {
      authScopeKeyRef: { current: 'scope-1' },
      authSessionGenRef,
      authRef: { current: { authenticated: true } },
      statusModeRef: { current: 'active' },
      threadsRef: { current: [SOURCE] },
      runnersRef: { current: [] },
      onlineEpochRef: { current: 0 },
      presenceEpochRef: { current: 0 },
      deepLinkThreadRef: { current: null },
      setThreads: vi.fn(),
      setStatusMode: vi.fn(),
      setDeepLinkThread: vi.fn(),
    };
    const base = {
      shared,
      store: { getTargetThreadId: () => SOURCE.id, getSnapshot: () => ({ messages }) },
      session: { openThread, handleLoadOlderMessages: vi.fn() },
      sync: { scheduleThreadsSync: vi.fn(), applyFullRunnerDirectorySnapshot: vi.fn() },
      routing: { navigate: vi.fn(), routeRef: { current: { kind: 'threads' } } },
      routeActions: { leaveActiveThread: vi.fn() },
      t: (key: string) => key,
    };
    const pendingActions = usePendingThreadCreations({
      ...base,
      state: { pendingCreationsRef: { current: {} } },
    } as unknown as Parameters<typeof usePendingThreadCreations>[0]);
    latest = useThreadActions({
      ...base,
      pendingActions,
      prefs: {},
      pendingState: { pendingCreationsRef: { current: {} } },
      orca: { activeLeadWorkerThreads: [], sidebarThreads: [], orcaTeam: { workers: [] } },
      authScopeKey: 'scope-1',
      threadDraftScope: 'draft-1',
      threads: [SOURCE],
      threadById: new Map(),
      runners: [],
      tp: (_count: number, one: string) => one,
    } as unknown as Parameters<typeof useThreadActions>[0]);
    return null;
  }

  const press = (stillWanted: () => boolean) =>
    act(() => latest.handleContinueInNewTask(SOURCE, stillWanted));

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    authSessionGenRef.current = 1;
    messages = [];
    localStorage.clear();
    threadDraftSync.clearScope('draft-1');
    fork = vi.spyOn(api, 'forkReadableHistory').mockResolvedValue(MADE);
    vi.spyOn(api, 'listThreads').mockResolvedValue({ threads: [SOURCE, COPY] } as unknown as ThreadsResponse);
    root = createRoot(document.createElement('div'));
    act(() => root.render(<Harness />));
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.restoreAllMocks();
    openThread.mockClear();
  });

  it('opens the new task', async () => {
    await press(() => true);
    expect(openThread).toHaveBeenCalledWith(COPY, 'threads');
  });

  it('asks the computer once for two presses that overlap', async () => {
    let answer = (_made: ForkThreadResult) => {};
    fork.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await act(async () => {
      const presses = [false, true].map((here) =>
        latest.handleContinueInNewTask(SOURCE, () => here),
      );
      answer(MADE);
      await Promise.all(presses);
    });
    expect(fork).toHaveBeenCalledTimes(1);
    expect(openThread).toHaveBeenCalledTimes(1);

    await press(() => true);
    expect(fork).toHaveBeenCalledTimes(2);
  });

  it('stays where the user went, also when they leave while the list loads', async () => {
    await press(() => false);
    let here = true;
    vi.mocked(api.listThreads).mockImplementationOnce(async () => {
      here = false;
      return { threads: [SOURCE, COPY] } as unknown as ThreadsResponse;
    });
    await press(() => here);
    expect(openThread).not.toHaveBeenCalled();
    expect(latest.toastNotice?.message).toBe('messageActionBar.forkSuccess');
  });

  it('drops the answer after an account change', async () => {
    fork.mockImplementationOnce(async () => {
      authSessionGenRef.current = 2;
      return MADE;
    });
    await press(() => true);
    expect(openThread).not.toHaveBeenCalled();
    expect(latest.toastNotice).toBeNull();
  });

  it('opens a fork from the chat history, but not after its dialog was closed', async () => {
    const forkThread = vi.spyOn(api, 'forkThread').mockResolvedValue({ ...MADE, outcome: 'history-handoff' });
    const run = (stillWanted: () => boolean) =>
      act(() => latest.executeForkThread(SOURCE, { messageClientId: 'm1' }, { checkOnly: true }, stillWanted));
    await run(() => false);
    expect(openThread).not.toHaveBeenCalled();
    await run(() => true);
    expect(openThread).toHaveBeenCalledWith(COPY, 'threads');
    expect(forkThread).toHaveBeenCalledWith(SOURCE.id, { checkOnly: true, messageClientId: 'm1' });
    expect(latest.toastNotice?.message).toBe('messageActionBar.forkRecovery.handoffSuccess');
  });

  describe('forking from a message with attachments', () => {
    const PNG = { url: 'data:image/png;base64,aGk=', originalName: 'shot.png', mimeType: 'image/png' };
    const NOTES = { name: 'notes.txt', path: '/work/notes.txt', size: 2 };
    const forkFrom = async (content: object, draftText: string) => {
      messages = [{ id: 'm1', clientId: 'm1', role: 'user', content: JSON.stringify(content) } as RawMessage];
      vi.spyOn(api, 'forkThread').mockResolvedValue({ ...MADE, outcome: 'native' });
      act(() => latest.handleOpenForkMessageModal(SOURCE, 'm1', draftText));
      const modal = latest.threadModal as Extract<typeof latest.threadModal, { kind: 'fork' }>;
      await act(() => latest.executeForkThread(SOURCE, modal!, {}, () => true));
      const { text, attachments } = threadDraftSync.getDraft('draft-1', MADE.threadId);
      return { text, names: attachments.map(({ name }) => name) };
    };
    const upload = () =>
      vi
        .spyOn(api, 'uploadAttachment')
        .mockImplementation(async (_device, { name }) => ({ id: name, name, path: `up/${name}` }) as NaraSerializedAttachment);

    it('puts the text, files and pictures into the draft of the new task', async () => {
      const uploads = upload();
      expect(await forkFrom({ text: 'look', images: [PNG], files: [NOTES] }, 'look')).toEqual({
        text: 'look',
        names: ['notes.txt', 'shot.png'],
      });
      expect(uploads.mock.calls[0]![0]).toBe('dev-1');
      expect(latest.toastNotice?.message).toBe('messageActionBar.forkSuccess');
    });

    it('writes the draft of a message that has no text', async () => {
      expect(await forkFrom({ text: '', images: [], files: [NOTES] }, '')).toEqual({ text: '', names: ['notes.txt'] });
    });

    it('keeps the rest and says so when an attachment cannot come along', async () => {
      upload().mockRejectedValue(new Error('no'));
      expect(await forkFrom({ text: 'look', images: [PNG], files: [NOTES] }, 'look')).toEqual({
        text: 'look',
        names: ['notes.txt'],
      });
      expect(latest.toastNotice?.message).toBe('rewind.attachmentsDropped');
    });

    it('uploads no more pictures than the draft can hold', async () => {
      const uploads = upload();
      const files = Array.from({ length: 19 }, (_, i) => ({ ...NOTES, name: `${i}.txt`, path: `/work/${i}.txt` }));
      const { names } = await forkFrom({ text: 'look', images: [PNG, { ...PNG, originalName: 'b.png' }], files }, 'look');
      expect(names).toHaveLength(20);
      expect(uploads).toHaveBeenCalledTimes(1);
      expect(latest.toastNotice?.message).toBe('rewind.attachmentsDropped');
    });

    it('writes nothing and removes the upload after an account change during it', async () => {
      const discard = vi.spyOn(api, 'discardUploadedAttachment').mockResolvedValue(undefined);
      upload().mockImplementation(async () => {
        authSessionGenRef.current = 2;
        return { id: 'x', name: 'shot.png', path: 'up/x' } as NaraSerializedAttachment;
      });
      expect(await forkFrom({ text: 'look', images: [PNG] }, 'look')).toEqual({ text: '', names: [] });
      expect(openThread).not.toHaveBeenCalled();
      expect(discard).toHaveBeenCalledWith(expect.objectContaining({ path: 'up/x' }));
    });
  });
});
