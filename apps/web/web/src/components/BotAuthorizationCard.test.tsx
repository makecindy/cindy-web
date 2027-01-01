// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';

import { api } from '../api';
import { createDemoPluginOauthHost } from '../dev/demoPluginOauth';
import type { DemoThreadRecord } from '../dev/demoSeed';
import { I18nProvider } from '../i18n';
import { clearAllInteractionDrafts } from '../interactionQuestionModel';
import { INTERACTION_NOT_ACCEPTED_ERROR_CODE } from '../runtimeErrorCodes';
import type { RawMessage } from '../types';
import { AuthorizationCardHostContext } from './BotAuthorizationCard';
import { SystemCardRow } from './SystemCardRow';

vi.mock('../api', () => ({
  api: { resolveInteraction: vi.fn(), pluginOauthRequest: vi.fn() },
}));

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const AUTH = { deviceId: 'web-1', region: 'global' as const, userId: 'user-1' };
const FALLBACK = 'GitHub · Pending';
const OAUTH_STEP = {
  id: 'account',
  groupId: 'github',
  groupMode: 'any_of',
  title: 'GitHub account',
  description: 'Sign in with a code.',
  phase: 'pending',
  action: { id: 'oauth_connect:github', kind: 'oauth_connect' },
};
const KEY_STEP = {
  id: 'key',
  groupId: 'key',
  groupMode: 'any_of',
  title: 'Access token',
  description: 'Paste a token.',
  phase: 'pending',
  action: {
    id: 'inline_form:key',
    kind: 'inline_form',
    form: { fields: [{ id: 'key', type: 'secret', label: 'Token', required: true, maxLength: 64 }] },
  },
};

function authorization(snapshot: Record<string, unknown> = {}, card: Record<string, unknown> = {}) {
  return {
    v: 1,
    sessionId: 's-1',
    target: { kind: 'plugin', id: 'github' },
    createdAt: 1,
    ...card,
    snapshot: {
      kind: 'plugin_setup',
      requestId: 'auth-1',
      revision: 3,
      remoteOauth: true,
      ghost: { id: 'github', name: 'GitHub' },
      steps: [OAUTH_STEP],
      ...snapshot,
    },
  };
}

const refusal = () =>
  Object.assign(new Error('refused'), { code: INTERACTION_NOT_ACCEPTED_ERROR_CODE });

describe('account connection request in the transcript', () => {
  let container: HTMLDivElement;
  let root: Root;
  const resolveInteraction = vi.mocked(api.resolveInteraction);

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    resolveInteraction.mockReset().mockResolvedValue({ ok: true });
    vi.mocked(api.pluginOauthRequest).mockReset();
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearAllInteractionDrafts();
    vi.restoreAllMocks();
  });

  const text = () => container.textContent ?? '';
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((el) => el.textContent?.includes(label));
  const click = (label: string) => act(async () => button(label)!.click());

  async function show(
    data: Record<string, unknown>,
    { executorId = 'dev-1', online = true, sessionId = 's-1' } = {},
  ) {
    await act(async () =>
      root.render(
        <I18nProvider>
          <AuthorizationCardHostContext.Provider
            value={{ authIdentity: AUTH, active: true, onOpenRemoteDesktop: () => undefined }}
          >
            <SystemCardRow
              itemKey="auth"
              card={{ cardType: 'bot-authorization', data, fallbackText: FALLBACK }}
              executorId={executorId}
              executorOnline={online}
              sessionId={sessionId}
            />
          </AuthorizationCardHostContext.Provider>
        </I18nProvider>,
      ),
    );
  }

  it('connects the account over the plugin authorization channel and settles on the pushed result', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    let message: RawMessage = {
      role: 'assistant',
      content: FALLBACK,
      agentMeta: { botAuthorization: authorization() },
    };
    const host = createDemoPluginOauthHost({
      records: new Map([
        [
          's-1',
          {
            thread: { sessionId: 's-1', executorId: 'dev-1' },
            messages: [message],
            pendingInteractions: [],
          } as unknown as DemoThreadRecord,
        ],
      ]),
      peerDeviceId: AUTH.deviceId,
      userId: AUTH.userId,
      region: () => AUTH.region,
      pushRemote: (_device, _channel, payload) => {
        message = (payload as { message: RawMessage }).message;
      },
    });
    vi.mocked(api.pluginOauthRequest).mockImplementation(async (device, raw) =>
      host.handle(device, raw),
    );
    const showLatest = () =>
      show(message.agentMeta!.botAuthorization as Record<string, unknown>);

    await showLatest();
    await click('Connect account');
    await vi.waitFor(() => expect(text()).toContain('NARA-8421'));
    await click('Open authorization page');
    await vi.waitFor(
      async () => {
        await showLatest();
        expect(text()).toContain('Completed');
      },
      { timeout: 5_000 },
    );
    expect(container.querySelector('button')).toBeNull();
    expect(resolveInteraction).not.toHaveBeenCalled();
    host.dispose();
  });

  it('drops the sign-in code once the computer reports that attempt failed', async () => {
    const host = createDemoPluginOauthHost({
      records: new Map([
        [
          's-1',
          {
            thread: { sessionId: 's-1', executorId: 'dev-1' },
            messages: [
              { role: 'assistant', content: '', agentMeta: { botAuthorization: authorization() } },
            ],
            pendingInteractions: [],
          } as unknown as DemoThreadRecord,
        ],
      ]),
      peerDeviceId: AUTH.deviceId,
      userId: AUTH.userId,
      region: () => AUTH.region,
      pushRemote: () => undefined,
    });
    vi.mocked(api.pluginOauthRequest).mockImplementation(async (device, raw) =>
      host.handle(device, raw),
    );
    await show(authorization());
    await click('Connect account');
    await vi.waitFor(() => expect(text()).toContain('NARA-8421'));

    await show(authorization({ revision: 4, steps: [{ ...OAUTH_STEP, phase: 'waiting_external' }] }));
    expect(text()).toContain('NARA-8421');
    await show(
      authorization({
        revision: 5,
        steps: [{ ...OAUTH_STEP, phase: 'failed', errorCode: 'TIMEOUT' }],
      }),
    );
    expect(text()).not.toContain('NARA-8421');
    expect(button('Retry')?.disabled).toBe(false);
    host.dispose();
  });

  it('sends accounts and keys the computer will not take remotely to the computer', async () => {
    await show(
      authorization(
        { ghost: { id: 'grok', name: 'Grok' } },
        { target: { kind: 'host', id: 'grok' } },
      ),
    );
    expect(button('Connect account')).toBeUndefined();
    expect(text()).toContain('Finish this step on your computer.');
    expect(button('Open Desktop')).toBeDefined();

    await show(authorization({ steps: [KEY_STEP], remoteSecret: true }));
    expect(container.querySelector('input')).toBeNull();
    expect(text()).toContain('Finish this step on your computer.');
  });

  it('cancels the shown revision and leaves the outcome to the computer', async () => {
    await show(authorization());
    await click('Cancel request');
    expect(resolveInteraction).toHaveBeenCalledExactlyOnceWith(
      'dev-1',
      'auth-1',
      { kind: 'plugin_setup', action: 'cancel', expectedRevision: 3 },
      { requireAccepted: true },
    );
    expect(text()).toContain('Pending');

    const cancelled = { ...OAUTH_STEP, phase: 'cancelled', action: undefined };
    await show(authorization({ revision: 4, terminal: true, steps: [cancelled] }));
    expect(text()).toContain('Cancelled');
    expect(container.querySelector('button')).toBeNull();
  });

  it('shows a refused cancel until the computer sends a newer revision', async () => {
    resolveInteraction.mockRejectedValueOnce(refusal());
    await show(authorization());
    await click('Cancel request');
    expect(container.querySelector('[role="alert"]')).not.toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    await show(authorization());
    expect(container.querySelector('[role="alert"]')).not.toBeNull();

    await show(authorization({ revision: 4 }));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await click('Cancel request');
    expect(resolveInteraction.mock.lastCall?.[2]).toMatchObject({ expectedRevision: 4 });
  });

  it('still reports a failed cancel when the open request moved on meanwhile', async () => {
    let refuse!: (err: Error) => void;
    resolveInteraction.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    await show(authorization());
    await click('Cancel request');
    await show(authorization({ revision: 4 }));
    expect(button('Cancel request')?.disabled).toBe(true);
    await act(async () => refuse(refusal()));
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(button('Cancel request')?.disabled).toBe(false);
  });

  it('does not put a late refusal on a card that finished meanwhile', async () => {
    let refuse!: (err: Error) => void;
    resolveInteraction.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    await show(authorization());
    await click('Cancel request');
    expect(button('Cancel request')?.disabled).toBe(true);

    await show(
      authorization({ revision: 4, terminal: true, steps: [{ ...OAUTH_STEP, phase: 'satisfied' }] }),
    );
    await act(async () => refuse(refusal()));
    expect(text()).toContain('Completed');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('drops a failed connection attempt from the card once the account is connected elsewhere', async () => {
    vi.mocked(api.pluginOauthRequest).mockRejectedValue(new Error('closed'));
    await show(authorization());
    await click('Connect account');
    await vi.waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toContain('did not complete'),
    );
    await show(
      authorization({ revision: 4, terminal: true, steps: [{ ...OAUTH_STEP, phase: 'satisfied' }] }),
    );
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('does not hold back an app update while the computer waits for the account', async () => {
    await show(authorization({ steps: [{ ...OAUTH_STEP, phase: 'waiting_external' }] }));
    expect(container.querySelector('[data-composer-busy="true"]')).toBeNull();
  });

  it('cannot connect while the computer is offline', async () => {
    await show(authorization(), { online: false });
    expect(button('Connect account')?.disabled).toBe(true);
  });

  it('gives guests of a shared task no controls', async () => {
    const executorId = sharedTaskHostPeer('11111111-1111-4111-8111-111111111111', 'dev-1');
    await show(authorization(), { executorId });
    expect(text()).toContain('GitHub account');
    expect(text()).toContain('Only the session owner can interact with this card.');
    expect(container.querySelector('button')).toBeNull();
  });

  it('keeps cards it cannot act on readable', async () => {
    for (const [data, sessionId] of [
      [authorization(), 's-copied'],
      [{ ...authorization(), v: 2 }, 's-1'],
      [authorization({ steps: [] }), 's-1'],
    ] as const) {
      await show(data, { sessionId });
      expect(text()).toContain(FALLBACK);
      expect(container.querySelector('button')).toBeNull();
    }
  });
});
