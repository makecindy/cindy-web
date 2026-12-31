// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n';
import type { CreatedShareLink, OwnedShare, ShareChange } from '../providerShare';
import { OwnedProviderShares } from './OwnedProviderShares';

const mocks = vi.hoisted(() => ({
  owned: vi.fn<(deviceId: string) => Promise<OwnedShare[] | null>>(),
  create: vi.fn<(deviceId: string, providerId: string) => Promise<CreatedShareLink | 'update' | null>>(),
  change: vi.fn<(deviceId: string, change: ShareChange) => Promise<boolean>>(),
  meta: null as { providers: unknown[] } | null,
}));
vi.mock('../api', () => ({
  api: {
    getOwnedProviderShares: mocks.owned,
    createProviderShareLink: mocks.create,
    changeProviderShare: mocks.change,
    getDeviceConfigSnapshot: () => ({ coreReady: mocks.meta !== null }),
  },
}));
vi.mock('../useRunnerModelCatalog', () => ({
  useRunnerModelCatalog: () => ({ runnerMeta: mocks.meta, loading: false }),
}));

const ID = 'a'.repeat(64);
const provider = (id: string, name: string, fields: object = {}) => ({
  id,
  name,
  connected: true,
  remoteInvocationEnabled: true,
  models: {},
  agents: [],
  ...fields,
});
const claude = (fields: Partial<OwnedShare> = {}): OwnedShare => ({
  shareId: 's1',
  provider: 'Claude',
  people: 0,
  links: [{ linkId: ID, createdAtMs: Date.now(), expiresAtMs: Date.now() + 5 * 60 * 60_000 }],
  ...fields,
});
const refused = (message: string) =>
  Object.assign(new Error(`[IPC_ERROR] ${message}`), { code: 'IPC_ERROR', deviceAnswered: true });
const lost = () => Object.assign(new Error('Request timed out'), { code: 'INVOKE_TIMEOUT', inFlight: true });

describe('OwnedProviderShares', () => {
  let container: HTMLElement;
  let root: Root;
  let account = 0;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    mocks.owned.mockReset().mockResolvedValue([claude()]);
    mocks.create.mockReset();
    mocks.change.mockReset().mockResolvedValue(true);
    mocks.meta = { providers: [provider('anthropic', 'Claude'), provider('openai', 'OpenAI')] };
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    account += 1;
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  const show = () =>
    act(async () =>
      root.render(
        <I18nProvider>
          <OwnedProviderShares accountScope={`account-${account}`} computer={{ deviceId: 'studio', name: 'Studio' }} />
        </I18nProvider>,
      ),
    );
  const text = () => container.textContent ?? '';
  const alert = () => container.querySelector('[role="alert"]')?.textContent ?? '';
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find(
      (item) => item.textContent === label || item.getAttribute('aria-label') === label,
    );
  const click = (label: string) => act(async () => button(label)!.click());
  const createFor = async (name: string) => {
    await click('Create share link on Studio');
    await click(name);
    await click('Create Share Link');
  };

  it('makes a link only after the provider and computer were confirmed', async () => {
    mocks.create.mockResolvedValue({ link: 'https://share.example/x#1', linkId: ID, expiresAtMs: Date.now() + 60_000 });
    await show();
    await click('Create share link on Studio');
    await click('OpenAI');
    expect(text()).toContain('Share OpenAI on Studio');
    expect(mocks.create).not.toHaveBeenCalled();
    await click('Create Share Link');
    expect(mocks.create.mock.calls).toEqual([['studio', 'openai']]);
    expect(container.querySelector('input')!.value).toBe('https://share.example/x#1');
  });

  it('puts the link away once somebody has used it', async () => {
    vi.useFakeTimers();
    mocks.owned.mockResolvedValue([]);
    mocks.create.mockResolvedValue({ link: 'https://share.example/x#1', linkId: ID, expiresAtMs: Date.now() + 60_000 });
    await show();
    await createFor('Claude');
    // The computer may need a moment to list it.
    expect(container.querySelector('input')).not.toBeNull();
    mocks.owned.mockResolvedValue([claude({ people: 1, links: [] })]);
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_000)));
    expect(container.querySelector('input')).toBeNull();
    expect(text()).toContain('Shared with 1 person');
  });

  it.each([
    { identity: 'new@acme.dev', accountKey: 'k2' },
    { identity: 'old@acme.dev', accountKey: 'k2' },
  ])('asks again when the account behind the provider changes before the click: %o', async (account) => {
    const as = (openAiAccount: object) => provider('openai', 'OpenAI', { openAiAccount });
    mocks.meta = { providers: [as({ identity: 'old@acme.dev', accountKey: 'k1' })] };
    await show();
    await click('Create share link on Studio');
    await click('OpenAI · old@acme.dev');
    expect(button('Create Share Link')!.disabled).toBe(false);
    mocks.meta = { providers: [as(account)] };
    await show();
    expect(button('Create Share Link')).toBeUndefined();
    expect(button(`OpenAI · ${account.identity}`)).toBeDefined();
  });

  it('withdraws the offer when the computer turns out not to manage links', async () => {
    vi.useFakeTimers();
    await show();
    await click('Create share link on Studio');
    await click('OpenAI');
    mocks.owned.mockResolvedValue([claude({ links: null })]);
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_000)));
    expect(button('Create Share Link')).toBeUndefined();
    expect(button('OpenAI')).toBeUndefined();
  });

  it('does not blame the providers when they could not be read', async () => {
    mocks.meta = null;
    await show();
    await click('Create share link on Studio');
    expect(text()).toContain('Couldn’t load sharing details');
  });

  it('offers no provider that other people could not use', async () => {
    mocks.meta = {
      providers: [
        provider('off', 'Off', { remoteInvocationEnabled: false }),
        provider('out', 'Out', { connected: false }),
        provider('pool', 'Pool', { subscriptionPoolAlias: true }),
        provider('acp-plugin:x:y', 'Plugin'),
      ],
    };
    await show();
    await click('Create share link on Studio');
    expect(text()).toContain('No provider on Studio can be shared now');
    for (const name of ['Off', 'Out', 'Pool', 'Plugin']) expect(button(name)).toBeUndefined();
  });

  it('does not make a second link when the answer got lost, but shows the first', async () => {
    vi.useFakeTimers();
    mocks.owned.mockResolvedValue([]);
    mocks.create.mockRejectedValue(lost());
    await show();
    expect(button('Revoke')).toBeUndefined();
    await createFor('Claude');
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(alert()).toContain('Studio gave no clear answer');
    // Nor can the user, until the computer had the time to list it.
    expect(button('Create share link on Studio')).toBeUndefined();
    await act(async () => root.render(null));
    await show();
    expect(button('Create share link on Studio')).toBeUndefined();
    mocks.owned.mockResolvedValue([claude()]);
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_000)));
    expect(button('Revoke')).toBeDefined();
    expect(button('Create share link on Studio')).toBeDefined();
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it('makes no links where they could not be revoked', async () => {
    mocks.owned.mockResolvedValue([claude({ people: 1, links: null })]);
    await show();
    expect(text()).toContain('Shared with 1 person');
    expect(text()).toContain('Update Cindy on Studio');
    expect(button('Create share link on Studio')).toBeUndefined();
  });

  it('offers no more links once the computer made one that has no id', async () => {
    mocks.create.mockResolvedValue('update');
    await show();
    await createFor('Claude');
    expect(text()).toContain('Update Cindy on Studio');
    expect(button('Create share link on Studio')).toBeUndefined();
  });

  it('does not call it failed when the link may exist', async () => {
    mocks.create.mockRejectedValue(refused('[INTERNAL] provider group request failed'));
    await show();
    await createFor('Claude');
    expect(alert()).toContain('Studio gave no clear answer');
    expect(button('Create share link on Studio')).toBeUndefined();
  });

  it('says why the computer refused', async () => {
    mocks.create.mockRejectedValue(refused('[PRECONDITION_FAILED] Remote invocation is off for this provider'));
    await show();
    await createFor('Claude');
    expect(alert()).toContain('This provider can’t be shared now');
  });

  it('revokes after a second click and reads the list again', async () => {
    await show();
    await click('Revoke');
    expect(mocks.change).not.toHaveBeenCalled();
    mocks.owned.mockResolvedValue([]);
    await click('Revoke');
    expect(mocks.change.mock.calls).toEqual([['studio', { action: 'revoke-link', linkId: ID }]]);
    expect(text()).not.toContain('Claude');
    expect(alert()).toBe('');
  });

  it('does not list a revoked link again when reading the list fails', async () => {
    await show();
    mocks.owned.mockRejectedValue(refused('[UNAVAILABLE] provider groups are not ready yet'));
    await click('Revoke');
    await click('Revoke');
    expect(button('Revoke')).toBeUndefined();
    expect(text()).toContain('Couldn’t load sharing details');
  });

  it.each([
    ['[INTERNAL] provider group request failed', 'That didn’t go through'],
    ['[NOT_FOUND] no local IPC handler for provider-group:remote', 'Update Cindy on Studio'],
  ])('keeps a link that could not be revoked: %s', async (message, shown) => {
    mocks.change.mockRejectedValue(refused(message));
    await show();
    await click('Revoke');
    await click('Revoke');
    expect(alert()).toContain(shown);
    expect(button('Revoke')).toBeDefined();
  });

  it('asks for an update, or stays away where there is nothing to share', async () => {
    mocks.owned.mockRejectedValue(refused('[INVALID_PARAMS] Unknown command'));
    await show();
    expect(text()).toContain('Update Cindy on Studio');
    expect(button('Create share link on Studio')).toBeUndefined();

    await act(async () => root.render(null));
    mocks.owned.mockRejectedValue(refused('[PERMISSION_DENIED] Share management is not available'));
    await show();
    expect(text()).toBe('');
  });
});
