// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { formatBotGroupSelectionQuotes } from '@cindy/maker-shared/botGroupChat';
import { createBotGroupHost } from '../../../../test/botGroupHost';
import { dispatchTouchTap, stubTouchButtonRect } from '../../../../test/touchTap';
import { DEMO_CLUB_GROUP_ID, DEMO_SQUAD_GROUP_ID } from '../../dev/demoBotGroups';
import { parseBotGroupChatData } from '../../net/botGroups';
import { groupConversationId, listOutbox } from '../../outbox';
import { invalidateAllAccountStores } from '../../scopedStorage';
import { botGroupMessageCopyText } from './BotGroupMessageActions';

const refusal = (reason: string) =>
  Object.assign(new Error(`[IPC_ERROR] [INVALID_PARAMS] ${reason}`), {
    code: 'IPC_ERROR',
    deviceAnswered: true,
  });
const lostAnswer = () =>
  Object.assign(new Error('timed out'), { code: 'INVOKE_TIMEOUT', inFlight: true });

describe('group message actions', () => {
  let host: ReturnType<typeof createBotGroupHost>;
  const row = (id: string) =>
    host.container.querySelector<HTMLElement>(`[data-bot-group-msg-id="${id}"]`)!;
  const steps = () => [...host.container.querySelectorAll<HTMLElement>('.nara-bg-plan-step')];
  const error = () => host.container.querySelector('.nara-bg-action-error')?.textContent;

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

  it('copies the words of a message without its attachment links, and nothing for a deleted one', async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    onTestFinished(() => void delete (navigator as { clipboard?: unknown }).clipboard);
    await host.show(DEMO_CLUB_GROUP_ID);
    await host.press('Copy message', row('club-topic-2'));
    expect(writeText).toHaveBeenCalledWith(
      'The café closes at six now. Any other place near the river?',
    );

    const base = parseBotGroupChatData(
      host.demo.handleGet('runner-studio', {
        client: { protocolVersion: 1, primitives: [], locale: 'en' },
        ref: { collectionId: 'bot-groups', kind: 'bot-group', id: DEMO_CLUB_GROUP_ID },
      })!.blocks![0]!.data,
    )!.messages[1]!;
    const content = formatBotGroupSelectionQuotes(
      [{ authorName: 'Maya', text: 'By the river' }],
      'See [map.png](cindy-attachment://att-1)',
    );
    expect(botGroupMessageCopyText({ ...base, content })).toBe('Maya: By the river\n\nSee map.png');
    expect(botGroupMessageCopyText({ ...base, content, deleted: true })).toBe('');
    const drawn = 'Pick one\n\n```cindy-draft title="Mail"\nHello Sam\n```';
    const copied = botGroupMessageCopyText({ ...base, authorKind: 'bot', content: drawn });
    expect(copied).toContain('Hello Sam');
    expect(copied).not.toContain('```');
  });

  it('renames a topic, keeps the words after a refusal and never sends an empty name', async () => {
    await host.show(DEMO_CLUB_GROUP_ID);
    await host.press('Topic actions', row('club-topic-2'));
    await host.press('Rename topic');
    const field = () => document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    const save = () => host.press('Save', document.querySelector('[role="dialog"]')!);
    expect(field().value).toBe('Where do we meet?');

    await host.type(field(), '   ');
    await save();
    expect(host.calls).toEqual([]);

    host.setAnswer(() => {
      throw refusal('TOPIC_RENAME_FORBIDDEN');
    });
    await host.type(field(), 'Meeting place');
    await save();
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toBe(
      'You do not have permission for this action',
    );
    expect(field().value).toBe('Meeting place');

    host.setAnswer(null);
    await save();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(row('club-topic-2').querySelector('h3')?.textContent).toBe('Meeting place');
    expect(host.calls.at(-1)).toEqual({
      actionId: 'renameTopic',
      input: { messageId: 'club-topic-2', title: 'Meeting place' },
    });

    host.setAnswer((_call, run) => {
      run();
      throw lostAnswer();
    });
    await host.press('Topic actions', row('club-topic-2'));
    await host.press('Rename topic');
    await host.type(field(), 'Cafe');
    await save();
    expect(row('club-topic-2').querySelector('h3')?.textContent).toBe('Cafe');
    host.setAnswer(null);
    await host.type(field(), 'Meeting place');
    await save();
    expect(row('club-topic-2').querySelector('h3')?.textContent).toBe('Meeting place');
  });

  it('locks a topic once and shows its real state when the answer is lost', async () => {
    await host.show(DEMO_CLUB_GROUP_ID);
    const locked = () => row('club-topic-3').querySelector('.nara-bg-topic-locked');
    expect(locked()).toBeNull();
    host.setAnswer((_call, run) => {
      run();
      throw lostAnswer();
    });
    await host.press('Topic actions', row('club-topic-3'));
    await host.press('Lock topic');
    expect(host.calls).toEqual([
      { actionId: 'lockTopic', input: { messageId: 'club-topic-3', locked: true } },
    ]);
    expect(locked()).not.toBeNull();
    expect(error()).toContain('Couldn’t confirm the change.');
    await host.press('Topic actions', row('club-topic-3'));
    expect(host.find('Unlock topic')).toBeTruthy();
  });

  it('keeps the title of a new topic with the message until it is sent', async () => {
    await host.show(DEMO_CLUB_GROUP_ID);
    let refuse = true;
    host.setAnswer((_call, run) => {
      if (refuse) throw refusal('SERVICE_ERROR');
      return run();
    });
    const title = host.container.querySelector<HTMLInputElement>('.nara-bg-topic-title-input')!;
    const text = host.container.querySelector<HTMLTextAreaElement>('textarea')!;
    await host.type(title, `  Snacks   ${'x'.repeat(200)}`);
    expect(Array.from(title.value)).toHaveLength(80);
    await host.type(title, '  Snacks  for @Cindy ');
    await host.type(text, 'Who brings what?');
    await act(async () => {
      text.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await host.flush(6);
    expect(title.value).toBe('');
    const [kept] = listOutbox('group-host-test', groupConversationId(DEMO_CLUB_GROUP_ID));
    expect(kept).toMatchObject({ state: 'failed', group: { title: 'Snacks for @Cindy' } });
    const failed = host.container.querySelector<HTMLElement>('.nara-bg-msg.is-failed')!;
    expect(failed.querySelector('h3')?.textContent).toBe('Snacks for @Cindy');

    const outboxMenu = async (label: string) => {
      const marker = host.container.querySelector('.nara-bg-msg.is-failed .nara-outbox-marker');
      await act(async () => (marker as HTMLButtonElement).click());
      await host.press(label);
    };
    await host.type(title, 'Another topic');
    await host.type(text, 'Later');
    await outboxMenu('Edit');
    expect(title.value).toBe('Another topic');
    expect(text.value).toBe('Snacks for @ Cindy\nWho brings what?\nLater');
    await act(async () => {
      text.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await host.flush(6);
    expect(host.calls.at(-1)?.input).toMatchObject({ mentions: { all: false, botIds: [] } });
    await outboxMenu('Delete');

    await host.type(title, 'Snacks for all');
    await host.type(text, 'Who brings what?');
    await act(async () => {
      text.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await host.flush(6);
    refuse = false;
    await outboxMenu('Resend');
    await host.flush(6);
    expect(host.calls.at(-1)?.input).toMatchObject({
      text: 'Who brings what?',
      title: 'Snacks for all',
    });
  });

  it('sends the title only once the keyboard has finished it', async () => {
    await host.show(DEMO_CLUB_GROUP_ID);
    const title = host.container.querySelector<HTMLInputElement>('.nara-bg-topic-title-input')!;
    const send = host.container.querySelector<HTMLButtonElement>('.nara-send-circle')!;
    stubTouchButtonRect(send);
    await host.type(host.container.querySelector<HTMLTextAreaElement>('textarea')!, 'Who brings what?');
    title.focus();
    await act(async () => {
      title.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    });
    await host.type(title, 'dianxin');
    // Keyboards can commit their text a moment after the field lost the focus.
    title.addEventListener('blur', () => {
      setTimeout(() => {
        void host.type(title, '点心').then(() =>
          act(async () => {
            title.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
          }),
        );
      }, 20);
    });
    await act(async () => void dispatchTouchTap(send));
    expect(host.calls).toEqual([]);
    await vi.waitFor(() => expect(host.calls).toHaveLength(1));
    expect(host.calls[0]!.input).toMatchObject({ title: '点心', text: 'Who brings what?' });
  });

  it('keeps a title that is being written when the group stops having topics', async () => {
    await host.show(DEMO_CLUB_GROUP_ID);
    const title = host.container.querySelector<HTMLInputElement>('.nara-bg-topic-title-input')!;
    const text = host.container.querySelector<HTMLTextAreaElement>('textarea')!;
    await host.type(title, 'Snacks');
    await host.type(text, 'Who brings what?');
    const get = host.demo.handleGet;
    host.demo.handleGet = (deviceId, request) => {
      const resource = structuredClone(get(deviceId, request))!;
      Object.assign(resource.blocks![0]!.data as object, { chatMode: 'standard' });
      return resource;
    };
    await host.press('Topic actions', row('club-topic-3'));
    await host.press('Lock topic');
    expect(host.container.querySelector('.nara-bg-topic-title-input')).toBeNull();
    expect(text.value).toBe('Snacks\nWho brings what?');
  });

  it('gives a plan step to another buddy, removes one, and never offers to remove the last', async () => {
    await host.show(DEMO_SQUAD_GROUP_ID);
    await host.press('Who should do this step', steps()[0]);
    expect(
      [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent),
    ).toEqual(['Cindy', 'Lizi', 'Remove step']);
    await host.press('Cindy', document.querySelector('[role="menu"]')!);
    expect(steps()[0]!.textContent).toContain('Cindy');

    await host.press('Who should do this step', steps()[1]);
    await host.press('Remove step');
    expect(host.calls).toEqual([
      {
        actionId: 'plan-edit',
        input: { planId: 'demo-plan-release', position: 1, action: 'reassign', botId: 'bot-cindy' },
      },
      { actionId: 'plan-edit', input: { planId: 'demo-plan-release', position: 2, action: 'remove' } },
    ]);
    expect(steps()).toHaveLength(1);
    expect(host.container.textContent).toContain('Plan · 1 step');
    await host.press('Who should do this step', steps()[0]);
    expect(host.find('Remove step')).toBeUndefined();

    host.setAnswer(() => {
      throw refusal('PLAN_CLOSED');
    });
    await host.press('Dash', document.querySelector('[role="menu"]')!);
    expect(error()).toContain('This plan has already ended or been updated.');
  });

  it('opens only tasks that belong to the user, on the computer they run on', async () => {
    const onOpenTask = vi.fn();
    const get = host.demo.handleGet;
    host.demo.handleGet = (deviceId, request) => {
      const resource = structuredClone(get(deviceId, request))!;
      const data = resource.blocks![0]!.data as { messages: Record<string, unknown>[] };
      Object.assign(data.messages[1]!, {
        liveTasks: [
          { taskId: 'mine', deviceId: 'runner-linux', title: 'Mine', state: 'idle', requesterName: 'A', botName: 'D', openable: true },
          { taskId: 'moved', deviceId: null, title: 'Moved', state: 'idle', requesterName: 'A', botName: 'D', openable: true },
          { taskId: 'theirs', deviceId: 'runner-x', title: 'Theirs', state: 'running', requesterName: 'M', botName: 'D' },
        ],
        process: {
          groupId: DEMO_SQUAD_GROUP_ID,
          executionId: 'e',
          sessionId: 's',
          clientId: 'c',
          startedTasks: [{ taskId: 'mine' }, { taskId: 'moved', deviceId: 'runner-linux' }, { taskId: 'quiet' }],
        },
      });
      return resource;
    };
    await host.show(DEMO_SQUAD_GROUP_ID, { onOpenTask });
    const buttons = [...row('sq-msg-2').querySelectorAll<HTMLElement>('button.nara-bg-task-head')];
    for (const button of buttons) await act(async () => button.click());
    expect(onOpenTask.mock.calls).toEqual([
      ['runner-linux::mine'],
      ['runner-linux::moved'],
      ['runner-studio::quiet'],
    ]);
    expect(row('sq-msg-2').textContent).toContain('Theirs');
  });
});
