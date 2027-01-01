// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotGroupRemoteChatData } from '@cindy/maker-shared/botGroupChat';
import { createBotGroupHost } from '../../../../test/botGroupHost';
import { DEMO_CLUB_GROUP_ID } from '../../dev/demoBotGroups';
import { invalidateAllAccountStores } from '../../scopedStorage';

const lost = () => Object.assign(new Error('RPC timeout'), { code: 'RPC_TIMEOUT', inFlight: true });
const refusal = (reason: string) =>
  Object.assign(new Error(`[IPC_ERROR] [INVALID_PARAMS] ${reason}`), {
    code: 'IPC_ERROR',
    deviceAnswered: true,
  });

describe("the group's own Cindy", () => {
  let host: ReturnType<typeof createBotGroupHost>;
  const onOpenSettings = vi.fn();
  const show = (settings = false) =>
    host.show(DEMO_CLUB_GROUP_ID, {
      onOpenSettings,
      ...(settings ? { settingsSection: 'general' as const, onCloseSettings: vi.fn() } : {}),
    });
  const card = () => host.container.querySelector<HTMLElement>('.nara-bg-computer-wait');
  const panel = () => document.querySelector<HTMLElement>('[data-testid="nara-group-settings-modal"]')!;
  const choose = async (within: ParentNode, value: string) => {
    const field = within.querySelector<HTMLSelectElement>('select[aria-label="Execution computer"]')!;
    await act(async () => {
      field.value = value;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await host.flush();
  };
  const switchOn = () => host.find('Group Cindy', panel())?.getAttribute('aria-checked');
  const error = () => host.container.querySelector('.nara-bg-action-error')?.textContent;
  const patchDetail = (change: (data: BotGroupRemoteChatData) => void) => {
    const get = host.demo.handleGet;
    host.demo.handleGet = (deviceId, request) => {
      const resource = structuredClone(get(deviceId, request))!;
      change(resource.blocks![0]!.data as BotGroupRemoteChatData);
      return resource;
    };
  };
  const loseAnswer = (arrives: boolean) =>
    host.setAnswer((_call, run) => {
      if (arrives) run();
      throw lost();
    });

  beforeEach(() => {
    localStorage.clear();
    invalidateAllAccountStores();
    onOpenSettings.mockClear();
    host = createBotGroupHost();
    host.mount();
  });
  afterEach(() => {
    host.unmount();
    invalidateAllAccountStores();
  });

  it('starts a waiting request on the chosen computer', async () => {
    await show();
    expect(card()!.textContent).toContain(
      '“Find a café near the river that is open until nine” starts once you choose a computer.',
    );
    await choose(card()!, 'runner-linux');
    await host.press('Continue', card()!);
    expect(host.calls).toEqual([
      { actionId: 'assistantDevice', input: { deviceId: 'runner-linux' } },
    ]);
    expect(card()).toBeNull();
  });

  it('cancels every waiting request once, also when an answer is lost', async () => {
    const waits = ['club-execution-1', 'club-execution-2'].map((executionId) => ({
      executionId,
      sourceMessageId: 'club-topic-2',
      requestText: '',
    }));
    patchDetail((data) => {
      const left = data.assistantDeviceWaits!.length;
      const cancelled = new Set(host.calls.map((call) => call.input.executionId));
      data.assistantDeviceWaits = left ? waits.filter((wait) => !cancelled.has(wait.executionId)) : [];
    });
    await show();
    expect(card()!.textContent).toContain('2 requests are waiting');
    loseAnswer(false);
    await host.press('Cancel Request', card()!);
    await host.flush();
    expect(host.calls).toEqual(
      waits.map(({ executionId }) => ({
        actionId: 'cancelAssistantDeviceWait',
        input: { executionId },
      })),
    );
    expect(card()).toBeNull();
    expect(error()).toBeUndefined();
  });

  it('believes the computer, not the lost answer', async () => {
    await show();
    loseAnswer(false);
    await host.press('Continue', card()!);
    expect(error()).toContain('Couldn’t confirm the change');
    expect(card()).not.toBeNull();
    loseAnswer(true);
    await host.press('Continue', card()!);
    expect(error()).toBeUndefined();
    expect(card()).toBeNull();
    expect(host.calls).toHaveLength(2);
  });

  it('changes the computer and the switch in the settings', async () => {
    await show(true);
    await show(false);
    await show(true);
    expect(host.container.querySelectorAll('.nara-bg-computer-wait')).toHaveLength(1);
    await choose(panel(), 'runner-studio');
    expect(host.calls.at(-1)).toEqual({
      actionId: 'assistantDevice',
      input: { deviceId: 'runner-studio' },
    });
    loseAnswer(true);
    await host.press('Group Cindy', panel());
    expect(host.calls.at(-1)).toEqual({
      actionId: 'set-assistant',
      input: { assistant: false, expectedRevision: 1 },
    });
    expect(switchOn()).toBe('false');
    expect(panel().querySelector('[role="alert"]')).toBeNull();

    host.setAnswer(() => {
      throw refusal('ROLE_REQUIRED');
    });
    await host.press('Group Cindy', panel());
    expect(switchOn()).toBe('false');
    expect(panel().querySelector('[role="alert"]')!.textContent).toBe(
      'You do not have permission for this action',
    );
    expect(host.calls).toHaveLength(3);
  });

  it('offers nothing that the computer does not support', async () => {
    patchDetail((data) => {
      data.supportsAssistantManagement = false;
      delete data.assistantComputers;
    });
    await show(true);
    expect(card()).toBeNull();
    expect(switchOn()).toBeUndefined();
    expect(panel().querySelector('select[aria-label="Execution computer"]')).toBeNull();
  });

  it('leads from the notice in the conversation to the choice', async () => {
    patchDetail((data) => {
      Object.assign(data.messages[2]!, {
        kind: 'notice',
        content: '',
        authorKind: 'bot',
        authorBotId: 'bot-cindy',
        authorName: 'Cindy',
        capabilityNoticeCode: 'GROUP_ASSISTANT_DEVICE_REQUIRED',
        canChooseAssistantDevice: true,
      });
    });
    await show();
    const notice = host.container.querySelector<HTMLElement>('.nara-bg-notice')!;
    expect(notice.textContent).toBe(
      'Cindy has no computer chosen for this group.Choose a computer',
    );
    await host.press('Choose a computer', notice);
    expect(onOpenSettings).toHaveBeenCalledWith('general');
  });
});
