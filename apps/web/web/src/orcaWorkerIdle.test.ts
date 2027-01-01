import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { parseNaraOrcaTeamWorkers } from './orca';
import { idleOrcaWorker } from './orcaWorkerIdle';

const LEAD = 'dev-1::lead';
const team = (status: string) =>
  parseNaraOrcaTeamWorkers([{ id: 'w-1', sessionId: 's-1', role: 'developer', label: 'dev', status }]);
/** A refusal the way a computer sends it. */
const refusal = (message: string) =>
  Object.assign(new Error(`[IPC_ERROR] ${message}`), { code: 'IPC_ERROR', deviceAnswered: true });
const lost = () =>
  Object.assign(new Error('no answer within 65000ms'), { code: 'INVOKE_TIMEOUT', inFlight: true });

describe('idleOrcaWorker', () => {
  const idle = vi.spyOn(api, 'idleOrcaWorker');
  const list = vi.spyOn(api, 'listOrcaWorkers');

  beforeEach(() => {
    idle.mockReset().mockResolvedValue(undefined);
    list.mockReset().mockResolvedValue(team('running'));
  });
  afterEach(() => expect(idle).toHaveBeenCalledExactlyOnceWith(LEAD, 'w-1'));

  it('is done when the computer did it, or had done it already', async () => {
    await expect(idleOrcaWorker(LEAD, 'w-1')).resolves.toBeNull();
    idle.mockClear();
    idle.mockRejectedValueOnce(refusal('[ALREADY_IDLE] worker w-1 is already idle'));
    await expect(idleOrcaWorker(LEAD, 'w-1')).resolves.toBeNull();
    expect(list).not.toHaveBeenCalled();
  });

  it.each([
    ['[WORKER_NOT_FOUND] worker w-1 not found', { kind: 'gone' }],
    ['[CHANNEL_NOT_ALLOWED] maker:worker:idle', { kind: 'unsupported' }],
    ['[INTERNAL] the task belongs to another account', { kind: 'failed', reason: '[IPC_ERROR] [INTERNAL] the task belongs to another account' }],
  ])('passes on the refusal %s', async (message, failure) => {
    idle.mockRejectedValueOnce(refusal(message));
    await expect(idleOrcaWorker(LEAD, 'w-1')).resolves.toEqual(failure);
  });

  it('asks the team what became of a request whose answer was lost', async () => {
    idle.mockRejectedValueOnce(lost());
    list.mockResolvedValueOnce(team('idle'));
    await expect(idleOrcaWorker(LEAD, 'w-1')).resolves.toBeNull();
  });

  it.each([
    ['still shows it running', () => list.mockResolvedValueOnce(team('running'))],
    ['cannot be read', () => list.mockRejectedValueOnce(new Error('offline'))],
  ])('does not claim success or failure when the team %s', async (_name, arrange) => {
    idle.mockRejectedValueOnce(lost());
    arrange();
    await expect(idleOrcaWorker(LEAD, 'w-1')).resolves.toEqual({ kind: 'unconfirmed' });
  });

  it('says so when the request never left', async () => {
    idle.mockRejectedValueOnce(
      Object.assign(new Error('request expired before socket write'), { code: 'BACKPRESSURE', inFlight: false }),
    );
    await expect(idleOrcaWorker(LEAD, 'w-1')).resolves.toEqual({
      kind: 'failed',
      reason: null,
    });
    expect(list).not.toHaveBeenCalled();
  });
});
