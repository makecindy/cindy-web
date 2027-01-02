// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from './api';
import type { NaraSerializedAttachment } from './attachments';
import {
  ATTACHMENT_LOST,
  dropLocalAttachment,
  listOutbox,
  moveOutbox,
  putOutboxEntry,
  removeOutboxEntries,
  requeueOutboxEntry,
  stageLocalAttachment,
  type OutboxEntry,
} from './outbox';
import {
  kickOutbox,
  onTooLateWithdrawal,
  outboxNotReady,
  pauseOutbox,
  readFilesToRestore,
  registerOutboxRoute,
  resumeOutbox,
  setFallbackOutboxRoute,
  stopOutboxSend,
  withdrawOutboxEntry,
  type OutboxRoute,
} from './outboxRunner';
import {
  GLOBAL_INVALIDATION_KEY,
  beginAccountStoreSignOut,
  bumpInvalidationGeneration,
  endAccountStoreSignOut,
  invalidateAccountStores,
  invalidateAllAccountStores,
} from './scopedStorage';

let seq = 0;
let SCOPE = '';
const THREAD = 'dev-1::s-1';
const cleanups: (() => void)[] = [];

const waiting = (clientId: string, overrides: Partial<OutboxEntry> = {}): OutboxEntry => ({
  clientId,
  state: 'waiting',
  createdAt: 1_000,
  text: `text ${clientId}`,
  attachments: [],
  deviceId: 'dev-1',
  reason: '',
  ...overrides,
});

const put = (...entries: OutboxEntry[]) => {
  for (const entry of entries) putOutboxEntry(SCOPE, THREAD, entry);
};
const states = () => listOutbox(SCOPE, THREAD).map((entry) => `${entry.clientId}:${entry.state}`);
const flush = () => vi.advanceTimersByTimeAsync(0);
const linkDown = () =>
  Object.assign(new Error('Device is offline'), { code: 'DEVICE_OFFLINE', uncertainDelivery: false });
const appClosed = () =>
  Object.assign(new Error('CINDY_UPSTREAM_DISCONNECTED'), { code: 'IPC_ERROR', deviceAnswered: true });
const noAnswer = () =>
  Object.assign(new Error('RPC timed out'), { code: 'RPC_TIMEOUT', uncertainDelivery: true });

function connect(route: Partial<OutboxRoute> = {}) {
  const sent: string[] = [];
  const send = vi.fn(async (entry: OutboxEntry) => void sent.push(entry.clientId));
  const full: OutboxRoute = { ready: () => true, send, ...route };
  const disconnect = registerOutboxRoute(SCOPE, THREAD, full);
  cleanups.push(disconnect);
  return { sent, send, disconnect };
}

describe('outbox runner', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    SCOPE = `host:runner-${(seq += 1)}`;
  });

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('sends one message at a time in the order they were written', async () => {
    const releases: (() => void)[] = [];
    const order: string[] = [];
    put(waiting('a'), waiting('b'), waiting('c'));
    connect({
      send: (entry) => {
        order.push(entry.clientId);
        return new Promise((resolve) => releases.push(resolve));
      },
    });
    await flush();
    expect(order).toEqual(['a']);
    kickOutbox(SCOPE, THREAD);
    await flush();
    expect(order).toEqual(['a']);
    releases[0]!();
    await flush();
    releases[1]!();
    await flush();
    expect(order).toEqual(['a', 'b', 'c']);
    releases[2]!();
    await flush();
    expect(states()).toEqual([]);
  });

  it('cancels a send stopped before it left, whichever route started it, but never a goal', async () => {
    let proceed!: () => void;
    const left: string[] = [];
    const send = async (entry: OutboxEntry, stillWanted: () => boolean) => {
      await new Promise<void>((resolve) => (proceed = resolve));
      if (!stillWanted()) throw outboxNotReady();
      left.push(entry.clientId);
    };
    cleanups.push(
      setFallbackOutboxRoute((_scope, id) => (id === THREAD ? { ready: () => true, send } : null)),
    );
    put(waiting('a'));
    kickOutbox(SCOPE, THREAD);
    await flush();
    const onStopped = vi.fn();
    connect({ send, onStopped });
    stopOutboxSend(SCOPE, 'dev-1::s-other');
    stopOutboxSend(SCOPE, THREAD);
    proceed();
    await flush();
    expect(states()).toEqual(['a:failed']);
    expect(onStopped).toHaveBeenCalledOnce();

    put(waiting('g', { goal: { maxTurns: 3 } }));
    kickOutbox(SCOPE, THREAD);
    await flush();
    stopOutboxSend(SCOPE, THREAD);
    proceed();
    await flush();
    expect(left).toEqual(['g']);
  });

  it('records that an attempt may have arrived before anything goes on the wire', async () => {
    let seen: boolean | undefined;
    put(waiting('a'));
    connect({ send: async () => void (seen = listOutbox(SCOPE, THREAD)[0]!.uncertain) });
    await flush();
    expect(seen).toBe(true);
  });

  it('keeps a message while the app on the computer is closed and sends it once it opens', async () => {
    let closed = true;
    const sent: string[] = [];
    const send = vi.fn(async (entry: OutboxEntry) => {
      if (closed) throw appClosed();
      sent.push(entry.clientId);
    });
    put(waiting('a'), waiting('b'));
    connect({ send });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(states()).toEqual(['a:waiting', 'b:waiting']);
    expect(listOutbox(SCOPE, THREAD)[0]).toMatchObject({ uncertain: true });
    closed = false;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sent).toEqual(['a', 'b']);
  });

  it('keeps retrying when the closed app was found out before anything was sent', async () => {
    const send = vi.fn(async () => {
      throw Object.assign(appClosed(), { uncertainDelivery: false });
    });
    put(waiting('a'));
    connect({ send, asksBeforeRetry: () => true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send.mock.calls.length).toBeGreaterThan(1);
    expect(states()).toEqual(['a:waiting']);
    expect(listOutbox(SCOPE, THREAD)[0]?.uncertain).not.toBe(true);
  });

  it('stops with the reason when repeating the request could do its work twice', async () => {
    const send = vi.fn(async () => {
      throw appClosed();
    });
    put(waiting('a'));
    connect({ send, asksBeforeRetry: () => true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(listOutbox(SCOPE, THREAD)[0]).toMatchObject({
      state: 'failed',
      uncertain: true,
      reason: 'CINDY_UPSTREAM_DISCONNECTED',
    });
  });

  it('keeps everything waiting while the link is down and never gives up on it', async () => {
    const send = vi.fn(async (_entry: OutboxEntry): Promise<void> => {
      throw linkDown();
    });
    put(waiting('a'), waiting('b'));
    connect({ send });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(states()).toEqual(['a:waiting', 'b:waiting']);
    expect(new Set(send.mock.calls.map(([entry]) => entry.clientId))).toEqual(new Set(['a']));
    expect(listOutbox(SCOPE, THREAD)[0]!.uncertain).toBe(false);
    const before = send.mock.calls.length;
    send.mockImplementation(async () => undefined);
    resumeOutbox(SCOPE);
    await flush();
    expect(send.mock.calls.slice(before).map(([entry]) => entry.clientId)).toEqual(['a', 'b']);
    expect(states()).toEqual([]);
  });

  it('retries an unanswered send under the same id and then asks the person', async () => {
    const send = vi.fn(async (_entry: OutboxEntry): Promise<void> => {
      throw noAnswer();
    });
    put(waiting('a'), waiting('b'));
    connect({ send });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(send).toHaveBeenCalledTimes(5);
    expect(new Set(send.mock.calls.map(([entry]) => entry.clientId))).toEqual(new Set(['a']));
    expect(listOutbox(SCOPE, THREAD)).toMatchObject([
      { clientId: 'a', state: 'failed', uncertain: true },
      { clientId: 'b', state: 'failed', held: true },
    ]);
  });

  it('holds later messages behind a rejected one and resends them together in order', async () => {
    const order: string[] = [];
    let reject = true;
    put(waiting('a'), waiting('b'), waiting('c'));
    connect({
      send: async (entry) => {
        if (reject) throw new Error('Device busy');
        order.push(entry.clientId);
      },
    });
    await flush();
    expect(listOutbox(SCOPE, THREAD)).toMatchObject([
      { clientId: 'a', state: 'failed', reason: 'Device busy' },
      { clientId: 'b', state: 'failed', held: true, reason: '' },
      { clientId: 'c', state: 'failed', held: true, reason: '' },
    ]);
    reject = false;
    requeueOutboxEntry(SCOPE, THREAD, 'a');
    kickOutbox(SCOPE, THREAD);
    await flush();
    expect(order).toEqual(['a', 'b', 'c']);
  });

  it('withdraws a message that never left without asking the computer', async () => {
    const withdraw = vi.fn(async () => true);
    put(waiting('a'), waiting('b'));
    expect(withdrawOutboxEntry(SCOPE, THREAD, 'a')).toMatchObject({ text: 'text a' });
    const { sent } = connect({ withdraw });
    await flush();
    expect(sent).toEqual(['b']);
    expect(withdraw).not.toHaveBeenCalled();
  });

  it('asks the computer to drop a withdrawn message that may have arrived, before anything newer', async () => {
    const log: string[] = [];
    put(waiting('a', { uncertain: true }), waiting('b'));
    withdrawOutboxEntry(SCOPE, THREAD, 'a');
    expect(states()).toEqual(['a:withdrawn', 'b:waiting']);
    connect({
      withdraw: async (entry) => {
        log.push(`withdraw ${entry.clientId}`);
        return true;
      },
      send: async (entry) => void log.push(`send ${entry.clientId}`),
    });
    await flush();
    expect(log).toEqual(['withdraw a', 'send b']);
    expect(states()).toEqual([]);
  });

  it('says so and holds newer messages when a withdrawal came too late', async () => {
    const late = vi.fn();
    cleanups.push(onTooLateWithdrawal(late));
    put(waiting('a', { uncertain: true }), waiting('b'));
    withdrawOutboxEntry(SCOPE, THREAD, 'a');
    const { sent } = connect({ withdraw: async () => false });
    await flush();
    expect(late).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: THREAD, entry: expect.objectContaining({ clientId: 'a' }) }),
    );
    expect(sent).toEqual([]);
    expect(listOutbox(SCOPE, THREAD)).toMatchObject([{ clientId: 'b', state: 'failed', held: true }]);
  });

  it('drops a message withdrawn mid-send only after the computer confirms', async () => {
    let fail!: (error: unknown) => void;
    const withdraw = vi.fn(async () => true);
    put(waiting('a'));
    connect({ send: () => new Promise((_resolve, reject) => (fail = reject)), withdraw });
    await flush();
    withdrawOutboxEntry(SCOPE, THREAD, 'a');
    fail(noAnswer());
    await vi.advanceTimersByTimeAsync(1_000);
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect(states()).toEqual([]);
  });

  it('hands a stopped message back instead of resending it', async () => {
    const onStopped = vi.fn();
    put(waiting('a'));
    connect({
      send: async () => {
        throw Object.assign(new Error('stopped'), { code: 'CANCELLED_BY_STOP' });
      },
      onStopped,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onStopped).toHaveBeenCalledTimes(1);
    expect(states()).toEqual(['a:failed']);
  });

  it('uploads files picked offline before sending the message that carries them', async () => {
    const uploaded = { id: 'u', name: 'a.txt', path: '/up/a.txt' } as NaraSerializedAttachment;
    const local = stageLocalAttachment(
      SCOPE,
      new File(['x'], 'a.txt', { type: 'text/plain' }),
      Promise.resolve(uploaded),
    );
    const upload = vi.spyOn(api, 'uploadAttachment');
    put(waiting('a', { attachments: [local] }));
    const { send } = connect();
    await flush();
    expect(send.mock.calls[0]![0].attachments).toEqual([uploaded]);
    expect(upload).not.toHaveBeenCalled();
    expect(states()).toEqual([]);
  });

  it('says the attachment is gone when its file can no longer be read', async () => {
    const local = stageLocalAttachment(SCOPE, new File(['x'], 'a.txt', { type: 'text/plain' }));
    const upload = vi
      .spyOn(api, 'uploadAttachment')
      .mockRejectedValue(Object.assign(new Error('NOT_READABLE_ERROR'), { code: 'NOT_READABLE_ERROR' }));
    put(waiting('a', { attachments: [local] }));
    const { send } = connect();
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(listOutbox(SCOPE, THREAD)[0]).toMatchObject({ state: 'failed', reason: ATTACHMENT_LOST });
    upload.mockRestore();
  });

  it('does not dispatch a message withdrawn while its command was still being resolved', async () => {
    const dispatched = vi.fn();
    let resolved!: () => void;
    put(waiting('a'));
    connect({
      send: async (_entry, stillWanted) => {
        await new Promise<void>((resolve) => (resolved = resolve));
        if (!stillWanted()) throw outboxNotReady();
        dispatched();
      },
    });
    await flush();
    withdrawOutboxEntry(SCOPE, THREAD, 'a');
    resolved();
    await flush();
    expect(dispatched).not.toHaveBeenCalled();
    expect(states()).toEqual([]);
  });

  it('asks before repeating an unanswered send the route cannot safely repeat', async () => {
    const send = vi.fn(async () => {
      throw noAnswer();
    });
    put(waiting('a'), waiting('b'));
    connect({ send, asksBeforeRetry: () => true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(states()).toEqual(['a:failed', 'b:failed']);
  });

  it('asks before repeating an unsafe send that a closed page left unanswered', async () => {
    put(waiting('a', { uncertain: true }), waiting('b'));
    const { sent } = connect({ asksBeforeRetry: () => true });
    await flush();
    expect(sent).toEqual([]);
    expect(states()).toEqual(['a:failed', 'b:failed']);
    requeueOutboxEntry(SCOPE, THREAD, 'a');
    kickOutbox(SCOPE, THREAD);
    await flush();
    expect(states()).toEqual([]);
  });

  it('holds everything while a setting is still changing, on screen or not', async () => {
    const resume = pauseOutbox(SCOPE, THREAD);
    put(waiting('a'));
    const { sent } = connect();
    await flush();
    expect(sent).toEqual([]);
    resume();
    await flush();
    expect(sent).toEqual(['a']);
  });

  it('gives a message back as soon as it is stopped during its upload, unblocks subsequent sends, and discards late uploads', async () => {
    let finish!: (file: NaraSerializedAttachment) => void;
    const local = stageLocalAttachment(
      SCOPE,
      new File(['x'], 'a.txt', { type: 'text/plain' }),
      new Promise((resolve) => (finish = resolve)),
    );
    const discard = vi.spyOn(api, 'discardUploadedAttachment').mockResolvedValue(undefined);
    put(waiting('a', { attachments: [local] }));
    const onStopped = vi.fn();
    const { send, sent } = connect({ onStopped });
    await flush();
    stopOutboxSend(SCOPE, THREAD);
    expect(states()).toEqual(['a:failed']);
    expect(onStopped).toHaveBeenCalledWith(expect.objectContaining({ attachments: [local] }));

    // Subsequent sends must not be blocked waiting for the abandoned upload to finish.
    put(waiting('b'));
    kickOutbox(SCOPE, THREAD);
    await flush();
    expect(sent).toEqual(['b']);

    const uploaded = { id: 'u', name: 'a.txt', path: '/up/a.txt' } as NaraSerializedAttachment;
    finish(uploaded);
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(discard).toHaveBeenCalledWith(uploaded);
    discard.mockRestore();
  });

  it('aborts the active api.uploadAttachment signal when stopped mid-upload and unblocks later sends', async () => {
    let observedSignal: AbortSignal | undefined;
    let finishAbortedUpload!: (file: NaraSerializedAttachment) => void;
    const upload = vi.spyOn(api, 'uploadAttachment').mockImplementation((_deviceId, _file, opts) => {
      observedSignal = opts?.signal;
      return new Promise((resolve, reject) => {
        finishAbortedUpload = resolve;
        opts?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      });
    });
    const local = stageLocalAttachment(SCOPE, new File(['x'], 'a.txt', { type: 'text/plain' }));
    put(waiting('a', { attachments: [local] }));
    const onStopped = vi.fn();
    const { sent } = connect({ onStopped });
    await flush();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(observedSignal?.aborted).toBe(false);

    stopOutboxSend(SCOPE, THREAD);
    expect(observedSignal?.aborted).toBe(true);
    expect(states()).toEqual(['a:failed']);
    expect(onStopped).toHaveBeenCalledOnce();

    // A new message can immediately drain without waiting for the old upload.
    put(waiting('b'));
    kickOutbox(SCOPE, THREAD);
    await flush();
    expect(sent).toEqual(['b']);
    expect(finishAbortedUpload).toBeTypeOf('function');
    upload.mockRestore();
  });

  it('aborts an adopted upload handle on stop, withdraw, drop, and account invalidation', async () => {
    const abortA = vi.fn();
    let resolveA!: (file: NaraSerializedAttachment) => void;
    const localA = stageLocalAttachment(SCOPE, new File(['x'], 'a.txt', { type: 'text/plain' }), {
      promise: new Promise((resolve) => (resolveA = resolve)),
      abort: abortA,
    });
    const discard = vi.spyOn(api, 'discardUploadedAttachment').mockResolvedValue(undefined);
    put(waiting('a', { attachments: [localA] }));
    const { sent } = connect();
    await flush();

    stopOutboxSend(SCOPE, THREAD);
    expect(abortA).toHaveBeenCalledOnce();

    // Subsequent send succeeds immediately while the abandoned adopted promise is still unsettled.
    put(waiting('b'));
    kickOutbox(SCOPE, THREAD);
    await flush();
    expect(sent).toEqual(['b']);

    const lateUploaded = { id: 'late', name: 'a.txt', path: '/up/late.txt' } as NaraSerializedAttachment;
    resolveA(lateUploaded);
    await flush();
    expect(discard).toHaveBeenCalledWith(lateUploaded);

    // Withdrawing an entry while uploading aborts its active upload and drains the next queued entry.
    let withdrawnSignal: AbortSignal | undefined;
    const upload = vi.spyOn(api, 'uploadAttachment').mockImplementation((_deviceId, _file, opts) => {
      withdrawnSignal = opts?.signal;
      return new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      });
    });
    const localW = stageLocalAttachment(SCOPE, new File(['w'], 'w.txt', { type: 'text/plain' }));
    put(waiting('w', { attachments: [localW] }), waiting('after-w'));
    kickOutbox(SCOPE, THREAD);
    await flush();
    expect(withdrawnSignal?.aborted).toBe(false);
    withdrawOutboxEntry(SCOPE, THREAD, 'w', { discard: true });
    expect(withdrawnSignal?.aborted).toBe(true);
    await flush();
    expect(sent).toEqual(['b', 'after-w']);

    // Dropping an unclaimed local attachment aborts its adopted upload too.
    const abortDropped = vi.fn();
    const localDrop = stageLocalAttachment(SCOPE, new File(['d'], 'd.txt', { type: 'text/plain' }), {
      promise: new Promise(() => undefined),
      abort: abortDropped,
    });
    dropLocalAttachment(SCOPE, localDrop);
    expect(abortDropped).toHaveBeenCalledOnce();

    // Account invalidation aborts an active upload without arming retries.
    let invalidatedSignal: AbortSignal | undefined;
    upload.mockImplementation((_deviceId, _file, opts) => {
      invalidatedSignal = opts?.signal;
      return new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      });
    });
    const localInv = stageLocalAttachment(SCOPE, new File(['i'], 'i.txt', { type: 'text/plain' }));
    put(waiting('inv', { attachments: [localInv] }));
    kickOutbox(SCOPE, THREAD);
    await flush();
    expect(invalidatedSignal?.aborted).toBe(false);
    invalidateAccountStores(SCOPE);
    expect(invalidatedSignal?.aborted).toBe(true);
    await flush();
    expect(vi.getTimerCount()).toBe(0);

    // Cross-tab stale-only invalidation cancels stale queued adopted uploads while preserving current-generation ones.
    const abortStale = vi.fn();
    const abortFresh = vi.fn();
    stageLocalAttachment(SCOPE, new File(['s'], 'stale.txt', { type: 'text/plain' }), {
      promise: new Promise(() => undefined),
      abort: abortStale,
    });
    bumpInvalidationGeneration(SCOPE);
    stageLocalAttachment(SCOPE, new File(['f'], 'fresh.txt', { type: 'text/plain' }), {
      promise: new Promise(() => undefined),
      abort: abortFresh,
    });
    invalidateAccountStores(SCOPE, { onlyIfStale: true });
    expect(abortStale).toHaveBeenCalledOnce();
    expect(abortFresh).not.toHaveBeenCalled();

    upload.mockRestore();
    discard.mockRestore();
  });

  it('checks again that it may send once an upload has finished', async () => {
    let finish!: (file: NaraSerializedAttachment) => void;
    let ready = true;
    const local = stageLocalAttachment(
      SCOPE,
      new File(['x'], 'a.txt', { type: 'text/plain' }),
      new Promise((resolve) => (finish = resolve)),
    );
    put(waiting('a', { attachments: [local] }));
    const send = vi.fn(async () => undefined);
    connect({ ready: () => ready, send });
    await flush();
    ready = false;
    finish({ id: 'u', name: 'a.txt', path: '/up/a.txt' } as NaraSerializedAttachment);
    await flush();
    expect(send).not.toHaveBeenCalled();
    ready = true;
    resumeOutbox(SCOPE);
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps a message whose file cannot be read, and gives back the words on a second try', async () => {
    const lost = {
      id: 'l', name: 'a.txt', originalName: 'a.txt', ext: 'txt', mimeType: 'text/plain',
      category: 'text' as const, path: 'nara-local:gone', sha256: '', size: 1,
    };
    put(waiting('a', { attachments: [lost] }), waiting('b'));
    const entry = () => listOutbox(SCOPE, THREAD)[0]!;
    expect(await readFilesToRestore(SCOPE, THREAD, entry())).toBeNull();
    expect(entry()).toMatchObject({ state: 'failed', reason: ATTACHMENT_LOST, attachments: [{ id: 'l' }] });
    expect(states()).toEqual(['a:failed', 'b:failed']);
    expect(await readFilesToRestore(SCOPE, THREAD, entry())).toEqual([]);
  });

  it('remembers which host a message went to before it goes out', async () => {
    put(waiting('a'));
    connect({
      target: () => 'host-b',
      send: async () => {
        throw noAnswer();
      },
    });
    await flush();
    expect(listOutbox(SCOPE, THREAD)[0]).toMatchObject({ deviceId: 'host-b', uncertain: true });
  });

  it('warns without holding newer messages when nobody can confirm a withdrawal', async () => {
    const late = vi.fn();
    cleanups.push(onTooLateWithdrawal(late));
    put(waiting('a', { uncertain: true }), waiting('b'));
    withdrawOutboxEntry(SCOPE, THREAD, 'a');
    const { sent } = connect({ withdraw: async () => 'unconfirmed' });
    await flush();
    expect(late).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(['b']);
  });

  it('falls back to the app route once the conversation is off screen', async () => {
    const sent: string[] = [];
    cleanups.push(
      setFallbackOutboxRoute((scope, id) =>
        scope === SCOPE && id === THREAD
          ? { ready: () => true, send: async (entry) => void sent.push(entry.clientId) }
          : null,
      ),
    );
    const view = connect({ ready: () => false });
    put(waiting('a'));
    kickOutbox(SCOPE, THREAD);
    await flush();
    expect(sent).toEqual([]);
    view.disconnect();
    await flush();
    expect(sent).toEqual(['a']);
  });

  it('cancels a scheduled retry timer once resumeOutbox delivers the message', async () => {
    let failOnce = true;
    const send = vi.fn(async () => {
      if (failOnce) {
        failOnce = false;
        throw noAnswer();
      }
    });
    put(waiting('a'));
    connect({ send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    resumeOutbox(SCOPE);
    await flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(states()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);

    localStorage.setItem('unrelated', '1');
    const keySpy = vi.spyOn(localStorage, 'key');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(keySpy).not.toHaveBeenCalled();
  });

  it('cancels a scheduled retry timer when the last route disconnects', async () => {
    const send = vi.fn(async () => {
      throw linkDown();
    });
    put(waiting('a'));
    const view = connect({ send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    view.disconnect();
    expect(vi.getTimerCount()).toBe(0);

    localStorage.setItem('unrelated', '1');
    const keySpy = vi.spyOn(localStorage, 'key');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(keySpy).not.toHaveBeenCalled();
  });

  it('cancels a scheduled retry timer when kickOutbox finds the outbox already empty', async () => {
    const send = vi.fn(async () => {
      throw noAnswer();
    });
    put(waiting('a'));
    connect({ send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    // Simulate cross-tab deletion directly from localStorage so onOutboxEntriesRemoved does not run.
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const key = localStorage.key(i);
      if (key && key.includes(encodeURIComponent(SCOPE))) localStorage.removeItem(key);
    }
    expect(vi.getTimerCount()).toBe(1);
    kickOutbox(SCOPE, THREAD);
    expect(vi.getTimerCount()).toBe(0);

    localStorage.setItem('unrelated', '1');
    const keySpy = vi.spyOn(localStorage, 'key');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(keySpy).not.toHaveBeenCalled();
  });

  it('cancels orphaned retry timers when the fallback route is cleared', async () => {
    const send = vi.fn(async () => {
      throw linkDown();
    });
    const clearFallback = setFallbackOutboxRoute((scope, id) =>
      scope === SCOPE && id === THREAD
        ? {
            ready: () => true,
            send,
          }
        : null,
    );
    cleanups.push(clearFallback);
    put(waiting('a'));
    kickOutbox(SCOPE, THREAD);
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    clearFallback();
    expect(vi.getTimerCount()).toBe(0);

    localStorage.setItem('unrelated', '1');
    const keySpy = vi.spyOn(localStorage, 'key');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(keySpy).not.toHaveBeenCalled();
  });

  it('preserves a scheduled retry timer when kickOutbox runs while the route is temporarily unready', async () => {
    let ready = true;
    let failOnce = true;
    const send = vi.fn(async () => {
      if (failOnce) {
        failOnce = false;
        throw linkDown();
      }
    });
    put(waiting('a'));
    connect({ ready: () => ready, send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    ready = false;
    kickOutbox(SCOPE, THREAD);
    expect(vi.getTimerCount()).toBe(1);

    ready = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(states()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves a scheduled retry timer across a temporary pause when unpaused while unready', async () => {
    let ready = true;
    let failOnce = true;
    const send = vi.fn(async () => {
      if (failOnce) {
        failOnce = false;
        throw linkDown();
      }
    });
    put(waiting('a'));
    connect({ ready: () => ready, send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    const unpause = pauseOutbox(SCOPE, THREAD);
    ready = false;
    unpause();
    expect(vi.getTimerCount()).toBe(1);

    ready = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(states()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels retry timers and clears backoff on removeOutboxEntries even while paused without kickOutbox', async () => {
    const send = vi.fn(async () => {
      throw noAnswer();
    });
    put(waiting('a'));
    connect({ send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    // Advance through the second failure so backoff escalates beyond 1_000ms (to 2_000ms).
    await vi.advanceTimersByTimeAsync(1_000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);

    const unpause = pauseOutbox(SCOPE, THREAD);
    removeOutboxEntries(SCOPE, THREAD, new Set(['a']));
    expect(vi.getTimerCount()).toBe(0);

    localStorage.setItem('unrelated', '1');
    const keySpy = vi.spyOn(localStorage, 'key');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(keySpy).not.toHaveBeenCalled();

    // Re-adding the same clientId must start from a clean 1_000ms backoff (not 5_000ms).
    put(waiting('a'));
    unpause();
    await flush();
    expect(send).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('cancels retry timers and clears backoff on account store invalidation without affecting other accounts', async () => {
    const scopeOther = `host:runner-other-${seq}`;
    const sendA = vi.fn(async () => {
      throw linkDown();
    });
    const sendB = vi.fn(async () => {
      throw linkDown();
    });
    put(waiting('a'));
    putOutboxEntry(scopeOther, THREAD, waiting('b'));
    connect({ send: sendA });
    cleanups.push(registerOutboxRoute(scopeOther, THREAD, { ready: () => true, send: sendB }));
    await flush();
    expect(sendA).toHaveBeenCalledTimes(1);
    expect(sendB).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(2);

    // Stale-only invalidation must not cancel live retry timers.
    invalidateAccountStores(SCOPE, { onlyIfStale: true });
    expect(vi.getTimerCount()).toBe(2);

    // Signing out SCOPE cancels only SCOPE's retry timer and leaves scopeOther retrying.
    invalidateAccountStores(SCOPE);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendA).toHaveBeenCalledTimes(1);
    expect(sendB).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);

    // Global invalidation cancels all remaining account timers.
    invalidateAllAccountStores();
    expect(vi.getTimerCount()).toBe(0);

    localStorage.setItem('unrelated', '1');
    const keySpy = vi.spyOn(localStorage, 'key');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(keySpy).not.toHaveBeenCalled();
  });

  it('does not arm a trailing retry timer after reaching the unanswered attempt limit', async () => {
    const send = vi.fn(async () => {
      throw noAnswer();
    });
    put(waiting('a'), waiting('b'));
    connect({ send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);

    // Exact retry schedule for attempts 2..5: 1s + 2s + 5s + 15s = 23s.
    for (const delay of [1_000, 2_000, 5_000, 15_000]) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(send).toHaveBeenCalledTimes(5);
    expect(states()).toEqual(['a:failed', 'b:failed']);
    expect(vi.getTimerCount()).toBe(0);

    const keySpy = vi.spyOn(localStorage, 'key');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(keySpy).not.toHaveBeenCalled();
  });

  it('scopes resumeOutbox backoff resets and idle timer cleanup to the requested account', async () => {
    const scopeOther = `host:runner-other-resume-${seq}`;
    let failOther = true;
    const sendA = vi.fn(async () => {
      throw noAnswer();
    });
    const sendB = vi.fn(async () => {
      if (failOther) {
        failOther = false;
        throw linkDown();
      }
    });
    put(waiting('a'));
    putOutboxEntry(scopeOther, THREAD, waiting('b'));
    connect({ send: sendA });
    cleanups.push(registerOutboxRoute(scopeOther, THREAD, { ready: () => true, send: sendB }));
    await flush();
    expect(sendA).toHaveBeenCalledTimes(1);
    expect(sendB).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(2);

    // Simulate cross-tab removal of SCOPE's entry directly from localStorage.
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const key = localStorage.key(i);
      if (key && key.includes(encodeURIComponent(SCOPE))) localStorage.removeItem(key);
    }

    // Resuming SCOPE cancels SCOPE's idle timer without accelerating scopeOther's 1_000ms backoff.
    resumeOutbox(SCOPE);
    await flush();
    expect(vi.getTimerCount()).toBe(1);
    expect(sendB).toHaveBeenCalledTimes(1);

    // Kicking scopeOther before its 1_000ms backoff elapses must still wait.
    kickOutbox(scopeOther, THREAD);
    await flush();
    expect(sendB).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendB).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not re-arm retries or emit too-late warnings when an entry is cleared mid-withdrawal', async () => {
    const late = vi.fn();
    cleanups.push(onTooLateWithdrawal(late));

    // Case 1: route.withdraw rejects with a link error after sign-out wiped the entry.
    let rejectWithdraw!: (err: unknown) => void;
    put(waiting('w-err', { uncertain: true }));
    withdrawOutboxEntry(SCOPE, THREAD, 'w-err');
    const view1 = connect({
      withdraw: () => new Promise((_res, rej) => (rejectWithdraw = rej)),
    });
    await flush();
    invalidateAccountStores(SCOPE);
    rejectWithdraw(linkDown());
    await flush();
    expect(vi.getTimerCount()).toBe(0);
    expect(late).not.toHaveBeenCalled();
    view1.disconnect();

    // Case 2: route.withdraw resolves false after sign-out wiped the entry.
    let resolveWithdraw!: (removed: boolean) => void;
    put(waiting('w-late', { uncertain: true }));
    withdrawOutboxEntry(SCOPE, THREAD, 'w-late');
    connect({
      withdraw: () => new Promise((res) => (resolveWithdraw = res)),
    });
    await flush();
    invalidateAccountStores(SCOPE);
    resolveWithdraw(false);
    await flush();
    expect(vi.getTimerCount()).toBe(0);
    expect(late).not.toHaveBeenCalled();
  });

  it('cancels a pending retry timer when readFilesToRestore fails the last waiting entry', async () => {
    const lost = {
      id: 'l',
      name: 'a.txt',
      originalName: 'a.txt',
      ext: 'txt',
      mimeType: 'text/plain',
      category: 'text' as const,
      path: 'nara-local:gone',
      sha256: '',
      size: 1,
    };
    put(waiting('a', { attachments: [lost] }));
    // Arm a retry timer via an initial link failure before the user attempts to restore files.
    const upload = vi.spyOn(api, 'uploadAttachment').mockRejectedValue(linkDown());
    const localFile = stageLocalAttachment(SCOPE, new File(['x'], 'b.txt', { type: 'text/plain' }));
    put(waiting('b', { attachments: [localFile] }));
    // Remove 'a' first so 'b' triggers a scheduled link retry, then put 'a' back and remove 'b'.
    removeOutboxEntries(SCOPE, THREAD, new Set(['a']));
    connect();
    await flush();
    expect(vi.getTimerCount()).toBe(1);

    // Replace with the missing-attachment waiting entry under the same conversation while timer is armed.
    put(waiting('a', { attachments: [lost] }));
    removeOutboxEntries(SCOPE, THREAD, new Set(['b']));
    expect(vi.getTimerCount()).toBe(1);

    const entry = listOutbox(SCOPE, THREAD)[0]!;
    expect(await readFilesToRestore(SCOPE, THREAD, entry)).toBeNull();
    expect(states()).toEqual(['a:failed']);
    expect(vi.getTimerCount()).toBe(0);
    upload.mockRestore();
  });

  it('continues draining a pending withdrawal behind a waiting entry that hits UNANSWERED_LIMIT', async () => {
    const send = vi.fn(async () => {
      throw noAnswer();
    });
    const withdraw = vi.fn(async (_entry: OutboxEntry) => true);
    put(waiting('a'), waiting('w', { state: 'withdrawn', uncertain: true }));
    connect({ send, withdraw });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);

    for (const delay of [1_000, 2_000, 5_000, 15_000]) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(send).toHaveBeenCalledTimes(5);
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect(withdraw.mock.calls[0]![0].clientId).toBe('w');
    expect(states()).toEqual(['a:failed']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears stale retry timers and attempts during onlyIfStale invalidation while keeping current-generation retries', async () => {
    const threadFresh = 'dev-1::s-2';
    const sendStale = vi.fn(async () => {
      throw linkDown();
    });
    const sendFresh = vi.fn(async () => {
      throw linkDown();
    });
    put(waiting('stale-entry'));
    connect({ send: sendStale });
    await flush();
    expect(sendStale).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    // Another tab invalidates SCOPE by bumping its generation, then a new entry is queued at the new generation.
    bumpInvalidationGeneration(SCOPE);
    putOutboxEntry(SCOPE, threadFresh, waiting('fresh-entry'));
    cleanups.push(
      registerOutboxRoute(SCOPE, threadFresh, { ready: () => true, send: sendFresh }),
    );
    await flush();
    expect(sendFresh).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(2);

    // Stale-only invalidation clears only the gen-0 retry and keeps the gen-1 retry active.
    invalidateAccountStores(SCOPE, { onlyIfStale: true });
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendStale).toHaveBeenCalledTimes(1);
    expect(sendFresh).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);

    // Global generation bump + stale-only global invalidation clears the remaining stale retry too.
    bumpInvalidationGeneration(GLOBAL_INVALIDATION_KEY);
    invalidateAllAccountStores({ onlyIfStale: true });
    expect(vi.getTimerCount()).toBe(0);

    localStorage.setItem('unrelated', '1');
    const keySpy = vi.spyOn(localStorage, 'key');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(keySpy).not.toHaveBeenCalled();
  });

  it('discards stale-generation backoff when the same clientId is re-added in a new generation', async () => {
    let failCount = 2;
    const send = vi.fn(async (_entry: OutboxEntry) => {
      if (failCount > 0) {
        failCount -= 1;
        throw linkDown();
      }
    });
    put(waiting('reused'));
    connect({ send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    // Another tab invalidates SCOPE, then the user re-queues the same clientId before stale-only sweep runs.
    bumpInvalidationGeneration(SCOPE);
    put(waiting('reused'));
    kickOutbox(SCOPE, THREAD);
    await flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);

    // Stale-only invalidation must keep the new-generation retry timer intact and deliver at 1_000ms.
    invalidateAccountStores(SCOPE, { onlyIfStale: true });
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(send).toHaveBeenCalledTimes(3);
    expect(states()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not arm an orphaned retry timer when the fallback route is cleared mid-send, and resumes backoff on reconnect', async () => {
    let rejectSend!: (error: unknown) => void;
    const clearFallback = setFallbackOutboxRoute((scope, id) =>
      scope === SCOPE && id === THREAD
        ? {
            ready: () => true,
            send: () => new Promise<void>((_res, rej) => (rejectSend = rej)),
          }
        : null,
    );
    cleanups.push(clearFallback);

    put(waiting('a'));
    kickOutbox(SCOPE, THREAD);
    await flush();
    clearFallback();

    rejectSend(linkDown());
    await flush();
    expect(vi.getTimerCount()).toBe(0);

    localStorage.setItem('unrelated', '1');
    const keySpy = vi.spyOn(localStorage, 'key');
    await vi.advanceTimersByTimeAsync(400);
    expect(keySpy).not.toHaveBeenCalled();
    keySpy.mockRestore();

    // Reconnecting after 400ms must preserve the remaining 600ms of the recorded 1_000ms backoff.
    const { sent } = connect();
    await flush();
    expect(sent).toEqual([]);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(599);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual(['a']);
    expect(states()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not arm an orphaned retry timer when the fallback route is cleared mid-withdrawal', async () => {
    let rejectWithdraw!: (error: unknown) => void;
    const clearFallback = setFallbackOutboxRoute((scope, id) =>
      scope === SCOPE && id === THREAD
        ? {
            ready: () => true,
            send: async () => undefined,
            withdraw: () => new Promise<boolean>((_res, rej) => (rejectWithdraw = rej)),
          }
        : null,
    );
    cleanups.push(clearFallback);

    put(waiting('w', { uncertain: true }));
    withdrawOutboxEntry(SCOPE, THREAD, 'w');
    await flush();
    clearFallback();

    rejectWithdraw(linkDown());
    await flush();
    expect(vi.getTimerCount()).toBe(0);

    localStorage.setItem('unrelated', '1');
    const keySpy = vi.spyOn(localStorage, 'key');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(keySpy).not.toHaveBeenCalled();
    keySpy.mockRestore();

    // Once a route reconnects after backoff has elapsed, the pending withdrawal settles immediately.
    const withdraw = vi.fn(async () => true);
    connect({ withdraw });
    await flush();
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect(states()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels a scheduled retry timer when the last direct route disconnects while paused, without extra storage scans', async () => {
    let fail = true;
    const send = vi.fn(async () => {
      if (fail) throw linkDown();
    });
    put(waiting('a'));
    const view = connect({ send });
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    const unpause = pauseOutbox(SCOPE, THREAD);
    cleanups.push(unpause);

    localStorage.setItem('unrelated', '1');
    const keySpy = vi.spyOn(localStorage, 'key');

    // While a route is still connected, kicking while paused preserves the timer and skips localStorage scans.
    kickOutbox(SCOPE, THREAD);
    expect(vi.getTimerCount()).toBe(1);
    expect(keySpy).not.toHaveBeenCalled();

    // Disconnecting the last route while paused cancels the timer immediately without scanning localStorage.
    view.disconnect();
    expect(vi.getTimerCount()).toBe(0);
    expect(keySpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(400);
    expect(keySpy).not.toHaveBeenCalled();

    // Reconnecting while still paused keeps the outbox paused with no storage scan, then unpausing resumes remaining backoff.
    fail = false;
    connect({ send });
    expect(keySpy).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    keySpy.mockRestore();

    unpause();
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(599);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(states()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('continues draining a trailing withdrawn entry after asksBeforeRetry holds waiting entries behind an uncertain failure', async () => {
    const withdraw = vi.fn(async (_entry: OutboxEntry) => true);
    const send = vi.fn(async () => undefined);
    put(
      waiting('a', { state: 'failed', uncertain: true }),
      waiting('b'),
      waiting('w', { state: 'withdrawn', uncertain: true }),
    );
    connect({ asksBeforeRetry: () => true, send, withdraw });
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect(withdraw.mock.calls[0]![0].clientId).toBe('w');
    expect(listOutbox(SCOPE, THREAD)).toMatchObject([
      { clientId: 'a', state: 'failed', uncertain: true },
      { clientId: 'b', state: 'failed', held: true },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops draining without looping when asksBeforeRetry cannot persist held state during sign-out', async () => {
    const withdraw = vi.fn(async () => true);
    const send = vi.fn(async () => undefined);
    put(
      waiting('a', { state: 'failed', uncertain: true }),
      waiting('b'),
      waiting('w', { state: 'withdrawn', uncertain: true }),
    );
    beginAccountStoreSignOut(SCOPE);
    cleanups.push(() => endAccountStoreSignOut(SCOPE));
    connect({ asksBeforeRetry: () => true, send, withdraw });
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(withdraw).not.toHaveBeenCalled();
    expect(states()).toEqual(['a:failed', 'b:waiting', 'w:withdrawn']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears source retry timers and backoff when moveOutbox migrates entries without disturbing target retries', async () => {
    const targetThread = 'dev-1::s-target';
    const sendFrom = vi.fn(async () => {
      throw linkDown();
    });
    let failTarget = true;
    const sendTo = vi.fn(async () => {
      if (failTarget) {
        failTarget = false;
        throw linkDown();
      }
    });

    // Escalate backoff on source thread (1st fail -> 1_000ms, 2nd fail -> 2_000ms).
    put(waiting('a'));
    connect({ send: sendFrom });
    await flush();
    expect(sendFrom).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendFrom).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);

    // Arm a retry timer on the target thread as well.
    putOutboxEntry(SCOPE, targetThread, waiting('t'));
    cleanups.push(
      registerOutboxRoute(SCOPE, targetThread, { ready: () => true, send: sendTo }),
    );
    await flush();
    expect(sendTo).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(2);

    // Moving 'a' out of THREAD cancels THREAD's idle timer while keeping targetThread's timer intact.
    moveOutbox(SCOPE, THREAD, targetThread, 'first');
    expect(vi.getTimerCount()).toBe(1);
    expect(listOutbox(SCOPE, THREAD)).toEqual([]);
    expect(listOutbox(SCOPE, targetThread).map((entry) => entry.clientId)).toEqual(['a', 't']);

    // Re-adding 'a' to THREAD must start from a fresh 1_000ms backoff (not the previous 5_000ms).
    put(waiting('a'));
    kickOutbox(SCOPE, THREAD);
    await flush();
    expect(sendFrom).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(2);

    // Moving a second entry while 'a' (the except entry) stays waiting must keep THREAD's timer armed.
    put(waiting('b'));
    moveOutbox(SCOPE, THREAD, targetThread, 'a');
    expect(vi.getTimerCount()).toBe(2);
    expect(listOutbox(SCOPE, THREAD).map((entry) => entry.clientId)).toEqual(['a']);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendFrom).toHaveBeenCalledTimes(4);
    expect(sendTo).toHaveBeenCalledTimes(4);
    expect(listOutbox(SCOPE, targetThread)).toEqual([]);
  });
});
