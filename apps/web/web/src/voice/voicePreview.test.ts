// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteVoiceCallPushPayload, RemoteVoiceCallRequest } from '@cindy/device-link';
import { api } from '../api';
import type { NaraRuntimeEvent } from '../net/runtimeContract';
import { startReplyReading, stopReplyReading } from './replyReader';
import { endVoiceCall, startVoiceCall } from './voiceCall';
import { getVoicePreview, startVoicePreview, stopVoicePreview } from './voicePreview';

type Event = RemoteVoiceCallPushPayload['event'];

const contexts: FakeAudioContext[] = [];
class FakeAudioContext {
  private readonly madeAt = Date.now();
  readonly destination = {};
  closed = false;
  constructor() {
    contexts.push(this);
  }
  get currentTime() {
    return (Date.now() - this.madeAt) / 1_000;
  }
  resume = async () => undefined;
  close = async () => {
    this.closed = true;
  };
  createBuffer = (_channels: number, length: number, rate: number) => ({
    duration: length / rate,
    getChannelData: () => new Float32Array(length),
  });
  createAnalyser = () => ({ fftSize: 4, connect: () => undefined });
  createBufferSource = () => ({ buffer: null, connect: () => undefined, start: () => undefined });
}

const SECOND = btoa('\0'.repeat(48_000));
const SELECTION = { providerId: 'cindy', model: 'realtime', voice: 'marin' } as never;
let finish = (_value: unknown) => {};
const silent = (request: RemoteVoiceCallRequest) => {
  if (request.op === 'preview-voice') return new Promise((resolve) => (finish = resolve));
  finish({ ok: true });
  return { ok: true };
};

let sent: RemoteVoiceCallRequest[];
let answer: (request: RemoteVoiceCallRequest) => unknown;
let calls: Map<string, (push: RemoteVoiceCallPushPayload) => void>;
let tellApp: (event: NaraRuntimeEvent) => void;

const sound = (itemId: string, seq: number, done: boolean): Event => ({
  type: 'realtime-audio-chunk',
  itemId,
  seq,
  pcmBase64: SECOND,
  sampleRate: 24_000,
  done,
});
const ops = () => sent.map(({ op }) => op);
const push = (callId: string, event: Event) => calls.get(callId)?.({ callId, event });
const callId = (index = 0) => (sent[index] as { callId: string }).callId;
const passed = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const play = (id: string, onFailed = vi.fn()) => {
  startVoicePreview('dev', id, SELECTION, 'Hello', onFailed);
  return onFailed;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('AudioContext', FakeAudioContext);
  contexts.length = 0;
  sent = [];
  calls = new Map();
  answer = (request) => {
    if (request.op === 'preview-voice') {
      push(request.callId, sound(request.callId, 0, false));
      push(request.callId, sound(request.callId, 1, true));
    }
    return { ok: true };
  };
  vi.spyOn(api, 'voiceRequest').mockImplementation(async (_deviceId, request) => {
    sent.push(request);
    return answer(request);
  });
  vi.spyOn(api, 'onVoicePush').mockImplementation((_deviceId, id, listener) => {
    calls.set(id, listener);
    return () => calls.delete(id);
  });
  vi.spyOn(api, 'subscribeEvents').mockImplementation((listener) => {
    tellApp = listener;
    return () => undefined;
  });
});

afterEach(async () => {
  stopVoicePreview();
  stopReplyReading();
  endVoiceCall();
  await passed(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('listening to a voice', () => {
  it('plays to the end and leaves nothing to release', async () => {
    const onFailed = play('marin');
    expect(getVoicePreview()).toEqual({ id: 'marin', playing: false });
    await passed(100);
    expect(getVoicePreview()).toEqual({ id: 'marin', playing: true });
    expect(sent).toEqual([
      { op: 'preview-voice', callId: callId(), selection: SELECTION, text: 'Hello' },
    ]);
    await passed(3_000);
    expect(getVoicePreview()).toBeNull();
    expect(contexts[0]!.closed).toBe(true);
    expect(calls.size).toBe(0);
    expect(ops()).toEqual(['preview-voice']);
    expect(onFailed).not.toHaveBeenCalled();
  });

  it('ends the first voice before it asks for the next one', async () => {
    answer = (request) => (request.op === 'end' ? { ok: true } : silent(request));
    play('marin');
    await passed(0);
    play('cedar');
    await passed(0);
    expect(contexts.map(({ closed }) => closed)).toEqual([true, false]);
    expect(getVoicePreview()?.id).toBe('cedar');
    expect(ops()).toEqual(['preview-voice', 'end']);
    finish({ ok: true });
    await passed(0);
    expect(ops()).toEqual(['preview-voice', 'end', 'end', 'preview-voice']);
    finish({ ok: true });
  });

  it.each<[string, () => void]>([
    ['the page closes', () => window.dispatchEvent(new Event('pagehide'))],
    ['the computer is gone', () => tellApp({ type: 'link-closed', data: { deviceId: 'dev' } })],
    ['a reply is read', () => startReplyReading({ deviceId: 'dev', sessionId: 's', messageId: 'm' }, vi.fn())],
    ['a call starts', () => void startVoiceCall({ deviceId: 'dev', sessionId: 's' } as never)],
  ])('goes quiet and tells the computer when %s', async (_why, happen) => {
    answer = silent;
    play('marin');
    await passed(0);
    const first = callId();
    happen();
    await passed(0);
    expect(contexts[0]!.closed).toBe(true);
    expect(getVoicePreview()).toBeNull();
    expect(sent).toContainEqual({ op: 'end', callId: first });
  });

  it('fails when no sound arrives in time', async () => {
    answer = silent;
    const onFailed = play('marin');
    await passed(44_000);
    expect(onFailed).not.toHaveBeenCalled();
    await passed(1_500);
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(getVoicePreview()).toBeNull();
  });

  it('fails when a part of the sound is missing, and ignores other sounds', async () => {
    answer = silent;
    const onFailed = play('marin');
    await passed(0);
    push(callId(), sound('another', 5, true));
    push(callId(), sound(callId(), 0, false));
    expect(onFailed).not.toHaveBeenCalled();
    push(callId(), sound(callId(), 2, true));
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(contexts[0]!.closed).toBe(true);
  });

  it('passes on why the computer refused', async () => {
    const refused = new Error('VOICE_QUOTA_EXCEEDED');
    answer = () => Promise.reject(refused);
    const onFailed = play('marin');
    await passed(0);
    expect(onFailed).toHaveBeenCalledWith(refused);
  });
});
