import { vi } from 'vitest';
import type { RemoteVoiceCallPushPayload, RemoteVoiceCallRequest } from '@cindy/device-link';
import { clearAccountCaches } from '../accountCacheReset';
import { api } from '../api';
import type { NaraRuntimeEvent } from '../net/runtimeContract';

export type VoicePushEvent = RemoteVoiceCallPushPayload['event'];

const createAudioNode = () => ({
  fftSize: 8,
  gain: { setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined },
  frequency: { value: 0 },
  connect: (next: unknown) => next,
  start: () => undefined,
  stop: vi.fn(),
});

export class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  private readonly madeAt = Date.now();
  readonly destination = createAudioNode();
  readonly audioWorklet = { addModule: async () => undefined };
  readonly starts: number[] = [];
  closed = false;

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  get currentTime(): number {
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
    ...createAudioNode(),
    buffer: null as unknown,
    start: (at = 0) => {
      this.starts.push(at);
    },
  });

  createAnalyser = createAudioNode;
  createGain = createAudioNode;
  createOscillator = createAudioNode;
  createMediaStreamSource = createAudioNode;
}

/** One second of silent 24 kHz 16-bit mono PCM. */
export const ONE_SECOND_PCM_BASE64 = btoa('\0'.repeat(48_000));

export const audioChunk = (itemId: string, seq = 0, done = true): VoicePushEvent => ({
  type: 'realtime-audio-chunk',
  itemId,
  seq,
  pcmBase64: ONE_SECOND_PCM_BASE64,
  sampleRate: 24_000,
  done,
});

export type VoiceRequestAnswer = (request: RemoteVoiceCallRequest, deviceId: string) => unknown;

export interface VoiceTestHarness {
  readonly contexts: FakeAudioContext[];
  readonly sent: RemoteVoiceCallRequest[];
  readonly sentCalls: Array<{ deviceId: string; request: RemoteVoiceCallRequest }>;
  readonly pushes: Map<string, (push: RemoteVoiceCallPushPayload) => void>;
  readonly appListeners: Set<(event: NaraRuntimeEvent) => void>;
  setAnswer(next: VoiceRequestAnswer): void;
  ops(): string[];
  callId(index?: number): string;
  push(callId: string, event: VoicePushEvent, inputGeneration?: number): void;
  tellApp(event: NaraRuntimeEvent): void;
  passed(ms: number): Promise<unknown>;
  teardown(stopActive?: () => void): Promise<void>;
}

export function setupVoiceTest(initialAnswer: VoiceRequestAnswer): VoiceTestHarness {
  vi.useFakeTimers();
  vi.stubGlobal('AudioContext', FakeAudioContext);
  FakeAudioContext.instances.length = 0;

  const sent: RemoteVoiceCallRequest[] = [];
  const sentCalls: Array<{ deviceId: string; request: RemoteVoiceCallRequest }> = [];
  const pushes = new Map<string, (push: RemoteVoiceCallPushPayload) => void>();
  const appListeners = new Set<(event: NaraRuntimeEvent) => void>();
  let answer = initialAnswer;

  vi.spyOn(api, 'voiceRequest').mockImplementation(async (deviceId, request) => {
    sent.push(request);
    sentCalls.push({ deviceId, request });
    return answer(request, deviceId);
  });
  vi.spyOn(api, 'onVoicePush').mockImplementation((_deviceId, id, listener) => {
    pushes.set(id, listener);
    return () => {
      if (pushes.get(id) === listener) pushes.delete(id);
    };
  });
  vi.spyOn(api, 'subscribeEvents').mockImplementation((listener) => {
    appListeners.add(listener);
    return () => {
      appListeners.delete(listener);
    };
  });

  const passed = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  return {
    contexts: FakeAudioContext.instances,
    sent,
    sentCalls,
    pushes,
    appListeners,
    setAnswer(next) {
      answer = next;
    },
    ops: () =>
      sent.map((request) => ('index' in request ? `${request.op} ${request.index}` : request.op)),
    callId: (index = 0) => (sent[index] as { callId: string }).callId,
    push(id, event, inputGeneration) {
      pushes.get(id)?.({ callId: id, event, inputGeneration });
    },
    tellApp(event) {
      for (const listener of [...appListeners]) listener(event);
    },
    passed,
    async teardown(stopActive) {
      answer = () => ({ ok: true });
      stopActive?.();
      clearAccountCaches();
      await passed(0);
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    },
  };
}
