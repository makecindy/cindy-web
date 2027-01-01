// @vitest-environment jsdom
import { sharedTaskHostPeer } from '@cindy/device-link';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import { I18nProvider } from '../i18n';
import type { UnifiedThread } from '../types';
import * as reader from '../voice/replyReader';
import { ReadAloudContext, useReadAloud } from '../voice/useReadAloud';
import { useVoiceAccess } from '../voice/useVoiceAccess';
import { MessageActionBar } from './MessageActionBar';

const thread = { id: 'dev::s', executorId: 'dev', sessionId: 's' } as UnifiedThread;
const buddyChat = { ...thread, companionId: 'bot', companionRole: 'canonical', isBuddyThread: true };

let container: HTMLDivElement;
let root: Root;
const probe = vi.fn();
const onToast = vi.fn();

function Chat({ of, enabled, text }: { of: UnifiedThread; enabled: boolean; text: string }) {
  const readAloud = useReadAloud(useVoiceAccess(of, 'a', enabled), onToast);
  return (
    <ReadAloudContext.Provider value={readAloud}>
      <MessageActionBar
        align="left"
        copyText={text}
        executorOnline
        subject={{ clientId: 'm-1', author: 'agent' }}
      />
      <MessageActionBar
        align="left"
        copyText="From a person"
        executorOnline
        subject={{ clientId: 'm-2', author: 'other-user' }}
      />
    </ReadAloudContext.Provider>
  );
}

const show = (of: UnifiedThread = thread, enabled = true, text = 'All green.') =>
  act(async () => {
    root.render(
      <I18nProvider>
        <Chat of={of} enabled={enabled} text={text} />
      </I18nProvider>,
    );
  });
const buttons = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>(`[aria-label="${label}"]`)];

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  onToast.mockReset();
  probe.mockReset().mockResolvedValue({ available: false, readAloud: true });
  vi.spyOn(api, 'voiceRequest').mockImplementation(probe);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

it('offers only the replies of the agent, where the computer can read them', async () => {
  await show();
  expect(probe).toHaveBeenCalledExactlyOnceWith('dev', { op: 'probe', sessionId: 's' });
  expect(buttons('Read aloud')).toHaveLength(1);

  await show(buddyChat);
  expect(probe).toHaveBeenLastCalledWith('dev', { op: 'probe', sessionId: 's', botId: 'bot' });

  await show(thread, true, '```sh\npnpm test\n```');
  expect(buttons('Read aloud')).toHaveLength(0);
  await show(thread, false);
  expect(buttons('Read aloud')).toHaveLength(0);

  probe.mockResolvedValue({ available: true });
  await show({ ...thread, sessionId: 's-2' });
  expect(buttons('Read aloud')).toHaveLength(0);
  probe.mockRejectedValue(new Error('[IPC_ERROR] CHANNEL_NOT_ALLOWED'));
  await show({ ...thread, sessionId: 's-3' });
  expect(buttons('Read aloud')).toHaveLength(0);
});

it('asks nothing of a computer that only shares a task', async () => {
  await show({ ...thread, executorId: sharedTaskHostPeer('someone', 'share') });
  expect(probe).not.toHaveBeenCalled();
});

it('starts in the click, tells a refusal, and stops on leaving the task', async () => {
  const start = vi.spyOn(reader, 'startReplyReading').mockImplementation(() => undefined);
  const stop = vi.spyOn(reader, 'stopReplyReading').mockImplementation(() => undefined);
  await show();
  buttons('Read aloud')[0]!.click();
  const address = { deviceId: 'dev', sessionId: 's', messageId: 'm-1' };
  expect(start).toHaveBeenCalledExactlyOnceWith(address, expect.any(Function));

  const refuse = start.mock.calls[0]![1];
  refuse(Object.assign(new Error('[VOICE_CONVERSATION_BUSY] no'), { code: 'IPC_ERROR' }));
  expect(onToast).toHaveBeenLastCalledWith('Voice is in use on that computer. Try again shortly.', 'error');
  refuse(new Error('odd'));
  expect(onToast).toHaveBeenLastCalledWith('Could not read this reply aloud', 'error');

  expect(stop).not.toHaveBeenCalled();
  await show({ ...thread, sessionId: 's-2' });
  expect(stop).toHaveBeenCalledWith(start.mock.calls[0]![0]);
});
