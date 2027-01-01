import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { parseNaraOrcaTeamWorkers } from './orca';
import { createOrcaTeamWorker, orcaWorkerErrorKey, startOrcaTeam } from './orcaWorkerCreation';

const LEAD = 'dev-1::lead';
const team = (...labels: string[]) =>
  parseNaraOrcaTeamWorkers(
    labels.map((label) => ({ id: `w-${label}`, sessionId: `s-${label}`, role: 'developer', label, status: 'running' })),
  );
const refusal = (message: string) =>
  Object.assign(new Error(`[IPC_ERROR] ${message}`), { code: 'IPC_ERROR', deviceAnswered: true });
const lost = () =>
  Object.assign(new Error('no answer within 120000ms'), { code: 'INVOKE_TIMEOUT', inFlight: true });
const create = () => createOrcaTeamWorker(LEAD, { role: 'developer', label: 'dev-2', agent: 'codex' });
const start = () => startOrcaTeam(LEAD, { role: 'developer', label: 'dev', workerAgent: 'codex' });

describe('creating a Worker', () => {
  const createWorker = vi.spyOn(api, 'createOrcaWorker');
  const enable = vi.spyOn(api, 'enableOrcaTeam');
  const list = vi.spyOn(api, 'listOrcaWorkers');

  beforeEach(() => {
    vi.useFakeTimers();
    createWorker.mockReset().mockRejectedValue(lost());
    enable.mockReset().mockRejectedValue(lost());
    list.mockReset().mockResolvedValue([]);
  });
  afterEach(() => vi.useRealTimers());

  it('finds the new Worker by its label after the answer was lost', async () => {
    list
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(team('dev'))
      .mockResolvedValueOnce(team('dev', 'DEV-2'));
    const created = create();
    await vi.advanceTimersByTimeAsync(6_000);
    await expect(created).resolves.toMatchObject({ ok: true, workerSessionId: 's-DEV-2' });
    expect(createWorker).toHaveBeenCalledOnce();
  });

  it('takes any Worker as proof that the team was started', async () => {
    list.mockResolvedValueOnce(team('other'));
    await expect(start()).resolves.toMatchObject({ ok: true, workerSessionId: 's-other' });
    enable.mockRejectedValueOnce(refusal('[ALREADY_EXISTS] team exists'));
    list.mockResolvedValueOnce(team('other'));
    await expect(start()).resolves.toMatchObject({ workerSessionId: 's-other' });
  });

  it('claims neither success nor failure when the Worker does not show up', async () => {
    list.mockResolvedValue(team('dev'));
    const created = create().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(orcaWorkerErrorKey(await created)).toBe('orca.error.unconfirmed');
    expect(list).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['[WORKER_LIMIT_HARD_EXCEEDED] worker limit reached', 'orca.error.WORKER_LIMIT_HARD_EXCEEDED'],
    ['[DUPLICATE_LABEL] label in use', 'orca.error.DUPLICATE_LABEL'],
    ['[CHANNEL_NOT_ALLOWED] maker:worker:create', 'orca.error.unsupported'],
    ['[INTERNAL] something else', null],
  ])('passes on the refusal %s', async (message, key) => {
    createWorker.mockRejectedValueOnce(refusal(message));
    const error = await create().catch((reason: unknown) => reason);
    expect(orcaWorkerErrorKey(error)).toBe(key);
    expect(list).not.toHaveBeenCalled();
  });

  it('does not look for a Worker when the request never left', async () => {
    createWorker.mockRejectedValueOnce(Object.assign(new Error('not sent'), { code: 'LINK_NOT_OPEN', inFlight: false }));
    await expect(create()).rejects.toThrow('not sent');
    expect(list).not.toHaveBeenCalled();
  });
});
