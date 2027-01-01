import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { parseNaraOrcaTeamWorkers } from './orca';
import { createOrcaTeamWorker, orcaWorkerErrorKey, startOrcaTeam } from './orcaWorkerCreation';

const LEAD = 'dev-1::lead';
const team = (...labels: string[]) =>
  parseNaraOrcaTeamWorkers(
    labels.map((label) => ({ id: `w-${label}`, sessionId: `s-${label}`, role: 'developer', label, status: 'running', session: { agentKind: 'codex' } })),
  );
const refusal = (message: string) =>
  Object.assign(new Error(`[IPC_ERROR] ${message}`), { code: 'IPC_ERROR', deviceAnswered: true });
const lost = () =>
  Object.assign(new Error('no answer within 120000ms'), { code: 'INVOKE_TIMEOUT', inFlight: true });
const create = () => createOrcaTeamWorker(LEAD, { role: 'developer', label: 'dev-2', agent: 'codex', initialTask: 'Go' });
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
    await expect(created).resolves.toEqual({
      ok: true,
      workerId: 'w-DEV-2',
      workerSessionId: 's-DEV-2',
      dispatchUnconfirmed: true,
    });
    expect(createWorker).toHaveBeenCalledOnce();
  });

  it('takes only its own Worker as proof that the team was started', async () => {
    list.mockResolvedValueOnce(team('other', 'dev'));
    await expect(start()).resolves.toEqual({ ok: true, workerId: 'w-dev', workerSessionId: 's-dev' });

    list.mockResolvedValue(team('other'));
    const started = start().catch((reason: unknown) => reason);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(orcaWorkerErrorKey(await started)).toBe('orca.error.unconfirmed');
  });

  it('does not take over the Worker of a team that somebody else started', async () => {
    enable.mockRejectedValue(refusal('[ALREADY_EXISTS] team exists'));
    list.mockResolvedValue(team('dev'));
    expect(orcaWorkerErrorKey(await start().catch((reason: unknown) => reason))).toBe('orca.error.unconfirmed');
    expect(list).not.toHaveBeenCalled();
  });

  it.each([{ role: 'tester' }, { agent: 'pi' as const }, { model: 'gpt-y' }, { executionDeviceId: 'dev-2' }])(
    'does not take a Worker for its own that differs in %j',
    async (requested) => {
      list.mockResolvedValue(team('dev-2').map((worker) => ({ ...worker, model: 'gpt-x' })));
      const created = createOrcaTeamWorker(LEAD, {
        role: 'developer',
        label: 'dev-2',
        agent: 'codex',
        ...requested,
      }).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(9_000);
      expect(orcaWorkerErrorKey(await created)).toBe('orca.error.unconfirmed');
    },
  );

  it('does not take a Worker whose model is not known for the requested one', async () => {
    list.mockResolvedValue(team('dev-2'));
    const created = createOrcaTeamWorker(LEAD, { role: 'developer', label: 'dev-2', agent: 'codex', model: 'gpt-x' }).catch(
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(9_000);
    expect(orcaWorkerErrorKey(await created)).toBe('orca.error.unconfirmed');
  });

  it('stops waiting for a list that does not come', async () => {
    list.mockReturnValue(new Promise(() => undefined));
    const created = create().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(orcaWorkerErrorKey(await created)).toBe('orca.error.unconfirmed');
    expect(list).toHaveBeenCalledOnce();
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
