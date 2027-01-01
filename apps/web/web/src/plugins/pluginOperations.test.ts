// @vitest-environment jsdom
import { act, createElement, Fragment } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateAccountStores, invalidateAllAccountStores } from '../scopedStorage';
import {
  answerPluginOperation,
  installKey,
  installPlugin,
  listPluginOperations,
  lookUpPluginOperation,
  uninstallPlugin,
  updatePlugin,
  usePluginOperations,
} from './pluginOperations';
import type { PluginUpdate } from './pluginConsent';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
  lookUpPluginOperation(
    PLACE,
    only().operationId,
    async () => installed && installed.map((id) => ({ id, version: '1.0.0', approvalToken: 'approved:r1' })),
    port,
  );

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

  describe('updating', () => {
    const UPDATE: PluginUpdate = {
      pluginId: 'market-linear',
      releaseId: 'rel-2',
      version: '2.0.0',
      manifestId: 'linear',
      sourceType: 'server',
      source: null,
    };
    const DETAIL = { ...UPDATE, ghostId: 'linear', manifest: { id: 'linear', version: '2.0.0' } };
    const CONSENT = {
      requestId: 'q1',
      origin: 'market',
      runningEngineTurnCount: 2,
      facts: {
        kind: 'update',
        ghostId: 'linear',
        version: '2.0.0',
        previousVersion: '1.0.0',
        added: [{ key: 'notify', kind: 'notify', labelKey: 'notify' }],
        removed: [],
        unchangedCount: 0,
        builtinOauthClientChanged: false,
      },
    };
    const computer = (answers: Partial<Record<string, (input: Record<string, unknown>) => unknown>>) =>
      answerWith(({ actionId, input }) => {
        const answer = answers[actionId];
        if (answer) return answer(input);
        if (actionId === 'management:market-detail') return DETAIL;
        if (actionId === 'management:cancel') return { operationId: input.operationId, phase: 'cancelled' };
        return { operationId: input.operationId, phase: 'confirmation', consent: CONSENT };
      });
    const begin = () => updatePlugin(PLACE, PLUGIN, UPDATE, { port });

    it('installs the release that was shown, and waits for the user when the computer asks', async () => {
      computer({
        'management:answer': (input) => ({ operationId: input.operationId, phase: 'running' }),
      });
      await updatePlugin(PLACE, PLUGIN, UPDATE, { port, pageConsent: true });
      expect(sent('management:begin')[0]![1]).toMatchObject({
        resourceRef: { id: 'linear' },
        input: {
          kind: 'install',
          pluginId: 'market-linear',
          expectedReleaseId: 'rel-2',
          expectedInstalledApproval: 'approved:r1',
          expectedManifest: DETAIL.manifest,
          uiConsentVersion: 1,
        },
      });
      await lookUp();
      expect(only().question).toMatchObject({ requestId: 'q1', runningTasks: 2 });
      expect(sent('management:answer')).toHaveLength(0);

      await answerPluginOperation(PLACE, only(), true, port);
      expect(sent('management:answer')[0]![1]).toMatchObject({
        input: { operationId: only().operationId, requestId: 'q1', confirmed: true, interruptEngineTurns: true },
      });
      // An answer from before the question was settled.
      await lookUp();
      expect(only()).toMatchObject({ phase: 'running', question: undefined });
    });

    it('does not begin with a release other than the one shown', async () => {
      computer({ 'management:market-detail': () => ({ ...DETAIL, releaseId: 'rel-3' }) });
      await begin();
      expect(only()).toMatchObject({ phase: 'failed', code: 'PLUGIN_RELEASE_CHANGED' });
      expect(sent('management:begin')).toHaveLength(0);
    });

    it('takes the update back when the user says no', async () => {
      computer({});
      await begin();
      await answerPluginOperation(PLACE, only(), false, port);
      expect(only().phase).toBe('cancelled');
      expect(sent('management:answer')).toHaveLength(0);
    });

    it('asks again when the reply to a yes says nothing', async () => {
      computer({ 'management:answer': () => null });
      await begin();
      await answerPluginOperation(PLACE, only(), true, port);
      await lookUp();
      expect(only().question?.requestId).toBe('q1');
      expect(sent('management:answer')).toHaveLength(1);
    });

    it('leaves the plugin to another tab that began while the release was looked up', async () => {
      const other = { operationId: 'other-tab', kind: 'uninstall', pluginId: PLUGIN.id, name: 'x', approval: 'a', beganAt: Date.now() };
      computer({
        'management:market-detail': () => {
          localStorage.setItem(`nara_plugin_operations_v1:${PLACE.scope}:${PLACE.runnerId}`, JSON.stringify([other]));
          return DETAIL;
        },
      });
      await begin();
      expect(sent('management:begin')).toHaveLength(0);
      expect(only().operationId).toBe('other-tab');
    });

    it('remembers a no whose answer got lost when the page is loaded again', async () => {
      computer({
        'management:cancel': () => {
          throw lost();
        },
        'management:operation': (input) => ({ operationId: input.operationId, phase: 'cancelled' }),
      });
      await begin();
      await answerPluginOperation(PLACE, only(), false, port);
      const key = localStorage.key(0)!;
      const stored = localStorage.getItem(key)!;
      invalidateAllAccountStores();
      expect(listPluginOperations(PLACE)).toEqual([]);
      localStorage.setItem(key, stored);
      // Takes over what is stored instead of beginning anything.
      await begin();
      await lookUp();
      expect(sent('management:begin')).toHaveLength(1);
      expect(only().phase).toBe('cancelled');
    });

    it('asks again when a yes did not arrive, and never repeats it by itself', async () => {
      computer({
        'management:answer': () => {
          throw lost();
        },
      });
      await begin();
      await answerPluginOperation(PLACE, only(), true, port);
      expect(only().question).toBeUndefined();
      await lookUp();
      expect(only().question?.requestId).toBe('q1');
      expect(sent('management:answer')).toHaveLength(1);
    });

    it('ignores an answer to a question that has been replaced', async () => {
      let requestId = 'q1';
      computer({
        'management:operation': (input) => ({
          operationId: input.operationId,
          phase: 'confirmation',
          consent: { ...CONSENT, requestId },
        }),
      });
      await begin();
      const old = only();
      requestId = 'q2';
      await lookUp();
      await answerPluginOperation(PLACE, old, true, port);
      expect(sent('management:answer')).toHaveLength(0);
      expect(only().question?.requestId).toBe('q2');
    });

    it('withdraws when the question cannot be read', async () => {
      computer({
        'management:begin': (input) => ({
          operationId: input.operationId,
          phase: 'confirmation',
          consent: { ...CONSENT, facts: { ...CONSENT.facts, added: [{ key: 'new' }] } },
        }),
        'management:operation': (input) => ({ operationId: input.operationId, phase: 'cancelled' }),
      });
      await begin();
      expect(sent('management:cancel')).toHaveLength(1);
      await lookUp();
      expect(only()).toMatchObject({ phase: 'failed', code: 'UNSUPPORTED_QUESTION' });
    });

    it('tells from the installed version what became of it when the computer no longer knows', async () => {
      computer({
        'management:begin': (input) => ({ operationId: input.operationId, phase: 'running' }),
        'management:operation': () => {
          throw refusal('NOT_FOUND');
        },
      });
      await begin();
      await lookUp();
      expect(only().phase).toBe('unconfirmed');
      await begin();
      await lookUpPluginOperation(
        PLACE,
        only().operationId,
        async () => [{ id: 'linear', version: '2.0.0', approvalToken: 'approved:r2' }],
        port,
      );
      expect(only().phase).toBe('succeeded');
    });
  });

  describe('installing', () => {
    const ENTRY = {
      name: 'Linear',
      pluginId: 'linear',
      releaseId: 'rel-2',
      version: '2.0.0',
      manifestId: 'linear',
      namespace: 'studio',
      sourceType: 'server' as const,
      source: null,
      iconUrl: 'https://cdn.test/signed',
    };
    const DETAIL = { ...ENTRY, ghostId: 'linear', installState: 'not-installed' };

    it('begins once for the release that was shown, about no installed plugin', async () => {
      answerWith(({ actionId, input }) => {
        if (actionId === 'management:market-detail') return DETAIL;
        if (actionId === 'management:begin') throw lost();
        return { operationId: input.operationId, phase: 'running' };
      });
      await installPlugin(PLACE, ENTRY, { port, pageConsent: true });
      await installPlugin(PLACE, ENTRY, { port, pageConsent: true });
      await lookUp();
      expect(sent('management:begin')).toHaveLength(1);
      const request = sent('management:begin')[0]![1] as Request;
      expect(request.input).toEqual({
        operationId: only().operationId,
        kind: 'install',
        pluginId: 'linear',
        expectedReleaseId: 'rel-2',
        uiConsentVersion: 1,
      });
      for (const [, sentRequest] of port.remoteResourceInvoke.mock.calls) expect(sentRequest).not.toHaveProperty('resourceRef');
      // Nothing that only the page needs is kept, and the installed plugin of that id is not concerned.
      expect(only().update).not.toHaveProperty('iconUrl');
      expect(only().pluginId).toBe(installKey('linear'));
      await uninstallPlugin(PLACE, PLUGIN, port);
      expect(listPluginOperations(PLACE)).toHaveLength(2);
    });

    it.each([
      ['PLUGIN_RELEASE_CHANGED', { releaseId: 'rel-3' }],
      ['PLUGIN_RELEASE_CHANGED', { namespace: 'other' }],
      ['PLUGIN_INSTALL_CHANGED', { installState: 'installed' }],
      ['PLUGIN_INSTALL_CHANGED', { installState: 'conflict' }],
    ])('does not begin when the market says something else by now (%s)', async (code, change) => {
      answerWith(() => ({ ...DETAIL, ...change }));
      await installPlugin(PLACE, ENTRY, { port });
      expect(only()).toMatchObject({ phase: 'failed', code });
      expect(sent('management:begin')).toHaveLength(0);
    });

    it.each([
      [{ installState: 'installed' }, 'succeeded'],
      [{ installState: 'not-installed' }, 'unconfirmed'],
      // The plugin of that name came from somewhere else.
      [{ installState: 'conflict' }, 'unconfirmed'],
      // Somebody else installed another release.
      [{ installState: 'update-available' }, 'unconfirmed'],
      [{ installState: 'installed', releaseId: 'rel-3' }, 'unconfirmed'],
    ])('tells from what is installed what became of it when the computer no longer knows (%o)', async (change, phase) => {
      let details = 0;
      answerWith(({ actionId, input }) => {
        if (actionId === 'management:market-detail') return (details += 1) === 1 ? DETAIL : { ...DETAIL, ...change };
        if (actionId === 'management:operation') throw refusal('NOT_FOUND');
        return { operationId: input.operationId, phase: 'running' };
      });
      await installPlugin(PLACE, ENTRY, { port });
      await lookUp();
      expect(only().phase).toBe(phase);
    });

    it('keeps asking while the market cannot be read, but takes back a question nobody waits for', async () => {
      let reason = '';
      const consent = { requestId: 'q', origin: 'market', facts: { kind: 'install', ghostId: 'linear', version: '2.0.0', permissions: [] } };
      answerWith(({ actionId, input }) => {
        if (actionId === 'management:market-detail' && reason) throw refusal(reason);
        if (actionId === 'management:market-detail') return DETAIL;
        if (actionId === 'management:operation') throw refusal('NOT_FOUND');
        return { operationId: input.operationId, phase: 'confirmation', consent };
      });
      await installPlugin(PLACE, ENTRY, { port });
      expect(only().question).toBeDefined();
      reason = 'PRECONDITION_FAILED';
      await lookUp();
      expect(only()).toMatchObject({ phase: 'running', question: undefined });
      // It never will.
      reason = 'UNSUPPORTED_CAPABILITY';
      await lookUp();
      expect(only().phase).toBe('unconfirmed');
    });
  });

  it('notifies usePluginOperations subscribers when account stores are invalidated', async () => {
    answerWith(({ input }) => ({ operationId: input.operationId, phase: 'running' }));
    const otherPlace = { scope: 'global:user-2:web-1', runnerId: 'mac' };
    await uninstallPlugin(PLACE, PLUGIN, port);
    await uninstallPlugin(otherPlace, PLUGIN, port);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    function Probe({ scope }: { scope: string }) {
      const operationOf = usePluginOperations({
        scope,
        runnerIds: ['mac'],
        readInstalled: async () => null,
        onEnded: () => undefined,
      });
      return createElement('span', { 'data-scope': scope }, operationOf('mac', PLUGIN.id)?.phase ?? 'none');
    }

    try {
      act(() => {
        root.render(
          createElement(
            Fragment,
            null,
            createElement(Probe, { scope: PLACE.scope }),
            createElement(Probe, { scope: otherPlace.scope }),
          ),
        );
      });
      expect(container.querySelector(`[data-scope="${PLACE.scope}"]`)?.textContent).toBe('running');
      expect(container.querySelector(`[data-scope="${otherPlace.scope}"]`)?.textContent).toBe('running');

      act(() => {
        invalidateAccountStores(PLACE.scope);
      });
      expect(container.querySelector(`[data-scope="${PLACE.scope}"]`)?.textContent).toBe('none');
      expect(container.querySelector(`[data-scope="${otherPlace.scope}"]`)?.textContent).toBe('running');

      act(() => {
        invalidateAllAccountStores();
      });
      expect(container.querySelector(`[data-scope="${otherPlace.scope}"]`)?.textContent).toBe('none');
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
