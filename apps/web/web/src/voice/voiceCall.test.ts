// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { syncAccountCacheScope } from '../accountCacheReset';
import { CallAudio } from './callAudio';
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
import {
  audioChunk,
  setupVoiceTest,
  type VoicePushEvent,
  type VoiceTestHarness,
} from './voiceTestHarness';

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

let voice: VoiceTestHarness;
let tracks: FakeTrack[];
let getUserMedia: ReturnType<typeof vi.fn>;
let onPhone: boolean;
let hidden: boolean;

const openMicrophone = () => {
  const track: FakeTrack = { enabled: true, onended: null, stop: vi.fn() };
  tracks.push(track);
  return { getTracks: () => [track] };
};

const address = { threadId: 't', deviceId: 'dev', sessionId: 's', title: 'Task', locale: 'en' };
const activeCallId = () => [...voice.pushes.keys()].at(-1)!;
const push = (event: VoicePushEvent, inputGeneration?: number) =>
  voice.push(activeCallId(), event, inputGeneration);
const start = async (target = address) => {
  startVoiceCall(target);
  await voice.passed(0);
};
const refusal = (tag: string) =>
  Object.assign(new Error(`[IPC_ERROR] [${tag}] no`), { code: 'IPC_ERROR' });
const hidePage = () => {
  hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  syncAccountCacheScope('', '');
  voice = setupVoiceTest((request) =>
    request.op === 'start' ? { callId: request.callId, inputGeneration: 0, mode: 'realtime' } : { ok: true },
  );
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  tracks = [];
  onPhone = false;
  hidden = false;
  getUserMedia = vi.fn(async () => openMicrophone());
  vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia } });
  vi.stubGlobal('matchMedia', () => ({ matches: onPhone }));
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
});

afterEach(async () => {
  syncAccountCacheScope('', '');
  await voice.teardown(() => {
    endVoiceCall();
    endVoiceCall();
  });
});

describe('a voice call', () => {
  it('asks for the microphone once, in the click, and shows itself before it is on', async () => {
    expect(getUserMedia).not.toHaveBeenCalled();
    startVoiceCall(address);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getVoiceCall()).toMatchObject({ phase: 'connecting', address });
    expect(voice.ops()).toEqual([]);
    await voice.passed(0);
    expect(getVoiceCall()).toMatchObject({ phase: 'listening' });
    expect(voice.ops()).toEqual(['start']);
  });

  const ends: [string, () => void, string | null][] = [
    ['you hang up', endVoiceCall, null],
    ['the computer hangs up', () => push({ type: 'ended' }), null],
    ['the computer fails', () => push({ type: 'error', text: 'x' }), 'voiceCall.error.connection'],
    ['the quota runs out', () => push({ type: 'error', text: 'quota' }), 'voice.quota'],
    [
      'the connection is lost',
      () => voice.tellApp({ type: 'link-closed', data: { deviceId: 'dev' } } as never),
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
    expect(voice.contexts[0]!.closed).toBe(true);
    expect(isInVoiceCall()).toBe(false);
    expect(getVoiceCall()?.problem ?? null).toBe(problem);
    expect(voice.ops()).toEqual(['start', 'end']);
    const before = voice.sent.length;
    hear(2_560);
    await voice.passed(60_000);
    expect(voice.sent.length).toBe(before);
  });

  it('stops silently on account switch or sign-out and clears ended error banners', async () => {
    syncAccountCacheScope('global:alice:org-1', '["global","alice"]');
    await start();
    const sentBeforeReset = voice.sent.length;

    syncAccountCacheScope('', '');
    voice.tellApp({ type: 'status', data: { status: 'stopped' } });
    expect(tracks[0]!.stop).toHaveBeenCalledTimes(1);
    expect(voice.contexts[0]!.closed).toBe(true);
    expect(isInVoiceCall()).toBe(false);
    expect(getVoiceCall()).toBeNull();
    expect(voice.pushes.size).toBe(0);
    expect(voice.appListeners.size).toBe(0);
    expect(voice.sent).toHaveLength(sentBeforeReset);

    // Also clears an already-ended error banner when switching orgs.
    syncAccountCacheScope('global:alice:org-1', '["global","alice"]');
    await start();
    push({ type: 'error', text: 'quota' });
    expect(getVoiceCall()).toMatchObject({ phase: 'ended', problem: 'voice.quota' });
    syncAccountCacheScope('global:alice:org-2', '["global","alice"]');
    expect(getVoiceCall()).toBeNull();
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
    await voice.passed(0);
    expect(tracks[0]!.stop).toHaveBeenCalledTimes(1);
    expect(voice.ops()).toEqual([]);
  });

  it('ends again once the computer has started a call that is already over', async () => {
    let started: (value: unknown) => void = () => undefined;
    voice.setAnswer(({ op }) => (op === 'start' ? new Promise((resolve) => (started = resolve)) : { ok: true }));
    await start();
    endVoiceCall();
    expect(voice.ops()).toEqual(['start', 'end']);
    started({ inputGeneration: 0 });
    await voice.passed(0);
    expect(voice.ops()).toEqual(['start', 'end', 'end']);
    expect(getVoiceCall()).toBeNull();
  });

  it.each([
    ['VOICE_CONVERSATION_BUSY', 'voice.busy'],
    ['VOICE_QUOTA_EXCEEDED', 'voice.quota'],
    ['VOICE_MODEL_UNAVAILABLE', 'voice.noModel'],
    ['VOICE_CALL_FAILED', 'voiceCall.error.connection'],
  ])('tells why the computer refuses with %s', async (tag, problem) => {
    voice.setAnswer(({ op }) => {
      if (op === 'start') throw refusal(tag);
      return { ok: true };
    });
    await start();
    expect(getVoiceCall()).toMatchObject({ phase: 'ended', problem });
    expect(tracks[0]!.stop).toHaveBeenCalled();
  });

  it('tells when the browser refuses the microphone, and does not call', async () => {
    getUserMedia.mockRejectedValue(new DOMException('no', 'NotAllowedError'));
    await start();
    expect(getVoiceCall()?.problem).toBe('voiceCall.error.permission');
    expect(voice.ops()).toEqual([]);
  });

  it('ends when the computer stops answering', async () => {
    await start();
    voice.setAnswer(() => {
      throw new Error('timeout');
    });
    await voice.passed(15_000);
    expect(isInVoiceCall()).toBe(true);
    await voice.passed(15_000);
    expect(tracks[0]!.stop).toHaveBeenCalled();
  });

  it('stops a reply that is being read aloud', async () => {
    startReplyReading({ deviceId: 'dev', sessionId: 's', messageId: 'm' }, () => undefined);
    expect(getReplyReading()).not.toBeNull();
    await start();
    expect(getReplyReading()).toBeNull();
  });

  it('calls only once the computer let go of the reply it was reading', async () => {
    let release: (value: unknown) => void = () => undefined;
    let ends = 0;
    voice.setAnswer(({ op }) => {
      if (op === 'open-reply') return { count: 1 };
      if (op === 'end' && ++ends === 1) return new Promise((resolve) => (release = resolve));
      return { inputGeneration: 0 };
    });
    startReplyReading({ deviceId: 'dev', sessionId: 's', messageId: 'm' }, () => undefined);
    await voice.passed(0);
    await start();
    expect(voice.ops()).toEqual(['open-reply', 'read-segment 0', 'end']);
    release({ ok: true });
    await voice.passed(0);
    expect(voice.ops()).toEqual(['open-reply', 'read-segment 0', 'end', 'start']);
    expect(getVoiceCall()?.phase).toBe('listening');
  });

  it('calls another computer immediately even if the first computer hangs on release', async () => {
    voice.setAnswer((request, deviceId) => {
      if (deviceId === 'dev-a' && request.op === 'end') return new Promise(() => undefined);
      return request.op === 'start'
        ? { callId: request.callId, inputGeneration: 0, mode: 'realtime' }
        : { ok: true };
    });
    await start({ ...address, deviceId: 'dev-a' });
    endVoiceCall();
    await start({ ...address, deviceId: 'dev-b' });
    expect(getVoiceCall()).toMatchObject({ phase: 'listening', address: { deviceId: 'dev-b' } });
  });

  it('does not call when you hang up before the computer let go of the reply', async () => {
    let release: (value: unknown) => void = () => undefined;
    voice.setAnswer(({ op }) =>
      op === 'open-reply' ? { count: 1 } : new Promise((resolve) => (release = resolve)),
    );
    startReplyReading({ deviceId: 'dev', sessionId: 's', messageId: 'm' }, () => undefined);
    await voice.passed(0);
    await start();
    endVoiceCall();
    release({ ok: true });
    await voice.passed(0);
    expect(voice.ops()).toEqual(['open-reply', 'read-segment 0', 'end']);
  });

  it('calls again only once the computer let go of the call before', async () => {
    const started: ((value: unknown) => void)[] = [];
    let release: (value: unknown) => void = () => undefined;
    let ends = 0;
    voice.setAnswer(({ op }) => {
      if (op === 'start') return new Promise((resolve) => started.push(resolve));
      if (op === 'end' && ++ends === 2) return new Promise((resolve) => (release = resolve));
      return { ok: true };
    });
    await start();
    endVoiceCall();
    await start();
    expect(voice.ops()).toEqual(['start', 'end']);
    started[0]!({ inputGeneration: 0 });
    await voice.passed(0);
    expect(voice.ops()).toEqual(['start', 'end', 'end']);
    release({ ok: true });
    await voice.passed(0);
    expect(voice.ops()).toEqual(['start', 'end', 'end', 'start']);
    started[1]!({ inputGeneration: 0 });
    await voice.passed(0);
    expect(getVoiceCall()?.phase).toBe('listening');
  });

  it('sends one piece of sound at a time and drops what is too old', async () => {
    await start();
    let next: (value: unknown) => void = () => undefined;
    voice.setAnswer(() => new Promise((resolve) => (next = resolve)));
    for (let i = 0; i < 20; i += 1) hear(2_560);
    expect(voice.ops()).toEqual(['start', 'audio']);
    next({ ok: true });
    await voice.passed(0);
    const sizes = voice.sent.flatMap((request) =>
      request.op === 'audio' ? [atob(request.pcmBase64).length] : [],
    );
    expect(sizes).toEqual([2_560, 15_360]);
  });

  it('sends nothing while muted, and carries on with the new round of the computer', async () => {
    await start();
    voice.setAnswer((request) =>
      request.op === 'set-muted' ? { inputGeneration: request.muted ? 1 : 2 } : { ok: true },
    );
    toggleCallMute();
    expect(tracks[0]!.enabled).toBe(false);
    expect(getVoiceCall()?.muted).toBe(true);
    hear(2_560);
    await voice.passed(0);
    expect(voice.ops()).toEqual(['start', 'set-muted']);
    toggleCallMute();
    await voice.passed(0);
    expect(tracks[0]!.enabled).toBe(true);
    hear(2_560);
    expect(voice.sent.at(-1)).toMatchObject({ op: 'audio', inputGeneration: 2 });
  });

  it('drops what was said before a mute, but not the end of the call', async () => {
    const receive = vi.fn();
    const close = answerByVoice('t', receive);
    await start();
    voice.setAnswer((request) =>
      request.op === 'set-muted' ? { inputGeneration: request.muted ? 1 : 2 } : { ok: true },
    );
    const said = (text: string): VoicePushEvent => ({
      type: 'realtime-utterance',
      itemId: 'i',
      text,
      question: true,
    });
    push(said('first'), 0);
    toggleCallMute();
    // The computer has not answered yet, so the old round is still the current one.
    push(said('late'), 0);
    await voice.passed(0);
    push({ type: 'draft', text: 'late' }, 0);
    expect(getVoiceCall()?.words).toBeNull();
    toggleCallMute();
    await voice.passed(0);
    push(said('Hang up.'), 0);
    expect(isInVoiceCall()).toBe(true);
    push(said('second'), 2);
    expect(receive.mock.calls).toEqual([['first'], ['second']]);
    push({ type: 'ended' }, 0);
    expect(isInVoiceCall()).toBe(false);
    close();
  });

  it('offers no half sentence to send once you mute', async () => {
    voice.setAnswer(({ op }) =>
      op === 'start' ? { inputGeneration: 0, mode: 'speech' } : { inputGeneration: 1 },
    );
    await start();
    push({ type: 'draft', text: 'Half a' }, 0);
    expect(getVoiceCall()?.canFinish).toBe(true);
    toggleCallMute();
    expect(getVoiceCall()?.canFinish).toBe(false);
  });

  it('tells how far it was heard when you interrupt, and plays no more of it', async () => {
    await start();
    push(audioChunk('a', 0, false));
    expect(getVoiceCall()?.phase).toBe('speaking');
    await voice.passed(600);
    interruptCall();
    expect(voice.sent.at(-1)).toMatchObject({ op: 'interrupt', position: { itemId: 'a', playedMs: 500 } });
    push(audioChunk('a'));
    expect(getVoiceCall()?.phase).toBe('listening');
    push(audioChunk('b'));
    expect(getVoiceCall()?.phase).toBe('speaking');
    await voice.passed(1_500);
    expect(getVoiceCall()?.phase).toBe('listening');
  });

  it('gives an open question of the same task what you say', async () => {
    const receive = vi.fn();
    const elsewhere = answerByVoice('other', receive);
    await start();
    expect(voice.ops()).toEqual(['start']);
    elsewhere();
    const close = answerByVoice('t', receive);
    expect(voice.sent.at(-1)).toMatchObject({ op: 'set-question', pending: true });
    push({ type: 'realtime-utterance', itemId: 'i', text: ' Yes ', question: true });
    expect(receive).toHaveBeenCalledExactlyOnceWith('Yes');
    close();
    expect(voice.sent.at(-1)).toMatchObject({ op: 'set-question', pending: false });
  });

  it('keeps the question of its task while another task asks one, too', async () => {
    const [mine, other] = [vi.fn(), vi.fn()];
    const close = answerByVoice('t', mine);
    await start();
    const closeOther = answerByVoice('other', other);
    const say = (text: string) => push({ type: 'realtime-utterance', itemId: 'i', text, question: true });
    say('one');
    closeOther();
    say('two');
    expect(mine.mock.calls).toEqual([['one'], ['two']]);
    expect(other).not.toHaveBeenCalled();
    expect(voice.sent.filter(({ op }) => op === 'set-question')).toMatchObject([{ pending: true }]);
    close();
  });

  it('leaves a little after a goodbye, unless you stay', async () => {
    await start();
    const bye: VoicePushEvent = { type: 'realtime-utterance', itemId: 'i', text: 'Bye!', question: false };
    push(bye);
    expect(getVoiceCall()?.leavesAt).not.toBeNull();
    stayInCall();
    await voice.passed(6_000);
    expect(isInVoiceCall()).toBe(true);
    push(bye);
    await voice.passed(5_000);
    expect(isInVoiceCall()).toBe(false);
  });
});

describe('the sound of a call', () => {
  it('forgets what has played, and still tells how far it came', async () => {
    const audio = new CallAudio();
    const { parts } = audio as unknown as { parts: unknown[] };
    const second = new Uint8Array(48_000);
    audio.play('a', second, 24_000);
    for (let i = 0; i < 50; i += 1) {
      await voice.passed(900);
      audio.play('b', second, 24_000);
    }
    expect(parts.length).toBeLessThan(10);
    // Of the 45 seconds, the first 0.1 were silent and the next one was the other item.
    expect(audio.hush()).toEqual({ itemId: 'b', playedMs: 43_900 });
    expect(audio.hush()).toBeNull();
    audio.close();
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
    for (const value of pieces.flatMap((piece) => [...piece])) {
      expect(Math.abs(value - 16_384)).toBeLessThan(2);
    }
  });
});
