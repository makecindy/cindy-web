// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteVoiceCallPushPayload, RemoteVoiceCallRequest } from '@cindy/device-link';
import { api } from '../api';
import type { NaraRuntimeEvent } from '../net/runtimeContract';
import { getReplyReading, startReplyReading } from './replyReader';
import {
  answerByVoice,
  endVoiceCall,
  getVoiceCall,
  interruptCall,
  isInVoiceCall,
  startVoiceCall,
  stayInCall,
  toggleCallMute,
} from './voiceCall';

type Event = RemoteVoiceCallPushPayload['event'];

const node = () => ({
  fftSize: 8,
  gain: { setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined },
  frequency: { value: 0 },
  connect: (next: unknown) => next,
  start: () => undefined,
  stop: vi.fn(),
});
const contexts: FakeAudioContext[] = [];
class FakeAudioContext {
  private readonly madeAt = Date.now();
  readonly destination = node();
  readonly audioWorklet = { addModule: async () => undefined };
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
  createBufferSource = node;
  createAnalyser = node;
  createGain = node;
  createOscillator = node;
  createMediaStreamSource = node;
}
let hear: (bytes: number) => void;
class FakeWorkletNode {
  readonly port = { onmessage: null as ((event: { data: ArrayBuffer }) => void) | null };
  constructor() {
    hear = (bytes) => this.port.onmessage?.({ data: new ArrayBuffer(bytes) });
  }
  connect = () => undefined;
}

interface FakeTrack {
  enabled: boolean;
  onended: (() => void) | null;
  stop: ReturnType<typeof vi.fn>;
}
let tracks: FakeTrack[];
let getUserMedia: ReturnType<typeof vi.fn>;
const openMicrophone = () => {
  const track: FakeTrack = { enabled: true, onended: null, stop: vi.fn() };
  tracks.push(track);
  return { getTracks: () => [track] };
};

const SECOND = btoa('\0'.repeat(48_000));
const sound = (itemId: string, done = true): Event => ({
  type: 'realtime-audio-chunk',
  itemId,
  seq: 0,
  pcmBase64: SECOND,
  sampleRate: 24_000,
  done,
});
const address = { threadId: 't', deviceId: 'dev', sessionId: 's', title: 'Task', locale: 'en' };

let sent: RemoteVoiceCallRequest[];
let answer: (request: RemoteVoiceCallRequest) => unknown;
let pushes: Map<string, (push: RemoteVoiceCallPushPayload) => void>;
let tellApp: ((event: NaraRuntimeEvent) => void)[];
let onPhone: boolean;
let hidden: boolean;

const passed = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const ops = () => sent.map(({ op }) => op);
const callId = () => [...pushes.keys()].at(-1)!;
const push = (event: Event) => pushes.get(callId())?.({ callId: callId(), event });
const start = async () => {
  startVoiceCall(address);
  await passed(0);
};
const refusal = (tag: string) => Object.assign(new Error(`[IPC_ERROR] [${tag}] no`), { code: 'IPC_ERROR' });
const hidePage = () => {
  hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  tracks = [];
  sent = [];
  pushes = new Map();
  tellApp = [];
  contexts.length = 0;
  onPhone = false;
  hidden = false;
  getUserMedia = vi.fn(async () => openMicrophone());
  vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia } });
  vi.stubGlobal('matchMedia', () => ({ matches: onPhone }));
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  answer = (request) =>
    request.op === 'start' ? { callId: request.callId, inputGeneration: 0, mode: 'realtime' } : { ok: true };
  vi.spyOn(api, 'voiceRequest').mockImplementation(async (_deviceId, request) => {
    sent.push(request);
    return answer(request);
  });
  vi.spyOn(api, 'onVoicePush').mockImplementation((_deviceId, id, listener) => {
    pushes.set(id, listener);
    return () => undefined;
  });
  vi.spyOn(api, 'subscribeEvents').mockImplementation((listener) => {
    tellApp.push(listener);
    return () => undefined;
  });
});

afterEach(async () => {
  endVoiceCall();
  endVoiceCall();
  await passed(0);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a voice call', () => {
  it('asks for the microphone once, in the click, and shows itself before it is on', async () => {
    expect(getUserMedia).not.toHaveBeenCalled();
    startVoiceCall(address);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getVoiceCall()).toMatchObject({ phase: 'connecting', address });
    expect(ops()).toEqual([]);
    await passed(0);
    expect(getVoiceCall()).toMatchObject({ phase: 'listening' });
    expect(ops()).toEqual(['start']);
  });

  const ends: [string, () => void, string | null][] = [
    ['you hang up', endVoiceCall, null],
    ['the computer hangs up', () => push({ type: 'ended' }), null],
    ['the computer fails', () => push({ type: 'error', text: 'x' }), 'voiceCall.error.connection'],
    ['the quota runs out', () => push({ type: 'error', text: 'quota' }), 'voice.quota'],
    [
      'the connection is lost',
      () => tellApp.forEach((tell) => tell({ type: 'link-closed', data: { deviceId: 'dev' } } as never)),
      'voiceCall.error.offline',
    ],
    ['the microphone is unplugged', () => tracks[0]!.onended?.(), 'voiceCall.error.microphone'],
    ['the page closes', () => window.dispatchEvent(new Event('pagehide')), null],
    ['a phone hides the page', () => ((onPhone = true), hidePage()), 'voiceCall.error.background'],
    [
      'you say so',
      () => push({ type: 'realtime-utterance', itemId: 'i', text: 'Hang up.', question: false }),
      null,
    ],
  ];
  it.each(ends)('lets go of the microphone when %s', async (_name, end, problem) => {
    await start();
    expect(tracks[0]!.stop).not.toHaveBeenCalled();
    end();
    expect(tracks[0]!.stop).toHaveBeenCalledTimes(1);
    expect(contexts[0]!.closed).toBe(true);
    expect(isInVoiceCall()).toBe(false);
    expect(getVoiceCall()?.problem ?? null).toBe(problem);
    expect(ops()).toEqual(['start', 'end']);
    const before = sent.length;
    hear(2_560);
    await passed(60_000);
    expect(sent.length).toBe(before);
  });

  it('goes on in a hidden page of a computer', async () => {
    await start();
    hidePage();
    expect(isInVoiceCall()).toBe(true);
  });

  it('lets go of a microphone that is allowed after hanging up, and does not call', async () => {
    let allow: (stream: unknown) => void = () => undefined;
    getUserMedia.mockReturnValue(new Promise((resolve) => (allow = resolve)));
    await start();
    endVoiceCall();
    allow(openMicrophone());
    await passed(0);
    expect(tracks[0]!.stop).toHaveBeenCalledTimes(1);
    expect(ops()).toEqual([]);
  });

  it('ends again once the computer has started a call that is already over', async () => {
    let started: (value: unknown) => void = () => undefined;
    answer = ({ op }) => (op === 'start' ? new Promise((resolve) => (started = resolve)) : { ok: true });
    await start();
    endVoiceCall();
    expect(ops()).toEqual(['start', 'end']);
    started({ inputGeneration: 0 });
    await passed(0);
    expect(ops()).toEqual(['start', 'end', 'end']);
    expect(getVoiceCall()).toBeNull();
  });

  it.each([
    ['VOICE_CONVERSATION_BUSY', 'voice.busy'],
    ['VOICE_QUOTA_EXCEEDED', 'voice.quota'],
    ['VOICE_MODEL_UNAVAILABLE', 'voice.noModel'],
    ['VOICE_CALL_FAILED', 'voiceCall.error.connection'],
  ])('tells why the computer refuses with %s', async (tag, problem) => {
    answer = ({ op }) => {
      if (op === 'start') throw refusal(tag);
      return { ok: true };
    };
    await start();
    expect(getVoiceCall()).toMatchObject({ phase: 'ended', problem });
    expect(tracks[0]!.stop).toHaveBeenCalled();
  });

  it('tells when the browser refuses the microphone, and does not call', async () => {
    getUserMedia.mockRejectedValue(new DOMException('no', 'NotAllowedError'));
    await start();
    expect(getVoiceCall()?.problem).toBe('voiceCall.error.permission');
    expect(ops()).toEqual([]);
  });

  it('ends when the computer stops answering', async () => {
    await start();
    answer = () => {
      throw new Error('timeout');
    };
    await passed(15_000);
    expect(isInVoiceCall()).toBe(true);
    await passed(15_000);
    expect(tracks[0]!.stop).toHaveBeenCalled();
  });

  it('stops a reply that is being read aloud', async () => {
    startReplyReading({ deviceId: 'dev', sessionId: 's', messageId: 'm' }, () => undefined);
    expect(getReplyReading()).not.toBeNull();
    await start();
    expect(getReplyReading()).toBeNull();
  });

  it('sends one piece of sound at a time and drops what is too old', async () => {
    await start();
    let next: (value: unknown) => void = () => undefined;
    answer = () => new Promise((resolve) => (next = resolve));
    for (let i = 0; i < 20; i += 1) hear(2_560);
    expect(ops()).toEqual(['start', 'audio']);
    next({ ok: true });
    await passed(0);
    const sizes = sent.flatMap((request) => (request.op === 'audio' ? [atob(request.pcmBase64).length] : []));
    expect(sizes).toEqual([2_560, 15_360]);
  });

  it('sends nothing while muted, and carries on with the new round of the computer', async () => {
    await start();
    answer = (request) => (request.op === 'set-muted' ? { inputGeneration: request.muted ? 1 : 2 } : { ok: true });
    toggleCallMute();
    expect(tracks[0]!.enabled).toBe(false);
    expect(getVoiceCall()?.muted).toBe(true);
    hear(2_560);
    await passed(0);
    expect(ops()).toEqual(['start', 'set-muted']);
    toggleCallMute();
    await passed(0);
    expect(tracks[0]!.enabled).toBe(true);
    hear(2_560);
    expect(sent.at(-1)).toMatchObject({ op: 'audio', inputGeneration: 2 });
  });

  it('tells how far it was heard when you interrupt, and plays no more of it', async () => {
    await start();
    push(sound('a', false));
    expect(getVoiceCall()?.phase).toBe('speaking');
    await passed(600);
    interruptCall();
    expect(sent.at(-1)).toMatchObject({ op: 'interrupt', position: { itemId: 'a', playedMs: 500 } });
    push(sound('a'));
    expect(getVoiceCall()?.phase).toBe('listening');
    push(sound('b'));
    expect(getVoiceCall()?.phase).toBe('speaking');
    await passed(1_500);
    expect(getVoiceCall()?.phase).toBe('listening');
  });

  it('gives an open question of the same task what you say', async () => {
    const receive = vi.fn();
    const elsewhere = answerByVoice('other', receive);
    await start();
    expect(ops()).toEqual(['start']);
    elsewhere();
    const close = answerByVoice('t', receive);
    expect(sent.at(-1)).toMatchObject({ op: 'set-question', pending: true });
    push({ type: 'realtime-utterance', itemId: 'i', text: ' Yes ', question: true });
    expect(receive).toHaveBeenCalledExactlyOnceWith('Yes');
    close();
    expect(sent.at(-1)).toMatchObject({ op: 'set-question', pending: false });
  });

  it('leaves a little after a goodbye, unless you stay', async () => {
    await start();
    const bye: Event = { type: 'realtime-utterance', itemId: 'i', text: 'Bye!', question: false };
    push(bye);
    expect(getVoiceCall()?.leavesAt).not.toBeNull();
    stayInCall();
    await passed(6_000);
    expect(isInVoiceCall()).toBe(true);
    push(bye);
    await passed(5_000);
    expect(isInVoiceCall()).toBe(false);
  });
});

describe('the microphone worklet', () => {
  it.each([48_000, 44_100, 8_000])('makes 16 kHz sound out of %i Hz', async (rate) => {
    vi.resetModules();
    const pieces: Int16Array[] = [];
    let Capture!: new () => { process: (inputs: Float32Array[][]) => boolean };
    vi.stubGlobal('sampleRate', rate);
    vi.stubGlobal(
      'AudioWorkletProcessor',
      class {
        port = { postMessage: (buffer: ArrayBuffer) => pieces.push(new Int16Array(buffer)) };
      },
    );
    vi.stubGlobal('registerProcessor', (_name: string, made: typeof Capture) => (Capture = made));
    // @ts-expect-error A worklet has no types.
    await import('./captureWorklet.js');
    const capture = new Capture();
    for (let i = 0; i < rate; i += 100) capture.process([[new Float32Array(100).fill(0.5)]]);
    expect(pieces.length).toBe(12);
    for (const value of pieces.flatMap((piece) => [...piece])) expect(Math.abs(value - 16_384)).toBeLessThan(2);
  });
});
