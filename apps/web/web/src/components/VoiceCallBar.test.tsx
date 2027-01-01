// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import { hasUnsentFormOrModal } from '../app/useAppLifecycle';
import { I18nProvider } from '../i18n';
import type { UnifiedThread } from '../types';
import { useVoiceAccess } from '../voice/useVoiceAccess';
import * as voiceCall from '../voice/voiceCall';
import { VoiceCallBar } from './VoiceCallBar';
import { VoiceCallButton } from './VoiceCallButton';

const call: voiceCall.VoiceCall = {
  address: { threadId: 't', deviceId: 'dev', sessionId: 's', title: 'Fix the build', locale: 'en' },
  phase: 'listening',
  startedAt: 0,
  muted: false,
  words: null,
  canFinish: false,
  reconnecting: null,
  leavesAt: null,
  problem: null,
};
const onOpenThread = vi.fn();
let container: HTMLDivElement;
let root: Root;

const render = (ui: React.ReactNode) => act(async () => root.render(<I18nProvider>{ui}</I18nProvider>));
const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`[aria-label="${label}"], [title="${label}"]`);

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  vi.spyOn(voiceCall, 'getCallLevel').mockReturnValue(0);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

it('shows a running call, leads to its task, and ends it when the account goes away', async () => {
  vi.spyOn(voiceCall, 'getVoiceCall').mockReturnValue(call);
  const end = vi.spyOn(voiceCall, 'endVoiceCall').mockImplementation(() => undefined);
  await render(<VoiceCallBar key="a" onOpenThread={onOpenThread} />);
  expect(container.textContent).toContain('Fix the build');
  expect(container.textContent).toContain('Listening');
  button('Open conversation')!.click();
  expect(onOpenThread).toHaveBeenCalledExactlyOnceWith('t');
  expect(end).not.toHaveBeenCalled();
  await render(<VoiceCallBar key="b" onOpenThread={onOpenThread} />);
  expect(end).toHaveBeenCalledTimes(1);
});

it('tells why a call ended and calls again', async () => {
  vi.spyOn(voiceCall, 'getVoiceCall').mockReturnValue({ ...call, phase: 'ended', problem: 'voice.quota' });
  const start = vi.spyOn(voiceCall, 'startVoiceCall').mockImplementation(() => undefined);
  await render(<VoiceCallBar onOpenThread={onOpenThread} />);
  expect(container.textContent).toContain('Voice quota used up.');
  expect(button('End call')).toBeNull();
  button('Reconnect')!.click();
  expect(start).toHaveBeenCalledExactlyOnceWith(call.address);
});

it('holds back automatic updates until the call is over', async () => {
  const shown = vi.spyOn(voiceCall, 'getVoiceCall').mockReturnValue({ ...call, phase: 'connecting' });
  await render(<VoiceCallBar key="on" onOpenThread={onOpenThread} />);
  expect(hasUnsentFormOrModal()).toBe(true);
  shown.mockReturnValue({ ...call, phase: 'ended', problem: 'voice.quota' });
  await render(<VoiceCallBar key="over" onOpenThread={onOpenThread} />);
  expect(hasUnsentFormOrModal()).toBe(false);
});

const thread = {
  id: 't',
  executorId: 'dev',
  sessionId: 's',
  companionId: 'bot',
  companionRole: 'canonical',
  isBuddyThread: true,
} as unknown as UnifiedThread;
function Composer() {
  const voice = useVoiceAccess(thread, 'a', true);
  return voice?.canCall ? <VoiceCallButton voice={voice} threadId="t" title="Nara" /> : null;
}

it.each([
  [{ available: true }, true],
  [{ available: false, reason: 'busy' }, true],
  [{ available: false, reason: 'model_unavailable', readAloud: true }, false],
])('offers a call where the computer answers %o: %s', async (probe, offered) => {
  vi.spyOn(api, 'voiceRequest').mockResolvedValue(probe);
  const start = vi.spyOn(voiceCall, 'startVoiceCall').mockImplementation(() => undefined);
  await render(<Composer />);
  expect(button('Start voice call') !== null).toBe(offered);
  if (!offered) return;
  expect(start).not.toHaveBeenCalled();
  button('Start voice call')!.click();
  expect(start).toHaveBeenCalledExactlyOnceWith({
    threadId: 't',
    deviceId: 'dev',
    sessionId: 's',
    botId: 'bot',
    title: 'Nara',
    locale: 'en',
  });
});
