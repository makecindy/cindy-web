// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotGroupRemoteChatData } from '@cindy/maker-shared/botGroupChat';
import { createBotGroupHost, STUDIO } from '../../../../test/botGroupHost';
import {
  DEMO_CLUB_GROUP_ID,
  DEMO_HOUSEHOLD_GROUP_ID,
  DEMO_SQUAD_GROUP_ID,
} from '../../dev/demoBotGroups';
import { writeCachedBotGroupDetail } from '../../net/botGroups';
import { invalidateAllAccountStores } from '../../scopedStorage';

const refusal = (reason: string) =>
  Object.assign(new Error(`[IPC_ERROR] [INVALID_PARAMS] ${reason}`), {
    code: 'IPC_ERROR',
    deviceAnswered: true,
  });

describe('group settings', () => {
  let host: ReturnType<typeof createBotGroupHost>;
  const open = (groupId: string) =>
    host.show(groupId, { settingsSection: 'general', onCloseSettings: vi.fn() });
  const panel = () => document.querySelector<HTMLElement>('[data-testid="nara-group-settings-modal"]')!;
  const select = (label: string) =>
    panel().querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
  const choose = async (label: string, value: string) => {
    const field = select(label)!;
    await act(async () => {
      field.value = value;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await host.flush();
  };
  const isOn = (label: string) => host.find(label, panel())?.getAttribute('aria-checked') === 'true';
  const alert = () => panel().querySelector('[role="alert"]')?.textContent ?? null;
  const nameField = () => panel().querySelector<HTMLInputElement>('input[aria-label="Group name"]');
  /** Changes what the computer reports about a group. */
  const patchDetail = (change: (data: BotGroupRemoteChatData) => void) => {
    const get = host.demo.handleGet;
    host.demo.handleGet = (deviceId, request) => {
      const resource = structuredClone(get(deviceId, request))!;
      change(resource.blocks![0]!.data as BotGroupRemoteChatData);
      return resource;
    };
  };

  beforeEach(() => {
    localStorage.clear();
    invalidateAllAccountStores();
    host = createBotGroupHost();
    host.mount();
  });
  afterEach(() => {
    host.unmount();
    invalidateAllAccountStores();
  });

  it('sends one change with the revision it was made on and shows what the computer kept', async () => {
    await open(DEMO_CLUB_GROUP_ID);
    await choose('Speaking order', 'sequential');
    expect(host.calls).toEqual([
      { actionId: 'update', input: { speakingMode: 'sequential', expectedRevision: 1 } },
    ]);
    expect(select('Speaking order')!.value).toBe('sequential');
    await choose('Wait between new topics', '3600');
    expect(host.calls.at(-1)!.input).toEqual({ topicPostSlowmodeSeconds: 3600, expectedRevision: 2 });
    await choose('Notifications', 'mentions');
    expect(host.calls.at(-1)).toEqual({ actionId: 'notifications', input: { mode: 'mentions' } });
  });

  it('does not overwrite a change made elsewhere and shows it instead', async () => {
    await open(DEMO_CLUB_GROUP_ID);
    host.setAnswer((_call, run) => {
      host.setAnswer(null);
      host.demo.handleInvoke('runner-studio', {
        client: { protocolVersion: 1, primitives: [], locale: 'en' },
        actionId: 'update',
        resourceRef: { collectionId: 'bot-groups', kind: 'bot-group', id: DEMO_CLUB_GROUP_ID },
        input: { name: 'Night readers', speakingMode: 'sequential' },
      });
      return run();
    });
    await host.type(nameField()!, 'Book club');
    await host.press('Save', panel());
    expect(alert()).toContain('This group was changed elsewhere.');
    expect(select('Speaking order')!.value).toBe('sequential');
    expect(nameField()!.value).toBe('Book club');
    expect(panel().textContent).toContain('Renamed to “Night readers” elsewhere');

    await host.press('Replace', panel());
    expect(host.calls.at(-1)!.input).toEqual({ name: 'Book club', expectedRevision: 2 });
    expect(alert()).toBeNull();
    expect(host.find('Replace', panel())).toBeUndefined();
  });

  it('says when the saved settings could not be read again, and reads them later', async () => {
    await open(DEMO_CLUB_GROUP_ID);
    const get = host.demo.handleGet;
    host.demo.handleGet = () => {
      throw new Error('[IPC_ERROR] [INTERNAL] broken');
    };
    vi.useFakeTimers();
    try {
      const field = select('Speaking order')!;
      field.value = 'sequential';
      act(() => void field.dispatchEvent(new Event('change', { bubbles: true })));
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(alert()).toBeTruthy();
      expect(select('Speaking order')!.disabled).toBe(true);
      host.demo.handleGet = get;
      await act(() => vi.advanceTimersByTimeAsync(4_000));
    } finally {
      vi.useRealTimers();
    }
    expect(alert()).toBeNull();
    expect(select('Speaking order')!.value).toBe('sequential');
  });

  it('changes nothing while it only shows what this browser remembers', async () => {
    const onDetailLoaded = (_: string, detail: BotGroupRemoteChatData) =>
      writeCachedBotGroupDetail('group-host-test', detail);
    await host.show(DEMO_CLUB_GROUP_ID, { onDetailLoaded });
    host.unmount();
    host = createBotGroupHost();
    host.mount();
    host.demo.handleGet = () => {
      throw new Error('[IPC_ERROR] [INTERNAL] broken');
    };
    await open(DEMO_CLUB_GROUP_ID);
    expect(nameField()!.value).toBe('Reading club');
    expect(nameField()!.disabled).toBe(true);
    expect(select('Speaking order')!.disabled).toBe(true);
  });

  it('changes nothing on another computer before that one has answered', async () => {
    const linux = { ...STUDIO, deviceId: 'runner-linux', name: 'Linux' };
    const props = {
      settingsSection: 'general' as const,
      onCloseSettings: vi.fn(),
      runners: [STUDIO, linux],
    };
    await host.show(DEMO_HOUSEHOLD_GROUP_ID, props);
    expect(nameField()!.disabled).toBe(false);
    const get = host.demo.handleGet;
    let answer = () => undefined as void;
    host.demo.handleGet = ((deviceId, request) =>
      deviceId === linux.deviceId
        ? new Promise((resolve) => {
            answer = () => resolve(get(deviceId, request));
          })
        : get(deviceId, request)) as typeof get;
    await host.show(DEMO_HOUSEHOLD_GROUP_ID, { ...props, preferredDeviceId: linux.deviceId });
    expect(nameField()!.disabled).toBe(true);
    answer();
    await host.flush();
    expect(nameField()!.disabled).toBe(false);
  });

  it('goes back to the real value after a refusal', async () => {
    await open(DEMO_CLUB_GROUP_ID);
    host.setAnswer(() => {
      throw refusal('PERMISSION_DENIED');
    });
    await host.press('Allow all members to @everyone', panel());
    expect(isOn('Allow all members to @everyone')).toBe(false);
    expect(alert()).toBe('You do not have permission for this action');
    expect(host.calls).toHaveLength(1);
  });

  it('asks before topic mode silences the buddies, and sends nothing when cancelled', async () => {
    await open(DEMO_CLUB_GROUP_ID);
    await host.press('Topic mode', panel());
    await choose('When no one is @mentioned', 'all');
    const before = host.calls.length;
    await host.press('Topic mode', panel());
    await host.press('Cancel');
    expect(host.calls).toHaveLength(before);
    expect(isOn('Topic mode')).toBe(false);
    await host.press('Topic mode', panel());
    await host.press('Turn on');
    expect(host.calls.at(-1)!.input).toMatchObject({ chatMode: 'topic', replyMode: 'mentioned' });
    expect(isOn('Topic mode')).toBe(true);
  });

  it('says what limiting a group to its organization does and keeps the rules consistent', async () => {
    await open(DEMO_CLUB_GROUP_ID);
    await choose('Who can join', 'org_only');
    expect(host.calls).toEqual([]);
    const dialog = document.querySelector('.nara-confirm-dialog')!.textContent;
    expect(dialog).toContain('External members already in the group stay.');
    expect(dialog).toContain('The public group link will be disabled');
    await host.press('Continue', document.querySelector('.nara-confirm-dialog')!);
    expect(host.calls[0]!.input).toEqual({
      joinScope: 'org_only',
      joinVerification: 'open',
      disablePublicAddress: true,
      expectedRevision: 1,
    });
    expect([...select('Join verification')!.options].map((option) => option.value)).toEqual([
      'open',
      'approval_required',
      'closed',
    ]);
  });

  it('raises the verification to what the policy asks when opening a group to everyone', async () => {
    patchDetail((data) => {
      data.orgPolicyLocks = { minExternalVerification: 'approval_required' };
      data.joinScope = 'org_only';
      data.joinVerification = 'open';
    });
    await open(DEMO_CLUB_GROUP_ID);
    await choose('Who can join', 'any');
    expect(host.calls[0]!.input).toMatchObject({
      joinScope: 'any',
      joinVerification: 'approval_required',
    });
  });

  it('offers only what the policy of the organization leaves open', async () => {
    patchDetail((data) => {
      data.orgPolicyLocks = { joinScope: 'org_only', minExternalVerification: 'approval_required' };
      data.joinVerification = 'approval_required';
    });
    await open(DEMO_CLUB_GROUP_ID);
    expect(select('Who can join')!.disabled).toBe(true);
    expect([...select('Join verification')!.options].map((option) => option.value)).toEqual([
      'approval_required',
      'closed',
    ]);
  });

  it('gives members only their own notifications, and nothing to change in an archived group', async () => {
    patchDetail((data) => {
      for (const member of data.members) if (member.isSelf) member.role = 'member';
    });
    await open(DEMO_HOUSEHOLD_GROUP_ID);
    expect(nameField()).toBeNull();
    expect(panel().querySelectorAll('select, [role="switch"]')).toHaveLength(1);
    expect(select('Notifications')!.disabled).toBe(false);

    patchDetail((data) => {
      data.archived = true;
    });
    await open(DEMO_CLUB_GROUP_ID);
    expect(select('Notifications')!.disabled).toBe(true);
    expect(select('Who can join')).toBeNull();
  });

  it('changes a group that lives on the computer without a revision', async () => {
    await open(DEMO_SQUAD_GROUP_ID);
    await choose('When no one is @mentioned', 'mentioned');
    expect(host.calls).toEqual([{ actionId: 'update', input: { replyMode: 'mentioned' } }]);
    expect(select('Notifications')).toBeNull();
  });
});
