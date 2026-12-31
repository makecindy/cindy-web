// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateAllAccountStores } from '../scopedStorage';
import { listPluginOperations, lookUpPluginOperation, uninstallPlugin } from './pluginOperations';

vi.mock('../api', () => ({ api: {} }));

const PLACE = { scope: 'global:user-1:web-1', runnerId: 'mac' };
const PLUGIN = { id: 'linear', name: 'Linear', approvalToken: 'approved:r1' };
const refusal = (code: string) =>
  Object.assign(new Error(`[IPC_ERROR] [${code}] refused`), { code: 'IPC_ERROR', deviceAnswered: true });
const lost = () => Object.assign(new Error('RPC timed out'), { code: 'RPC_TIMEOUT', uncertainDelivery: true });

type Request = { actionId: string; input: Record<string, unknown> };
const port = { remoteResourceInvoke: vi.fn() };
const answerWith = (answer: (request: Request) => unknown) =>
  port.remoteResourceInvoke.mockImplementation(async (_device: string, request: Request) => ({
    effects: [],
    result: answer(request),
  }));
const sent = (actionId: string) =>
  port.remoteResourceInvoke.mock.calls.filter(([, request]) => (request as Request).actionId === actionId);
const only = () => listPluginOperations(PLACE)[0]!;
const lookUp = (installed: string[] | null = ['linear']) =>
  lookUpPluginOperation(PLACE, only().operationId, async () => installed, port);

describe('plugin operations', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    port.remoteResourceInvoke.mockReset();
  });
  afterEach(() => {
    invalidateAllAccountStores();
    vi.useRealTimers();
  });

  it('learns the outcome of a request whose answer got lost, without sending it again', async () => {
    answerWith(({ actionId, input }) => {
      if (actionId === 'management:begin') throw lost();
      return { operationId: input.operationId, phase: 'succeeded' };
    });
    await uninstallPlugin(PLACE, PLUGIN, port);
    expect(only().phase).toBe('running');
    await uninstallPlugin(PLACE, PLUGIN, port);
    await lookUp();
    expect(only().phase).toBe('succeeded');
    expect(sent('management:begin')).toHaveLength(1);
    expect(sent('management:begin')[0]![1]).toMatchObject({
      resourceRef: { id: 'linear' },
      input: { kind: 'uninstall', expectedInstalledApproval: 'approved:r1' },
    });
  });

  it.each(['NOT_FOUND', 'UNSUPPORTED_CAPABILITY', 'INVALID_PARAMS'])('claims nothing about a request that may not have arrived (%s)', async (code) => {
    answerWith(({ actionId }) => {
      throw actionId === 'management:begin' ? lost() : refusal(code);
    });
    await uninstallPlugin(PLACE, PLUGIN, port);
    await lookUp();
    expect(only().phase).toBe('running');
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await lookUp(null);
    expect(only().phase).toBe('running');
    await lookUp();
    expect(only().phase).toBe('unconfirmed');
    expect(sent('management:begin')).toHaveLength(1);
  });

  it.each([null, { operationId: 'someone-else', phase: 'running' }, 'phase'])(
    'does not follow answers for ever that say nothing (%j)',
    async (told) => {
      answerWith(({ input }) => (told === 'phase' ? { operationId: input.operationId, phase: 'new' } : told));
      await uninstallPlugin(PLACE, PLUGIN, port);
      await lookUp();
      expect(only().phase).toBe('running');
      vi.setSystemTime(Date.now() + 5 * 60_000);
      await lookUp();
      expect(only().phase).toBe('unconfirmed');
      expect(sent('management:begin')).toHaveLength(1);
    },
  );

  it('goes by what is installed once the computer has dropped the outcome', async () => {
    answerWith(({ actionId, input }) => {
      if (actionId === 'management:begin') return { operationId: input.operationId, phase: 'running' };
      throw refusal('NOT_FOUND');
    });
    await uninstallPlugin(PLACE, PLUGIN, port);
    await lookUp(['github']);
    expect(only().phase).toBe('succeeded');
  });

  it('reports why a computer refused, but only when it did not begin after all', async () => {
    let begun = true;
    answerWith(({ actionId, input }) => {
      if (actionId === 'management:begin') throw refusal('UNSUPPORTED_CAPABILITY');
      if (!begun) throw refusal('UNSUPPORTED_CAPABILITY');
      return { operationId: input.operationId, phase: 'running' };
    });
    await uninstallPlugin(PLACE, PLUGIN, port);
    await lookUp();
    expect(only().phase).toBe('running');

    invalidateAllAccountStores();
    begun = false;
    await uninstallPlugin(PLACE, PLUGIN, port);
    await lookUp();
    expect(only()).toMatchObject({ phase: 'failed', code: 'UNSUPPORTED_CAPABILITY' });
  });

  it('fails at once when the request never left, and can then be tried again', async () => {
    answerWith(() => {
      throw Object.assign(new Error('offline'), { code: 'DEVICE_OFFLINE', uncertainDelivery: false });
    });
    await uninstallPlugin(PLACE, PLUGIN, port);
    expect(only()).toMatchObject({ phase: 'failed', code: 'DEVICE_OFFLINE' });
    answerWith(({ input }) => ({ operationId: input.operationId, phase: 'succeeded' }));
    await uninstallPlugin(PLACE, PLUGIN, port);
    expect(only().phase).toBe('succeeded');
  });

  it('ignores the outcome of another operation, and keeps computers and accounts apart', async () => {
    answerWith(() => ({ operationId: 'someone-else', phase: 'succeeded' }));
    await uninstallPlugin(PLACE, PLUGIN, port);
    expect(only().phase).toBe('running');
    expect(listPluginOperations({ ...PLACE, runnerId: 'linux' })).toEqual([]);
    expect(listPluginOperations({ ...PLACE, scope: 'global:user-2:web-1' })).toEqual([]);
  });

  it('withdraws an operation that asks something nobody can see', async () => {
    answerWith(({ actionId, input }) =>
      actionId === 'management:cancel'
        ? { operationId: input.operationId, phase: 'cancelled', errorCode: 'MUTATION_CANCELLED' }
        : { operationId: input.operationId, phase: 'confirmation', consent: { requestId: 'q1' } },
    );
    await uninstallPlugin(PLACE, PLUGIN, port);
    expect(sent('management:cancel')).toHaveLength(1);
    expect(sent('management:answer')).toHaveLength(0);
  });
});
