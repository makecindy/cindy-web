import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { parseNaraOrcaTeamWorkers } from './orca';
import { assignOrcaTask, readUnsettledOrcaAssignment } from './orcaAssignment';
import type { RawMessage, ThreadInputProjection, ThreadMessagesResponse, UnifiedThread } from './types';

const [localWorker, remoteWorker] = parseNaraOrcaTeamWorkers([
  { id: 'w-1', sessionId: 's-1', role: 'developer', label: 'dev', status: 'idle' },
  {
    id: 'w-2',
    sessionId: 's-2',
    role: 'tester',
    label: 'test',
    status: 'idle',
    executionDevice: { deviceId: 'dev-2', remoteSessionId: 'r-2', deviceName: 'Mini', reachable: true },
  },
]);
const T0 = Date.now() - 3_600_000;
const lead = { messages: [{ role: 'user', content: 'go', createdAt: T0 }], hasMoreOlder: false };

/** A refusal the way a computer sends it. */
const refusal = (message: string) =>
  Object.assign(new Error(`[IPC_ERROR] ${message}`), { code: 'IPC_ERROR', deviceAnswered: true });
const lost = () =>
  Object.assign(new Error('no answer within 65000ms'), { code: 'INVOKE_TIMEOUT', inFlight: true });

describe('assignOrcaTask', () => {
  const dispatch = vi.spyOn(api, 'dispatchOrcaTask');
  const readHistory = vi.spyOn(api, 'getThreadMessages');
  const readQueue = vi.spyOn(api, 'getThreadInputProjection');
  let run = 0;

  const target = (worker = localWorker!) => ({
    accountScope: `account-${run}`,
    leadThread: { id: 'dev-1::lead', createdAt: T0, updatedAt: T0 } as UnifiedThread,
    worker,
    workerThreadId: worker === remoteWorker ? 'dev-2::r-2' : 'dev-1::s-1',
  });
  const assign = (
    task: string,
    opts: { worker?: typeof localWorker; isCurrent?: () => boolean } = {},
  ) =>
    assignOrcaTask(target(opts.worker), task, {
      lead,
      isCurrent: opts.isCurrent ?? (() => true),
    });
  const snapshots = () => dispatch.mock.calls.map((call) => call[3]);
  const workerHas = (messages: RawMessage[], queued: string[] = []) => {
    readHistory.mockResolvedValue({ messages } as unknown as ThreadMessagesResponse);
    readQueue.mockResolvedValue({
      pendingQueue: queued.map((text, i) => ({ clientId: `q-${i}`, text })),
    } as unknown as ThreadInputProjection);
  };
  const marker = (snapshot: number) => `[Orca UI Assignment]\n\nTask:\nx\nsnapshot_before_ms: ${snapshot}\n`;

  beforeEach(() => {
    run += 1;
    dispatch.mockReset().mockResolvedValue(undefined);
    readHistory.mockReset();
    readQueue.mockReset();
    workerHas([]);
  });

  it('sends every task under its own snapshot, the same text included', async () => {
    await expect(assign('fix it')).resolves.toBeNull();
    await expect(assign('fix it')).resolves.toBeNull();
    expect(dispatch.mock.calls[0]).toEqual(['dev-1::lead', 's-1', 'fix it', expect.any(Number)]);
    expect(new Set(snapshots()).size).toBe(2);
    expect(Math.max(...snapshots())).toBeLessThanOrEqual(T0);
    expect(readUnsettledOrcaAssignment(target())).toBeNull();
  });

  it('does not run out of snapshots in a busy conversation', async () => {
    const messages = Array.from({ length: 9 }, (_, i) => ({ role: 'user', content: '', createdAt: T0 + i * 100 }));
    for (let i = 0; i < 400; i += 1) {
      await assignOrcaTask(target(), 'fix it', {
        lead: { messages, hasMoreOlder: false },
        isCurrent: () => true,
      });
    }
    expect(new Set(snapshots()).size).toBe(400);
  });

  it.each([
    ['[NOT_FOUND] worker session s-1 not found', { kind: 'gone' }],
    ['[CHANNEL_NOT_ALLOWED] maker:worker:dispatch-ui-assignment', { kind: 'unsupported' }],
    ['[INTERNAL] no sign-in', { kind: 'failed', reason: '[IPC_ERROR] [INTERNAL] no sign-in' }],
  ])('keeps the text after the refusal %s and starts afresh', async (message, failure) => {
    dispatch.mockRejectedValueOnce(refusal(message));
    await expect(assign('fix it')).resolves.toEqual(failure);
    expect(readUnsettledOrcaAssignment(target())).toEqual({ task: 'fix it', unconfirmed: false });

    await expect(assign('fix it')).resolves.toBeNull();
    // The computer would answer the old snapshot with its old refusal.
    expect(new Set(snapshots()).size).toBe(2);
    expect(readHistory).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a lost answer', lost],
    ['a computer that does not know', () => refusal('[DELIVERY_UNKNOWN] the Worker may have it')],
  ])('repeats the same request after %s', async (_name, error) => {
    dispatch.mockRejectedValueOnce(error());
    await expect(assign('fix it')).resolves.toEqual({ kind: 'unconfirmed' });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(readUnsettledOrcaAssignment(target())).toEqual({ task: 'fix it', unconfirmed: true });

    await expect(assign('fix it')).resolves.toBeNull();
    expect(new Set(snapshots()).size).toBe(1);
    expect(readUnsettledOrcaAssignment(target())).toBeNull();
  });

  it.each([
    ['conversation', (text: string) => workerHas([{ id: 'm-1', role: 'user', content: text }])],
    ['queue', (text: string) => workerHas([], [text])],
  ])('settles a lost answer by the task in the Worker’s %s', async (_name, arrange) => {
    dispatch.mockImplementationOnce(async (_lead, _worker, _task, snapshot) => {
      arrange(marker(snapshot));
      throw lost();
    });
    await expect(assign('fix it')).resolves.toBeNull();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('does not send again a task that has turned up meanwhile', async () => {
    dispatch.mockRejectedValueOnce(lost());
    await assign('fix it');
    workerHas([{ id: 'm-1', role: 'user', content: marker(snapshots()[0]!) }]);
    await expect(assign('fix it')).resolves.toBeNull();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('does not send again while the Worker’s conversation cannot be read', async () => {
    dispatch.mockRejectedValueOnce(lost());
    await assign('fix it');
    readHistory.mockRejectedValueOnce(new Error('offline'));
    await expect(assign('fix it')).resolves.toEqual({ kind: 'unconfirmed' });
    readQueue.mockResolvedValueOnce(null);
    await expect(assign('fix it')).resolves.toEqual({ kind: 'unconfirmed' });
    await expect(assign('fix it', { isCurrent: () => false })).resolves.toEqual({ kind: 'unconfirmed' });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('still repeats the first request after a repeat that never left', async () => {
    dispatch.mockRejectedValueOnce(lost());
    await assign('fix it');
    dispatch.mockRejectedValueOnce(Object.assign(new Error('offline'), { inFlight: false }));
    await expect(assign('fix it')).resolves.toEqual({ kind: 'unconfirmed' });
    await expect(assign('fix it')).resolves.toBeNull();
    expect(dispatch).toHaveBeenCalledTimes(3);
    expect(new Set(snapshots()).size).toBe(1);
  });

  it.each([
    ['success', (settle: { resolve: () => void }) => settle.resolve()],
    ['refusal', (settle: { reject: (e: Error) => void }) => settle.reject(refusal('[INTERNAL] no'))],
  ])('does not let the late %s of an earlier task touch a newer one', async (_name, finish) => {
    let settle!: { resolve: () => void; reject: (error: Error) => void };
    dispatch.mockImplementationOnce(
      () => new Promise((resolve, reject) => (settle = { resolve: () => resolve(undefined), reject })),
    );
    const first = assign('first');
    dispatch.mockRejectedValueOnce(lost());
    await assign('second');
    finish(settle);
    await first;
    expect(readUnsettledOrcaAssignment(target())).toEqual({ task: 'second', unconfirmed: true });
  });

  it('tells a new task on another computer from other messages with that text', async () => {
    const worker = remoteWorker;
    const sentByLead = (content: string) => JSON.stringify({ orcaSource: 'lead', content });
    const earlier = { id: 'm-1', clientId: 'c-1', role: 'user', content: sentByLead('run "all" tests') };
    const opts = { worker };
    workerHas([earlier, { id: 'm-2', role: 'assistant', content: 'run "all" tests' }]);
    dispatch.mockRejectedValueOnce(lost());
    await expect(assign('run "all" tests', opts)).resolves.toEqual({ kind: 'unconfirmed' });

    workerHas([earlier, { id: 'm-3', role: 'user', content: 'do not run "all" tests yet' }]);
    await expect(assign('run "all" tests', opts)).resolves.toEqual({ kind: 'unconfirmed' });

    // Typed to the Worker directly, not sent by the Lead.
    workerHas([earlier, { id: 'm-3', role: 'user', content: 'run "all" tests' }]);
    await expect(assign('run "all" tests', opts)).resolves.toEqual({ kind: 'unconfirmed' });

    workerHas([earlier, { id: 'm-4', role: 'user', content: sentByLead('run "all" tests') }]);
    await expect(assign('run "all" tests', opts)).resolves.toBeNull();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(readHistory).toHaveBeenLastCalledWith('dev-2::r-2');
  });

  it('cannot tell on another computer when the earlier tasks could not be read', async () => {
    readHistory.mockRejectedValueOnce(new Error('offline'));
    dispatch.mockRejectedValueOnce(lost());
    await assign('run lint', { worker: remoteWorker });
    const content = JSON.stringify({ orcaSource: 'lead', content: 'run lint' });
    workerHas([{ id: 'm-2', role: 'user', content }]);
    await expect(assign('run lint', { worker: remoteWorker })).resolves.toEqual({ kind: 'unconfirmed' });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('does not take an earlier task that was on its way for the new one', async () => {
    const opts = { worker: remoteWorker };
    readQueue.mockResolvedValueOnce({
      pendingQueue: [],
      deliveringClientIds: ['c-1'],
    } as unknown as ThreadInputProjection);
    readHistory.mockResolvedValueOnce({ messages: [] } as unknown as ThreadMessagesResponse);
    const content = JSON.stringify({ orcaSource: 'lead', content: 'run tests' });
    workerHas([{ id: 'm-1', clientId: 'c-1', role: 'user', content }]);
    dispatch.mockRejectedValueOnce(lost());
    await expect(assign('run tests', opts)).resolves.toEqual({ kind: 'unconfirmed' });
  });

  it('keeps the text unsent when the account changes before the request', async () => {
    await assign('fix it', { isCurrent: () => false });
    expect(dispatch).not.toHaveBeenCalled();
    expect(readUnsettledOrcaAssignment(target())).toEqual({ task: 'fix it', unconfirmed: false });
  });

  it('sends one request for the same task sent again while the first is being prepared', async () => {
    await Promise.all([assign('fix it'), assign('fix it')]);
    expect(new Set(snapshots()).size).toBe(1);
  });

  it('does not send again while the task may be out of sight', async () => {
    const before = { id: 'm-1', role: 'assistant', content: 'hi' };
    const later = { id: 'm-90', role: 'assistant', content: 'busy' };
    workerHas([before]);
    dispatch.mockRejectedValueOnce(lost());
    await assign('fix it');

    const page = (messages: RawMessage[]) =>
      readHistory.mockResolvedValue({ messages, hasMoreOlder: true } as unknown as ThreadMessagesResponse);
    page([later]);
    await expect(assign('fix it')).resolves.toEqual({ kind: 'unconfirmed' });
    page([before, later]);
    readQueue.mockResolvedValueOnce({
      pendingQueue: [],
      deliveringClientIds: ['c-1'],
    } as unknown as ThreadInputProjection);
    await expect(assign('fix it')).resolves.toEqual({ kind: 'unconfirmed' });
    expect(dispatch).toHaveBeenCalledTimes(1);

    await expect(assign('fix it')).resolves.toBeNull();
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it('says so when the request never left, without the text of that error', async () => {
    dispatch.mockRejectedValueOnce(
      Object.assign(new Error('expired before socket write'), { code: 'BACKPRESSURE', inFlight: false }),
    );
    await expect(assign('fix it')).resolves.toEqual({ kind: 'failed', reason: null });
    // Read before the request, and not again to find out what became of it.
    expect(readHistory).toHaveBeenCalledTimes(1);
  });
});
