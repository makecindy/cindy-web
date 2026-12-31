// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotGroupRemoteChatData } from '@cindy/maker-shared/botGroupChat';
import { createBotGroupHost } from '../../../../test/botGroupHost';
import { DEMO_CLUB_GROUP_ID, DEMO_SQUAD_GROUP_ID } from '../../dev/demoBotGroups';
import type { BotGroupSettingsSection } from '../../router';
import { invalidateAllAccountStores } from '../../scopedStorage';
import type { BuddyProfile } from '../../types';

const refusal = (reason: string) =>
  Object.assign(new Error(`[IPC_ERROR] [INVALID_PARAMS] ${reason}`), {
    code: 'IPC_ERROR',
    deviceAnswered: true,
  });
const lost = () => Object.assign(new Error('RPC timeout'), { code: 'RPC_TIMEOUT', inFlight: true });

const buddy = (botId: string, name: string): BuddyProfile =>
  ({
    id: `runner-studio::${botId}`,
    executorId: 'runner-studio',
    botId,
    name,
    avatar: '',
    avatarColor: 'blue',
  }) as BuddyProfile;

describe('group members, endings and join requests', () => {
  let host: ReturnType<typeof createBotGroupHost>;
  const onEnded = vi.fn();
  const open = (section: BotGroupSettingsSection, groupId = DEMO_CLUB_GROUP_ID) =>
    host.show(groupId, {
      settingsSection: section,
      onCloseSettings: vi.fn(),
      onEnded,
      buddies: [buddy('bot-clara', 'Clara'), buddy('bot-dash', 'Dash')],
    });
  const panel = () => document.querySelector<HTMLElement>('[data-testid="nara-group-settings-modal"]')!;
  const dialog = () => document.querySelector<HTMLElement>('.nara-confirm-dialog')!;
  const alert = () => panel().querySelector('[role="alert"]')?.textContent ?? null;
  const has = (name: string) => Boolean(host.find(name, panel()));
  const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const pickDash = async () => {
    const item = menuItems().find((entry) => entry.textContent?.includes('Dash'))!;
    await act(async () => item.click());
    await host.flush();
  };
  const requests = () =>
    [...panel().querySelectorAll('.nara-bg-request-name')].map((item) => item.textContent);
  const decide = (person: string, action: string) =>
    host.press(action, panel().querySelector(`[role="group"][aria-label="${person}"]`)!);
  const patchDetail = (change: (data: BotGroupRemoteChatData) => void) => {
    const get = host.demo.handleGet;
    host.demo.handleGet = (deviceId, request) => {
      const resource = structuredClone(get(deviceId, request));
      if (resource) change(resource.blocks![0]!.data as BotGroupRemoteChatData);
      return resource;
    };
  };
  const asMember = (data: BotGroupRemoteChatData) => {
    data.members.find((member) => member.isSelf)!.role = 'member';
    data.members.find((member) => member.botId === 'human-lin')!.role = 'owner';
  };
  const chooseHeir = async (actorId: string) => {
    const field = panel().querySelector<HTMLSelectElement>('select[aria-label="New group owner"]')!;
    await act(async () => {
      field.value = actorId;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };

  beforeEach(() => {
    localStorage.clear();
    invalidateAllAccountStores();
    onEnded.mockClear();
    host = createBotGroupHost();
    host.mount();
  });
  afterEach(() => {
    host.unmount();
    invalidateAllAccountStores();
  });

  it('removes a person only after naming everybody who goes, and once', async () => {
    await open('members');
    await host.press('Remove Maya Lin from this group?', panel());
    expect(dialog().textContent).toContain('Maya Lin loses access to the messages of “Reading club”');
    expect(dialog().textContent).toContain('These buddies leave too: Atlas');
    await host.press('Cancel', dialog());
    expect(host.calls).toEqual([]);

    await host.press('Remove Maya Lin from this group?', panel());
    await host.press('Remove', dialog());
    expect(host.calls).toEqual([
      { actionId: 'remove-member', input: { actorId: 'human-lin', expectedRevision: 1 } },
    ]);
    expect(panel().textContent).not.toContain('Maya Lin');
    expect(panel().textContent).not.toContain('Atlas');
  });

  it('looks at the group after a lost answer instead of removing twice', async () => {
    await open('members');
    host.setAnswer((_call, run) => {
      run();
      throw lost();
    });
    await host.press('Remove Sam Reyes from this group?', panel());
    await host.press('Remove', dialog());
    expect(alert()).toBeNull();
    expect(has('Remove Sam Reyes from this group?')).toBe(false);

    host.setAnswer(() => {
      throw lost();
    });
    await host.press('Remove Maya Lin from this group?', panel());
    await host.press('Remove', dialog());
    expect(alert()).toContain('Couldn’t confirm the change');
    expect(has('Remove Maya Lin from this group?')).toBe(true);
    expect(host.calls).toHaveLength(2);
  });

  it('adds a buddy that is not in the group yet, and tells why it cannot', async () => {
    await open('members');
    host.setAnswer(() => {
      throw refusal('MEMBER_LIMIT');
    });
    await host.press('Add buddies', panel());
    expect(menuItems()).toHaveLength(1);
    expect(document.activeElement).toBe(menuItems()[0]);
    await pickDash();
    expect(alert()).toBe('This group can’t take any more members.');
    host.setAnswer(null);
    await host.press('Add buddies', panel());
    await pickDash();
    expect(host.calls.at(-1)).toEqual({ actionId: 'add-member', input: { botId: 'bot-dash' } });
    expect(alert()).toBeNull();
    expect(has('Remove Dash from this group?')).toBe(true);
  });

  it('offers a member only what a member may do', async () => {
    patchDetail(asMember);
    await open('members');
    expect(has('Join requests')).toBe(false);
    expect(has('Add buddies')).toBe(false);
    expect(has('Remove Sam Reyes from this group?')).toBe(false);
    expect(has('Remove Clara from this group?')).toBe(true);
    await open('general');
    expect(has('Dissolve group')).toBe(false);
    expect(has('Archive group')).toBe(false);
    await host.press('Leave group', panel());
    expect(dialog().textContent).toContain('You and your buddies will leave this group.');
    expect(onEnded).not.toHaveBeenCalled();
  });

  it('lets a member add buddies where the group allows it', async () => {
    patchDetail((data) => {
      asMember(data);
      data.canInviteBots = true;
    });
    await open('members');
    expect(has('Add buddies')).toBe(true);
  });

  it('hands the group to the chosen person before leaving', async () => {
    await open('general');
    expect(has('Leave group')).toBe(false);
    expect(host.find('Transfer and leave', panel())).toHaveProperty('disabled', true);
    await chooseHeir('human-lin');
    await host.press('Transfer and leave', panel());
    expect(dialog().textContent).toContain('Maya Lin becomes the owner of this group.');
    await host.press('Transfer and leave', dialog());
    expect(host.calls).toEqual([
      { actionId: 'leave', input: { transferToActorId: 'human-lin', expectedRevision: 1 } },
    ]);
    expect(onEnded).toHaveBeenCalledWith(DEMO_CLUB_GROUP_ID);
  });

  it('shows who owns the group now when only the handing over went through', async () => {
    await open('general');
    host.setAnswer(() => {
      patchDetail(asMember);
      throw refusal('SERVICE_ERROR');
    });
    await chooseHeir('human-lin');
    await host.press('Transfer and leave', panel());
    await host.press('Transfer and leave', dialog());
    expect(alert()).toBe('Action could not be completed');
    expect(onEnded).not.toHaveBeenCalled();
    expect(has('Leave group')).toBe(true);
    expect(has('Dissolve group')).toBe(false);
  });

  it('dissolves once and finds out what a lost answer meant', async () => {
    await open('general');
    host.setAnswer(() => {
      throw lost();
    });
    await host.press('Dissolve group', panel());
    await host.press('Dissolve group', dialog());
    expect(onEnded).not.toHaveBeenCalled();
    expect(alert()).toContain('Couldn’t confirm the change');

    host.setAnswer((_call, run) => {
      run();
      throw lost();
    });
    await host.press('Dissolve group', panel());
    await host.press('Dissolve group', dialog());
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(host.calls).toEqual([
      { actionId: 'dissolve', input: { expectedRevision: 1 } },
      { actionId: 'dissolve', input: { expectedRevision: 1 } },
    ]);
  });

  it('does not take an unreadable answer for the end of the group', async () => {
    await open('general');
    host.setAnswer(() => {
      host.demo.handleGet = () => ({ blocks: [] }) as never;
      throw lost();
    });
    await host.press('Dissolve group', panel());
    await host.press('Dissolve group', dialog());
    expect(onEnded).not.toHaveBeenCalled();
    expect(alert()).toContain('Couldn’t confirm the change');
  });

  it('archives with the revision, without which the computer would do something else', async () => {
    await open('general');
    await host.press('Archive group', panel());
    await host.press('Archive group', dialog());
    expect(host.calls).toEqual([{ actionId: 'delete', input: { expectedRevision: 1 } }]);
    expect(onEnded).toHaveBeenCalledTimes(1);
  });

  it('deletes a group that lives on the computer, and offers nothing else to end it', async () => {
    await open('general', DEMO_SQUAD_GROUP_ID);
    expect(has('Leave group')).toBe(false);
    expect(has('Remove from list')).toBe(false);
    await host.press('Delete group chat', panel());
    await host.press('Delete group chat', dialog());
    expect(host.calls.map((call) => call.actionId)).toEqual(['delete']);
    expect(onEnded).toHaveBeenCalledWith(DEMO_SQUAD_GROUP_ID);
  });

  it('answers join requests one by one and asks before banning', async () => {
    await open('requests');
    expect(requests()).toEqual(['Ines Moreau', 'Tom Whitfield', 'Win A Free Tablet']);
    await decide('Ines Moreau', 'Approve');
    await decide('Tom Whitfield', 'Decline');
    await decide('Win A Free Tablet', 'Decline and ban');
    expect(requests()).toEqual(['Win A Free Tablet']);
    expect(dialog().textContent).toContain('Win A Free Tablet can no longer join this group');
    await host.press('Decline and ban', dialog());
    expect(
      host.calls
        .filter((call) => call.actionId === 'decide-join-request')
        .map((call) => call.input),
    ).toEqual([
      { requestId: 'request-ines', decision: 'approve' },
      { requestId: 'request-tom', decision: 'reject' },
      { requestId: 'request-spam', decision: 'reject_and_ban' },
    ]);
    expect(panel().textContent).toContain('No pending join requests.');
  });

  it('answers nothing from a list it could not read again, and says so', async () => {
    await open('requests');
    host.setAnswer((call, run) => {
      if (call.actionId === 'list-join-requests') throw refusal('SERVICE_ERROR');
      return run();
    });
    vi.useFakeTimers();
    try {
      const row = panel().querySelector('[role="group"][aria-label="Tom Whitfield"]')!;
      act(() => host.find('Decline', row)!.click());
      await act(() => vi.advanceTimersByTimeAsync(4_000));
      expect(alert()).toBe('Could not load group');
      expect(host.find('Approve', row)).toHaveProperty('disabled', true);
      host.setAnswer(null);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
    } finally {
      vi.useRealTimers();
    }
    expect(alert()).toBeNull();
    expect(requests()).toEqual(['Ines Moreau', 'Win A Free Tablet']);
  });

  it('says when somebody else was faster, and does not guess after a lost answer', async () => {
    await open('requests');
    let error = refusal('SERVICE_ERROR');
    host.setAnswer((call, run) => {
      const result = run();
      if (call.actionId === 'decide-join-request') throw error;
      return result;
    });
    await decide('Ines Moreau', 'Approve');
    expect(alert()).toContain('already been handled by another admin');
    error = lost();
    await decide('Tom Whitfield', 'Decline');
    expect(alert()).toContain('Couldn’t confirm the change');
    expect(requests()).toEqual(['Win A Free Tablet']);
  });
});
