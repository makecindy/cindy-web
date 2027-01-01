// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteVoiceCallPushPayload, RemoteVoiceCallRequest } from '@cindy/device-link';
import { api } from '../api';
import type { NaraRuntimeEvent } from '../net/runtimeContract';
import { getReplyReading, startReplyReading, stopReplyReading } from './replyReader';
import { voiceErrorKey } from './voiceErrors';

type Event = RemoteVoiceCallPushPayload['event'];

const contexts: FakeAudioContext[] = [];
class FakeAudioContext {
  private readonly madeAt = Date.now();
  readonly destination = {};
  readonly starts: number[] = [];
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
  createBufferSource = () => ({
    buffer: null,
    connect: () => undefined,
    start: (at: number) => this.starts.push(at),
  });
}

/** One second of silence. */
const SECOND = btoa('\0'.repeat(48_000));
const sound = (itemId: string, seq: number, done = true): Event => ({
  type: 'realtime-audio-chunk',
  itemId,
  seq,
  pcmBase64: SECOND,
  sampleRate: 24_000,
  done,
});

const reply = (messageId: string) => ({ deviceId: 'dev', sessionId: 's', messageId });

let sent: RemoteVoiceCallRequest[];
let answer: (request: RemoteVoiceCallRequest) => unknown;
let calls: Map<string, (push: RemoteVoiceCallPushPayload) => void>;
let tellApp: (event: NaraRuntimeEvent) => void;

/** A computer that is still speaking the first part. */
const soundless = (request: RemoteVoiceCallRequest): unknown => {
  if (request.op === 'open-reply') return { count: 2 };
  return request.op === 'read-segment' ? new Promise(() => undefined) : { ok: true };
};
const ops = () => sent.map((request) => ('index' in request ? `${request.op} ${request.index}` : request.op));
const push = (callId: string, event: Event) => calls.get(callId)?.({ callId, event });
const callId = () => (sent[0] as { callId: string }).callId;
const passed = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('AudioContext', FakeAudioContext);
  contexts.length = 0;
  sent = [];
  calls = new Map();
  answer = (request) => {
    if (request.op === 'open-reply') return { count: 2 };
    if (request.op === 'read-segment') push(request.callId, sound(String(request.index), 0));
    return { ok: true };
  };
  vi.spyOn(api, 'voiceRequest').mockImplementation(async (_deviceId, request) => {
    sent.push(request);
    return answer(request);
  });
  vi.spyOn(api, 'onVoicePush').mockImplementation((_deviceId, callId, listener) => {
    calls.set(callId, listener);
    return () => calls.delete(callId);
  });
  vi.spyOn(api, 'subscribeEvents').mockImplementation((listener) => {
    tellApp = listener;
    return () => undefined;
  });
});

afterEach(async () => {
  stopReplyReading();
  await passed(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('reading a reply aloud', () => {
  it('plays all parts one after another and then lets go of the computer', async () => {
    const onFailed = vi.fn();
    startReplyReading(reply('m-1'), onFailed);
    expect(getReplyReading()).toMatchObject({ address: { messageId: 'm-1' }, playing: false });

    await passed(100);
    expect(getReplyReading()?.playing).toBe(true);
    expect(ops()).toEqual(['open-reply', 'read-segment 0', 'read-segment 1']);
    expect(contexts[0]!.starts[1]! - contexts[0]!.starts[0]!).toBeCloseTo(1);

    await passed(2_500);
    expect(ops().at(-1)).toBe('end');
    expect(getReplyReading()).toBeNull();
    expect(contexts[0]!.closed).toBe(true);
    expect(calls.size).toBe(0);
    expect(onFailed).not.toHaveBeenCalled();
  });

  it('stops the first reply before it asks for a second one', async () => {
    let open!: (value: unknown) => void;
    answer = (request) =>
      request.op === 'open-reply' ? new Promise((resolve) => (open = resolve)) : { ok: true };
    startReplyReading(reply('m-1'), vi.fn());
    await passed(0);
    startReplyReading(reply('m-2'), vi.fn());
    await passed(0);

    expect(contexts.map(({ closed }) => closed)).toEqual([true, false]);
    expect(getReplyReading()?.address.messageId).toBe('m-2');
    expect(ops()).toEqual(['open-reply', 'end']);

    open({ count: 1 });
    await passed(0);
    expect(ops()).toEqual(['open-reply', 'end', 'end', 'open-reply']);
    expect(sent[3]).toMatchObject({ messageId: 'm-2' });
    open({ count: 1 });
  });

  it.each<[string, () => void]>([
    ['the page closes', () => window.dispatchEvent(new Event('pagehide'))],
    ['the computer is gone', () => tellApp({ type: 'link-closed', data: { deviceId: 'dev' } })],
    ['the browser is offline', () => tellApp({ type: 'status', data: { status: 'offline' } })],
    ['another voice conversation took over', () => push(callId(), { type: 'ended' })],
  ])('goes silent when %s', async (_why, happen) => {
    answer = soundless;
    startReplyReading(reply('m-1'), vi.fn());
    await passed(0);
    push(callId(), sound('0', 0, false));
    expect(getReplyReading()?.playing).toBe(true);

    happen();
    expect(getReplyReading()).toBeNull();
    expect(contexts[0]!.closed).toBe(true);
    expect(ops().at(-1)).toBe('end');
  });

  it('keeps going when another computer is gone', async () => {
    startReplyReading(reply('m-1'), vi.fn());
    tellApp({ type: 'link-closed', data: { deviceId: 'other' } });
    expect(getReplyReading()).not.toBeNull();
  });

  it('tells the computer that it still listens', async () => {
    answer = soundless;
    startReplyReading(reply('m-1'), vi.fn());
    await passed(30_000);
    expect(ops().filter((op) => op === 'ping')).toHaveLength(2);
  });

  it('fails when a piece of the sound is missing', async () => {
    const onFailed = vi.fn();
    answer = soundless;
    startReplyReading(reply('m-1'), onFailed);
    await passed(0);
    push(callId(), sound('0', 0, false));
    push(callId(), sound('0', 2));
    await passed(0);
    expect(onFailed).toHaveBeenCalledOnce();
    expect(getReplyReading()).toBeNull();
  });

  it.each([
    ['VOICE_CONVERSATION_BUSY', 'voice.busy'],
    ['VOICE_QUOTA_EXCEEDED', 'voice.quota'],
    ['VOICE_MODEL_UNAVAILABLE', 'voice.noModel'],
    ['VOICE_CALL_FAILED', null],
  ])('says why the computer refused: %s', async (tag, key) => {
    const onFailed = vi.fn();
    answer = (request) => {
      if (request.op !== 'open-reply') return { ok: true };
      throw Object.assign(new Error(`[IPC_ERROR] [${tag}] refused`), { code: 'IPC_ERROR' });
    };
    startReplyReading(reply('m-1'), onFailed);
    await passed(0);
    expect(voiceErrorKey(onFailed.mock.calls[0]![0])).toBe(key);
  });

  it('says that the quota ran out in the middle', async () => {
    const onFailed = vi.fn();
    answer = soundless;
    startReplyReading(reply('m-1'), onFailed);
    await passed(0);
    push(callId(), { type: 'error', text: 'quota' });
    expect(voiceErrorKey(onFailed.mock.calls[0]![0])).toBe('voice.quota');
  });
});
