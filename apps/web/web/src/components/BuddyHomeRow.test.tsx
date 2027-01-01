// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../net/buddySettings', async () => ({
  ...(await vi.importActual<typeof import('../net/buddySettings')>('../net/buddySettings')),
  loadBuddySettings: vi.fn(),
  runBuddyLifecycle: vi.fn(),
}));

vi.mock('../useRunnerModelCatalog', () => ({
  useRunnerModelCatalog: () => ({
    catalog: {
      primaryItems: [],
      otherItems: [],
      allItems: [],
      hasPrimarySplit: false,
      availableAgents: [],
    },
    runnerMeta: null,
    loading: false,
  }),
}));

vi.mock('../api', async () => {
  const actual = await vi.importActual<typeof import('../api')>('../api');
  return {
    ...actual,
    api: {
      readBuddyHomeVersion: vi.fn(),
      listBuddyHomeTargets: vi.fn(),
      handOverBuddy: vi.fn(),
      remoteResourceGet: vi.fn(),
    },
  };
});

import { api } from '../api';
import { I18nProvider } from '../i18n';
import {
  BUDDY_ARRIVAL_POLL_MS,
  BUDDY_ARRIVAL_TIMEOUT_MS,
  findBuddyMove,
  settleBuddyMove,
} from '../net/buddyHome';
import {
  loadBuddySettings,
  runBuddyLifecycle,
  type BuddySettingsSnapshot,
} from '../net/buddySettings';
import type { BuddyProfile, RunnerDevice } from '../types';
import { BuddySettingsModal, type BuddySettingsModalProps } from './BuddySettingsModal';

const runner = (deviceId: string, name: string): RunnerDevice => ({
  deviceId,
  name,
  online: true,
  remoteControlEnabled: true,
  busy: false,
  platform: 'darwin',
  appVersion: '0.19.4',
  lastSeenAt: 1000,
  transport: 'agent-net',
  path: 'p2p-direct',
  rttMs: 12,
  linked: true,
  isSelf: false,
});

const buddyOn = (executorId: string, overrides: Partial<BuddyProfile> = {}): BuddyProfile => ({
  id: `${executorId}::bot-clara`,
  botId: 'bot-clara',
  executorId,
  executorName: executorId,
  executorOnline: true,
  name: 'Clara',
  description: '',
  avatar: null,
  avatarColor: null,
  status: 'active',
  canonicalSessionId: 'sess-clara',
  canonicalThreadId: `${executorId}::sess-clara`,
  sessionIds: ['sess-clara'],
  lastActivityAt: 1000,
  running: false,
  needsYou: false,
  ...overrides,
});

const snapshot = (status: 'active' | 'paused' | null = 'active'): BuddySettingsSnapshot => ({
  profile: {
    id: 'bot-clara',
    name: 'Clara',
    description: '',
    identitySource: '',
    userContextSource: '',
    avatar: '',
    avatarColor: '',
    status,
    currentVersion: 1,
    followsDefaultModel: true,
    modelRoute: null,
    memoryEnabled: true,
    permissions: 'ask',
  },
  defaultModelRoute: null,
  capabilities: {
    mode: 'structured',
    canEditProfile: true,
    canChooseAvatar: true,
    canEditAvatarPreset: true,
    canEditModel: true,
    canEditMemory: true,
    canManageMemories: true,
    canEditPermissions: true,
    canRestart: true,
    canResume: status === 'paused',
    canDelete: true,
    canKeepLocalProjectOnDelete: true,
    ops: new Set(),
  },
});

const HOME = 'home::bot-clara';

describe('moving a buddy to another computer', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onBuddyMoved = vi.fn();
  const onBuddyUpdated = vi.fn();
  const onToast = vi.fn();

  const render = async (props: Partial<BuddySettingsModalProps> = {}) => {
    await act(async () => {
      root.render(
        <I18nProvider>
          <BuddySettingsModal
            buddy={buddyOn('home')}
            buddyId={HOME}
            section="lifecycle"
            runners={[runner('home', 'Studio'), runner('next', 'Laptop')]}
            onSectionChange={vi.fn()}
            onDeviceChange={vi.fn()}
            onBuddyUpdated={onBuddyUpdated}
            onBuddyMoved={onBuddyMoved}
            onBuddyDeleted={vi.fn()}
            onToast={onToast}
            onClose={vi.fn()}
            {...props}
          />
        </I18nProvider>,
      );
    });
  };

  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((el) => el.textContent?.trim().startsWith(label));
  const click = async (label: string) => {
    const el = button(label);
    if (!el) throw new Error(`No button “${label}” in: ${container.textContent}`);
    await act(async () => el.click());
  };
  const chooseLaptop = async () => {
    await click('Change');
    await click('Laptop');
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    HTMLElement.prototype.scrollTo = vi.fn();
    vi.clearAllMocks();
    vi.mocked(loadBuddySettings).mockResolvedValue(snapshot());
    vi.mocked(api.readBuddyHomeVersion).mockResolvedValue(5);
    vi.mocked(api.listBuddyHomeTargets).mockResolvedValue([
      { deviceId: 'next', name: 'reported', online: true },
    ]);
    vi.mocked(api.handOverBuddy).mockResolvedValue({ ok: true });
    vi.mocked(api.remoteResourceGet).mockRejectedValue(new Error('[NOT_FOUND] gone'));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    for (const botId of ['bot-clara', 'cindy-default']) {
      const move = findBuddyMove('home', botId);
      if (move) settleBuddyMove(move, false);
    }
    vi.useRealTimers();
  });

  it('asks before moving, then follows the buddy to its new computer', async () => {
    await render();
    await chooseLaptop();
    expect(container.textContent).toContain('Run Clara on “Laptop”?');
    expect(api.handOverBuddy).not.toHaveBeenCalled();

    vi.useFakeTimers();
    await click('Move to “Laptop”');
    expect(api.handOverBuddy).toHaveBeenCalledWith('home', 'bot-clara', 'next', undefined);
    expect(onToast).toHaveBeenCalledWith('Clara now runs on “Laptop”');
    expect(container.textContent).toContain('Getting ready on “Laptop”');
    expect(button('Delete buddy')?.disabled ?? button('Delete')?.disabled).toBe(true);

    onBuddyUpdated.mockClear();
    await act(async () => vi.advanceTimersByTime(BUDDY_ARRIVAL_POLL_MS));
    expect(onBuddyUpdated).toHaveBeenCalledTimes(1);
    expect(onBuddyUpdated).toHaveBeenCalledWith(['home', 'next']);

    // In between, neither computer lists it.
    await render({ buddy: null });
    expect(container.textContent).toContain('Getting ready on “Laptop”');
    expect(onBuddyMoved).not.toHaveBeenCalled();

    const arrived = buddyOn('next');
    await render({ buddy: arrived });
    expect(onBuddyMoved).toHaveBeenCalledTimes(1);
    expect(onBuddyMoved).toHaveBeenCalledWith(arrived, 'next');
  });

  it('keeps showing progress for Cindy while no computer lists it', async () => {
    const cindy = buddyOn('home', { id: 'buddy:cindy', name: 'Cindy' });
    const route = { buddyId: 'buddy:cindy', deviceId: 'home' };
    await render({ buddy: cindy, ...route });
    await chooseLaptop();
    await click('Move to “Laptop”');
    await render({ buddy: null, ...route });
    expect(container.textContent).toContain('Getting ready on “Laptop”');

    // The same Cindy opened by the address of one computer's bot.
    await render({ buddy: null, buddyId: HOME, deviceId: undefined });
    expect(container.textContent).toContain('Getting ready on “Laptop”');

    await render({ buddy: buddyOn('next', { id: 'buddy:cindy', name: 'Cindy' }), ...route });
    expect(onBuddyMoved).toHaveBeenCalledWith(expect.objectContaining({ id: 'buddy:cindy' }), 'next');
  });

  it('does not offer Cindy a computer that already has a different one', async () => {
    await render({
      buddy: buddyOn('home', {
        id: 'buddy:cindy',
        memberKeys: [
          { executorId: 'home', botId: 'bot-clara' },
          { executorId: 'next', botId: 'other-cindy' },
        ],
      }),
      buddyId: 'buddy:cindy',
      deviceId: 'home',
    });
    await click('Change');
    expect(button('Laptop')?.disabled).toBe(true);
    expect(container.textContent).toContain('Already has its own Cindy');
  });

  it('follows the Cindy picked on another computer than the one in the address', async () => {
    const cindy = buddyOn('home', {
      id: 'buddy:cindy',
      memberKeys: [
        { executorId: 'home', botId: 'cindy-default' },
        { executorId: 'other', botId: 'other-cindy' },
      ],
    });
    const route = { buddyId: 'other::other-cindy', deviceId: 'home' };
    await render({ buddy: cindy, ...route });
    await chooseLaptop();
    await click('Move to “Laptop”');
    await render({
      buddy: {
        ...cindy,
        memberKeys: [
          { executorId: 'next', botId: 'cindy-default' },
          { executorId: 'other', botId: 'other-cindy' },
        ],
      },
      ...route,
    });
    expect(onBuddyMoved).toHaveBeenCalledWith(expect.anything(), 'next');
  });

  it('keeps edits from getting lost on the way', async () => {
    await render({ section: 'profile' });
    const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Clara 2');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await render();
    expect(container.textContent).toContain('Save your changes before moving Clara');
    expect(button('Change')?.disabled).toBe(true);

    act(() => root.unmount());
    root = createRoot(container);
    await render();
    await chooseLaptop();
    await click('Move to “Laptop”');
    await render({ section: 'profile' });
    expect(container.querySelector('input[type="text"]')).toBeNull();
    expect(container.textContent).toContain('Getting ready on “Laptop”');
  });

  it('believes a move back only when the main computer itself confirms it', async () => {
    await render();
    await chooseLaptop();
    vi.useFakeTimers();
    await click('Move to “Laptop”');
    await render({
      buddy: buddyOn('home', { executorOnline: false }),
      runners: [{ ...runner('home', 'Studio'), online: false }, runner('next', 'Laptop')],
    });
    await act(async () => vi.advanceTimersByTime(BUDDY_ARRIVAL_TIMEOUT_MS));
    expect(container.textContent).toContain('still getting ready there');
    expect(api.remoteResourceGet).not.toHaveBeenCalled();

    // Back online, but the list on screen may still be the one from before the move.
    await render();
    expect(api.remoteResourceGet).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('still getting ready there');

    vi.mocked(api.remoteResourceGet).mockResolvedValue({
      ref: { collectionId: 'teammates', kind: 'bot', id: 'bot-clara' },
    } as Awaited<ReturnType<typeof api.remoteResourceGet>>);
    await act(async () => vi.advanceTimersByTimeAsync(BUDDY_ARRIVAL_POLL_MS));
    expect(button('Change')?.disabled).toBe(false);
  });

  it('withdraws the confirmation when a different Cindy turns up there', async () => {
    const cindy = buddyOn('home', { id: 'buddy:cindy' });
    const route = { buddyId: 'buddy:cindy', deviceId: 'home' };
    await render({ buddy: cindy, ...route });
    await chooseLaptop();
    await render({
      buddy: {
        ...cindy,
        memberKeys: [
          { executorId: 'home', botId: 'bot-clara' },
          { executorId: 'next', botId: 'other-cindy' },
        ],
      },
      ...route,
    });
    expect(button('Move to “Laptop”')).toBeUndefined();
    expect(button('Laptop')?.disabled).toBe(true);
  });

  it('waits for the main computer to let go when both computers have the same Cindy', async () => {
    vi.mocked(api.handOverBuddy).mockRejectedValue(
      Object.assign(new Error('lost'), { inFlight: true }),
    );
    const members = [
      { executorId: 'home', botId: 'cindy-default' },
      { executorId: 'next', botId: 'cindy-default' },
    ];
    const cindy = buddyOn('home', {
      id: 'buddy:cindy',
      botId: 'cindy-default',
      memberKeys: members,
    });
    const route = { buddyId: 'buddy:cindy', deviceId: 'home' };
    await render({ buddy: cindy, ...route });
    await chooseLaptop();
    await click('Move to “Laptop”');
    await render({ buddy: { ...cindy }, ...route });
    expect(container.textContent).toContain('No confirmation yet');
    expect(onBuddyMoved).not.toHaveBeenCalled();

    await render({ buddy: { ...cindy, memberKeys: [members[1]!] }, ...route });
    expect(onBuddyMoved).toHaveBeenCalledWith(expect.anything(), 'next');
  });

  it('lets a busy buddy finish first', async () => {
    vi.mocked(api.handOverBuddy).mockResolvedValueOnce({ ok: false, code: 'BUSY' });
    await render();
    await chooseLaptop();
    await click('Move to “Laptop”');
    expect(container.textContent).toContain('Clara is still replying');
    await click('Move when done');
    expect(api.handOverBuddy).toHaveBeenLastCalledWith('home', 'bot-clara', 'next', 'wait');
  });

  it('says why a move failed and leaves the buddy where it is', async () => {
    vi.mocked(api.handOverBuddy).mockResolvedValue({ ok: false, code: 'TARGET_OUTDATED' });
    await render();
    await chooseLaptop();
    await click('Move to “Laptop”');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Update Cindy');
    expect(onBuddyMoved).not.toHaveBeenCalled();
    expect(button('Change')?.disabled).toBe(false);
  });

  it('offers the move when the computer does not report a status', async () => {
    vi.mocked(loadBuddySettings).mockResolvedValue(snapshot(null));
    await render();
    expect(container.textContent).not.toContain('Resume Clara');
    expect(button('Change')?.disabled).toBe(false);
  });

  it('cannot start while a restart or delete is still running', async () => {
    vi.mocked(runBuddyLifecycle).mockReturnValue(new Promise(() => {}));
    await render();
    await chooseLaptop();
    await click('Delete buddy');
    await click('Delete permanently');
    expect(runBuddyLifecycle).toHaveBeenCalledTimes(1);
    expect(button('Move to “Laptop”')?.disabled).toBe(true);
  });

  it('explains when the main computer is too old, and needs a paused buddy resumed first', async () => {
    vi.mocked(api.readBuddyHomeVersion).mockResolvedValue(1);
    await render();
    await click('Change');
    expect(container.textContent).toContain('“Studio” runs an older Cindy');

    vi.mocked(loadBuddySettings).mockResolvedValue(snapshot('paused'));
    act(() => root.unmount());
    root = createRoot(container);
    await render();
    expect(container.textContent).toContain('Resume Clara before moving it');
    expect(button('Change')?.disabled).toBe(true);
  });
});
