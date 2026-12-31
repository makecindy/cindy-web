// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForkRequest, ForkTarget } from '@cindy/maker-shared/fork-request';
import type { BrowserRuntimeContext } from './context';
import { forkThread } from './threadFork';

const TARGET: ForkTarget = { agentKind: 'codex', model: 'gpt', providerId: 'openai', agentDeviceId: null };
const MADE = { state: 'complete', outcome: 'native', session: { id: 'made' } };
/** As a real computer refuses: its own code stands in the message. */
const refused = (code: string) =>
  Object.assign(new Error(`[IPC_ERROR] ${code} no`), { code: 'IPC_ERROR', deviceAnswered: true });
const GONE = '[PRECONDITION_FAILED] [REMOTE_AGENT_UNAVAILABLE]';
const lost = () => Object.assign(new Error('Request timed out'), { code: 'INVOKE_TIMEOUT' });

function setup(
  answer: (request: ForkRequest) => unknown,
  caps: () => unknown = () => ({ forkRequestVersion: 1, historyHandoff: true }),
  messages: () => unknown = () => null,
) {
  const calls: unknown[] = [];
  const invoke = vi.fn(async (_device: string, channel: string, [first]: [ForkRequest | { action: 'capabilities' } | string]) => {
    if (channel !== 'maker:fork') return channel === 'local-db:messages:list' ? messages() : null;
    if (typeof first === 'object' && first.action === 'capabilities') return caps();
    calls.push(first);
    return answer(first as ForkRequest);
  });
  const context = {
    runOrProxy: (_op: string, _args: unknown[], run: () => Promise<unknown>) => run(),
    requireThreadKey: () => ({ executorId: 'dev', sessionId: 's1' }),
    activeScope: 'me',
    controller: { invoke },
    emit: vi.fn(),
  } as unknown as BrowserRuntimeContext;
  const fork = (opts = {}) => forkThread(context, 'dev::s1', { messageClientId: 'm1', ...opts });
  const requests = () => calls as ForkRequest[];
  return { context, fork, requests };
}

describe('forkThread', () => {
  beforeEach(() => localStorage.clear());

  it('offers another model only when the history is out of reach, and forks with it in a new request', async () => {
    let failure = '[NO_PRIOR_ASSISTANT]';
    const { fork, requests } = setup((request) => {
      if (request.target) return { ...MADE, outcome: 'history-handoff' };
      throw refused(failure);
    });
    await expect(fork()).rejects.toMatchObject({ code: 'NO_PRIOR_ASSISTANT', canHandOff: false });
    failure = GONE;
    await expect(fork()).rejects.toMatchObject({ canHandOff: true });
    await expect(fork({ target: TARGET })).resolves.toMatchObject({ sessionId: 'made', outcome: 'history-handoff' });
    expect(requests().map(({ action, target }) => [action, target])).toEqual([
      ['create', undefined],
      ['create', undefined],
      ['create', TARGET],
    ]);
    expect(new Set(requests().map(({ requestId }) => requestId)).size).toBe(3);
    expect(localStorage).toHaveLength(0);
  });

  it('does not offer another model on a computer that cannot hand the history over', async () => {
    const { fork } = setup(
      () => {
        throw refused(GONE);
      },
      () => ({ forkRequestVersion: 1, historyHandoff: false }),
    );
    await expect(fork()).rejects.toMatchObject({ canHandOff: false });
  });

  it('only asks about a request without a result, with the target it was made with', async () => {
    let state: unknown = { state: 'unknown' };
    const { fork, requests } = setup((request) => {
      if (request.action === 'create') throw lost();
      if (state instanceof Error) throw state;
      return state;
    });
    const unknown = { code: 'FORK_OUTCOME_UNKNOWN', requestId: 'r1', canHandOff: true };
    const check = { checkOnly: true, requestId: 'r1' };
    await expect(fork({ target: TARGET, requestId: 'r1' })).rejects.toMatchObject(unknown);
    await expect(fork(check)).rejects.toMatchObject(unknown);
    // A check that fails says nothing about the session.
    state = refused('[PERMISSION_DENIED]');
    await expect(fork(check)).rejects.toMatchObject(unknown);
    state = MADE;
    await expect(fork(check)).resolves.toMatchObject({ sessionId: 'made' });
    expect(requests().map(({ action }) => action)).toEqual(['create', 'status', 'status', 'status', 'status']);
    expect(requests().every(({ target }) => target?.model === 'gpt')).toBe(true);
    expect(new Set(requests().map(({ requestId }) => requestId)).size).toBe(1);
  });

  it('starts nothing from a check, whatever it finds', async () => {
    let state = 'unknown';
    const { fork, requests } = setup((request) => {
      if (request.action === 'create') throw lost();
      return { state };
    });
    await expect(fork({ checkOnly: true, requestId: 'r1' })).rejects.toMatchObject({ code: 'FORK_OUTCOME_UNKNOWN' });
    expect(requests()).toHaveLength(0);
    await expect(fork({ requestId: 'r1' })).rejects.toMatchObject({ requestId: 'r1' });
    state = 'failed';
    await expect(fork({ checkOnly: true, requestId: 'r1' })).rejects.toMatchObject({ code: 'FORK_NOT_CREATED', canHandOff: true });
    expect(requests().filter(({ action }) => action === 'create')).toHaveLength(1);
  });

  it('keeps a request whose first check is refused', async () => {
    for (const code of ['[PRECONDITION_FAILED]', '[MODEL_SELECTION_UNAVAILABLE]']) {
      localStorage.clear();
      const { fork } = setup((request) => {
        throw request.action === 'create' ? lost() : refused(code);
      });
      await expect(fork({ requestId: 'r1', target: TARGET })).rejects.toMatchObject({
        code: 'FORK_OUTCOME_UNKNOWN',
        requestId: 'r1',
      });
      expect(localStorage).toHaveLength(1);
    }
  });

  it('keeps the first request while another model is tried, and asks about it before a new fork', async () => {
    let first: unknown = { state: 'unknown' };
    const { fork, requests } = setup((request) => {
      if (request.target) throw refused('[MODEL_SELECTION_UNAVAILABLE]');
      if (request.action === 'create') throw lost();
      return first;
    });
    await expect(fork({ requestId: 'r1' })).rejects.toMatchObject({ requestId: 'r1' });
    await expect(fork({ requestId: 'r2', target: TARGET })).rejects.toMatchObject({ canHandOff: true });
    await expect(fork({ checkOnly: true, requestId: 'r1' })).rejects.toMatchObject({ requestId: 'r1' });
    first = MADE;
    await expect(fork({ requestId: 'r3' })).resolves.toMatchObject({ sessionId: 'made' });
    // Another tab may still ask about the first one.
    await expect(fork({ checkOnly: true, requestId: 'r1' })).resolves.toMatchObject({ sessionId: 'made' });
    expect(localStorage).toHaveLength(0);
    expect(requests().filter(({ action }) => action === 'create').map(({ requestId }) => requestId)).toEqual(['r1', 'r2']);
  });

  it('finds a second request that finished while the first one is still unknown', async () => {
    let second: unknown = { state: 'unknown' };
    const { fork } = setup((request) => {
      if (request.action === 'create') throw lost();
      return request.target ? second : { state: 'unknown' };
    });
    await expect(fork({ requestId: 'r1' })).rejects.toMatchObject({ requestId: 'r1' });
    await expect(fork({ requestId: 'r2', target: TARGET })).rejects.toMatchObject({ requestId: 'r2' });
    await expect(fork({ requestId: 'r3' })).rejects.toMatchObject({ requestId: 'r2' });
    second = MADE;
    await expect(fork({ requestId: 'r4' })).resolves.toMatchObject({ sessionId: 'made' });
  });

  it('still knows a finished fork whose answer did not reach the tab', async () => {
    const { fork, requests } = setup(() => MADE);
    await fork({ requestId: 'answered' });
    await expect(fork({ checkOnly: true, requestId: 'answered' })).resolves.toMatchObject({ sessionId: 'made' });
    expect(requests()).toHaveLength(1);
  });

  it('asks about the right request, also when the browser could not save it', async () => {
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const { fork } = setup((request) => {
      if (request.action === 'create') throw lost();
      return request.requestId === 'r1' ? { state: 'unknown' } : MADE;
    });
    await expect(fork({ requestId: 'r1' })).rejects.toMatchObject({ requestId: 'r1' });
    await expect(fork({ checkOnly: true, requestId: 'r1' })).rejects.toMatchObject({ requestId: 'r1' });
    const other = await fork({ checkOnly: true, requestId: 'r2' }).catch((error: unknown) => error);
    expect(other).toMatchObject({ code: 'FORK_OUTCOME_UNKNOWN' });
    expect(other).not.toHaveProperty('requestId');
    full.mockRestore();
  });

  it('continues from the message where the first attempt started', async () => {
    let latest = 'a1';
    const { fork, requests } = setup(
      (request) => {
        if (request.target) return MADE;
        throw refused(GONE);
      },
      undefined,
      () => [{ id: latest, clientId: latest, role: 'assistant', content: 'x', createdAt: 1 }],
    );
    const failure = await fork({ messageClientId: undefined }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ messageClientId: 'a1' });
    latest = 'a2';
    await fork({ messageClientId: undefined, fromClientId: 'a1', target: TARGET });
    expect(requests().map(({ messageClientId }) => messageClientId)).toEqual(['a1', 'a1']);
  });

  it('does not take a lost list of messages for a lost fork', async () => {
    const { fork, requests } = setup(() => MADE, undefined, () => {
      throw lost();
    });
    await expect(fork({ messageClientId: undefined })).rejects.toMatchObject({ code: 'FORK_NOT_CREATED' });
    expect(requests()).toHaveLength(0);
  });

  it('starts nothing the old way when the computer does not answer what it can do', async () => {
    let caps: () => unknown = () => {
      throw lost();
    };
    const { fork, requests } = setup(
      () => ({ id: 'legacy' }),
      () => caps(),
    );
    await expect(fork()).rejects.toMatchObject({ code: 'FORK_NOT_CREATED' });
    await expect(fork({ checkOnly: true, requestId: 'r1' })).rejects.toMatchObject({
      code: 'FORK_OUTCOME_UNKNOWN',
      requestId: 'r1',
    });
    expect(requests()).toHaveLength(0);
    caps = () => {
      throw refused('[INVALID_PARAMS]');
    };
    await expect(fork()).resolves.toMatchObject({ sessionId: 'legacy' });
  });
});
