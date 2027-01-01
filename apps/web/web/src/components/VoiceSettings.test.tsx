// @vitest-environment jsdom
import type { RemoteVoiceCallRequest } from '@cindy/device-link';
import { act, type ComponentProps, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import { createDemoVoiceSettings } from '../dev/demoVoiceSettings';
import { I18nProvider } from '../i18n';
import { resolveShortcutBindings } from '../shortcuts';
import type { RunnerDevice } from '../types';
import { SettingsView } from './SettingsView';
import { getVoicePreview } from '../voice/voicePreview';
import { BuddyVoice, VoiceSettings } from './VoiceSettings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const device = (deviceId: string, online = true) =>
  ({ deviceId, name: deviceId, online, remoteControlEnabled: true }) as RunnerDevice;

let container: HTMLDivElement;
let root: Root;
/** What each computer answers. */
let computers: Record<string, (request: RemoteVoiceCallRequest) => unknown>;
const voiceRequest = vi.fn();

const render = (ui: ReactNode) =>
  act(async () => root.render(<I18nProvider initialLocale="en">{ui}</I18nProvider>));
const field = (label: string) =>
  container.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)!;
const choose = (label: string, value: string) =>
  act(async () => {
    const select = field(label);
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  computers = { a: createDemoVoiceSettings() };
  voiceRequest.mockReset().mockImplementation(async (deviceId, request) => computers[deviceId]!(request));
  vi.spyOn(api, 'voiceRequest').mockImplementation(voiceRequest);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

it('shows what the chosen model costs and saves each choice at once', async () => {
  await render(<VoiceSettings runners={[device('a')]} />);
  expect(container.textContent).toContain('Cindy Realtime · About $0.03–0.06 / min');
  await choose('Realtime voice: Model', 'pro');
  expect(voiceRequest).toHaveBeenLastCalledWith('a', {
    op: 'set-settings',
    scope: 'global',
    realtimeTier: 'pro',
  });
  expect(container.textContent).toContain('Cindy Realtime Pro · About $0.10–0.20 / min');
  await choose('Realtime voice: Voice', 'cedar');
  expect(field('Realtime voice: Voice').value).toBe('cedar');
});

it('asks for a voice when the speech model does not name one', async () => {
  await render(<VoiceSettings runners={[device('a')]} />);
  await choose('Read replies aloud: Model', JSON.stringify(['elevenlabs', '', 'eleven_v3']));
  expect(voiceRequest).toHaveBeenCalledWith('a', {
    op: 'set-settings',
    scope: 'global',
    speechSelection: expect.objectContaining({ modelId: 'eleven_v3', voice: 'rachel' }),
  });
  expect(field('Read replies aloud: Voice').value).toBe('rachel');
});

it('restores the defaults after asking once more', async () => {
  await render(<VoiceSettings runners={[device('a')]} />);
  expect(field('Restore defaults')).toBeNull();
  await choose('Voice conversation: Mode', 'speech');
  await act(async () => field('Restore defaults').click());
  expect(field('Voice conversation: Mode').value).toBe('speech');
  await act(async () => container.querySelector<HTMLButtonElement>('.nara-mcp-confirm')!.click());
  expect(field('Voice conversation: Mode').value).toBe('realtime');
});

it('keeps the old choice and says so when saving fails', async () => {
  await render(<VoiceSettings runners={[device('a')]} />);
  voiceRequest.mockRejectedValue(new Error('offline'));
  await choose('Voice conversation: Mode', 'speech');
  expect(container.querySelector('[role="alert"]')!.textContent).toBe(
    'Could not save voice settings. Try again.',
  );
  expect(field('Voice conversation: Mode').value).toBe('realtime');
});

it('tells when a computer is too old, and lets another one be chosen', async () => {
  computers.b = computers.a!;
  computers.a = () => {
    throw Object.assign(new Error('no'), { code: 'CHANNEL_NOT_ALLOWED' });
  };
  await render(<VoiceSettings runners={[device('a'), device('b'), device('c', false)]} />);
  expect(container.textContent).toContain('Update Cindy on “a”');
  expect([...field('Computer').options].map((option) => option.value)).toEqual(['a', 'b']);
  await choose('Computer', 'b');
  expect(field('Voice conversation: Mode')).not.toBeNull();
});

it('gives a buddy a voice of its own, and hides where there is none to give', async () => {
  await render(<BuddyVoice deviceId="a" botId="bot" />);
  expect(field('Voice: Voice').options[0]!.textContent).toBe('Follow global · Marin');
  await choose('Voice: Voice', 'sage');
  expect(voiceRequest).toHaveBeenLastCalledWith('a', {
    op: 'set-settings',
    botId: 'bot',
    override: expect.objectContaining({ realtimeVoice: 'sage' }),
  });
  expect(field('Voice: Voice').value).toBe('sage');
  computers.b = () => ({ models: [] });
  await render(<BuddyVoice key="b" deviceId="b" botId="bot" />);
  expect(container.textContent).toBe('');
});

it('lets a buddy leave a mode that has no model on its computer', async () => {
  const demo = computers.a!;
  computers.a = async (request) => ({
    ...((await demo(request)) as object),
    speechModels: [],
    resolvedSpeechDefault: null,
    globalSpeechSelection: null,
  });
  await render(<BuddyVoice deviceId="a" botId="bot" />);
  await choose('Voice: Mode', 'speech');
  expect(field('Voice: Voice')).toBeNull();
  await choose('Voice: Mode', 'default');
  expect(field('Voice: Voice').options[0]!.textContent).toBe('Follow global · Marin');
});

it('has its own section in the settings', async () => {
  HTMLElement.prototype.scrollTo ??= () => {};
  const onSectionChange = vi.fn();
  const props = {
    runners: [device('a')],
    bindings: resolveShortcutBindings({}),
    overrides: {},
    onSectionChange,
    onRecordingChange: () => undefined,
  } as unknown as ComponentProps<typeof SettingsView>;
  await render(<SettingsView {...props} section="voice" />);
  expect(field('Voice conversation: Mode')).not.toBeNull();
  const tab = [...container.querySelectorAll('button')].find((each) => each.textContent === 'Voice')!;
  await act(async () => tab.click());
  expect(onSectionChange).toHaveBeenCalledWith('voice');
});

const listening = () => {
  vi.stubGlobal(
    'AudioContext',
    class {
      currentTime = 0;
      resume = async () => undefined;
      close = async () => undefined;
    },
  );
  const demo = createDemoVoiceSettings(undefined, true);
  let finish = (_value: unknown) => {};
  return (request: RemoteVoiceCallRequest) => {
    if (request.op === 'preview-voice') return new Promise((resolve) => (finish = resolve));
    if (request.op === 'end') return finish({ ok: true });
    return demo(request);
  };
};
const option = (name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('.nara-voice-option-name')].find(
    (button) => button.textContent === name,
  )!;

it('plays a voice before it is chosen, and stops once another one is', async () => {
  computers.a = listening();
  await render(<VoiceSettings runners={[device('a')]} />);
  await act(async () => field('Realtime voice: Voice').click());
  expect(field('Preview Cedar').title).toContain('usage');
  const described = field('Realtime voice: Voice').getAttribute('aria-describedby')!;
  expect(document.getElementById(described)!.textContent).toBe('Marin');
  await act(async () => field('Preview Cedar').click());
  expect(voiceRequest).toHaveBeenLastCalledWith('a', {
    op: 'preview-voice',
    callId: expect.any(String),
    selection: expect.objectContaining({ voice: 'cedar' }),
    text: expect.stringContaining('Hello'),
  });
  expect(option('Marin').getAttribute('aria-pressed')).toBe('true');
  expect(container.querySelector('[aria-label="Stop"], [aria-label^="Stop"]')).not.toBeNull();
  await act(async () => option('Cedar').click());
  expect(getVoicePreview()).toBeNull();
  expect(option('Cedar').getAttribute('aria-pressed')).toBe('true');
  vi.unstubAllGlobals();
});

it('stops the voice when the page is left', async () => {
  computers.a = listening();
  await render(<BuddyVoice deviceId="a" botId="bot" />);
  await act(async () => field('Voice: Voice').click());
  await act(async () => field('Preview Follow global · Marin').click());
  expect(voiceRequest).toHaveBeenLastCalledWith(
    'a',
    expect.objectContaining({ selection: expect.objectContaining({ voice: 'marin' }) }),
  );
  expect(getVoicePreview()).not.toBeNull();
  await render(null);
  expect(getVoicePreview()).toBeNull();
  vi.unstubAllGlobals();
});

it('keeps playing when another list of voices is closed', async () => {
  computers.a = listening();
  await render(<VoiceSettings runners={[device('a')]} />);
  await act(async () => field('Read replies aloud: Voice').click());
  await act(async () => field('Realtime voice: Voice').click());
  await act(async () => field('Preview Cedar').click());
  await act(async () => field('Read replies aloud: Voice').click());
  expect(getVoicePreview()).not.toBeNull();
  await act(async () => field('Realtime voice: Voice').click());
  expect(getVoicePreview()).toBeNull();
  vi.unstubAllGlobals();
});
