// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REMOTE_REPLY_SEGMENT_TIMEOUT_MS, type RemoteVoiceCallRequest } from '@cindy/device-link';
import { clearAccountCaches, syncAccountCacheScope } from '../accountCacheReset';
import { getReplyReading, startReplyReading, stopReplyReading } from './replyReader';
import { voiceErrorKey } from './voiceErrors';
import { audioChunk, setupVoiceTest, type VoiceTestHarness } from './voiceTestHarness';

const reply = (messageId: string, deviceId = 'dev') => ({ deviceId, sessionId: 's', messageId });

/** A computer that is still speaking the first part. */
const soundless = (request: RemoteVoiceCallRequest): unknown => {
  if (request.op === 'open-reply') return { count: 2 };
  return request.op === 'read-segment' ? new Promise(() => undefined) : { ok: true };
};

let voice: VoiceTestHarness;

beforeEach(() => {
  syncAccountCacheScope('', '');
  voice = setupVoiceTest((request) => {
    if (request.op === 'open-reply') return { count: 2 };
    if (request.op === 'read-segment') voice.push(request.callId, audioChunk(String(request.index), 0));
    return { ok: true };
  });
});

afterEach(async () => {
  syncAccountCacheScope('', '');
  await voice.teardown(() => stopReplyReading());
});

describe('reading a reply aloud', () => {
  it('plays all parts one after another and then lets go of the computer', async () => {
    const onFailed = vi.fn();
    startReplyReading(reply('m-1'), onFailed);
    expect(getReplyReading()).toMatchObject({ address: { messageId: 'm-1' }, playing: false });

    await voice.passed(100);
    expect(getReplyReading()?.playing).toBe(true);
    expect(voice.ops()).toEqual(['open-reply', 'read-segment 0', 'read-segment 1']);
    expect(voice.contexts[0]!.starts[1]! - voice.contexts[0]!.starts[0]!).toBeCloseTo(1);

    await voice.passed(2_500);
    expect(voice.ops().at(-1)).toBe('end');
    expect(getReplyReading()).toBeNull();
    expect(voice.contexts[0]!.closed).toBe(true);
    expect(voice.pushes.size).toBe(0);
    expect(voice.appListeners.size).toBe(0);
    expect(onFailed).not.toHaveBeenCalled();
  });

  it('stops the first reply before it asks for a second one on the same computer', async () => {
    let open!: (value: unknown) => void;
    voice.setAnswer((request) =>
      request.op === 'open-reply' ? new Promise((resolve) => (open = resolve)) : { ok: true },
    );
    startReplyReading(reply('m-1'), vi.fn());
    await voice.passed(0);
    startReplyReading(reply('m-2'), vi.fn());
    await voice.passed(0);

    expect(voice.contexts.map(({ closed }) => closed)).toEqual([true, false]);
    expect(getReplyReading()?.address.messageId).toBe('m-2');
    expect(voice.ops()).toEqual(['open-reply', 'end']);

    open({ count: 1 });
    await voice.passed(0);
    expect(voice.ops()).toEqual(['open-reply', 'end', 'end', 'open-reply']);
    expect(voice.sent[3]).toMatchObject({ messageId: 'm-2' });
    open({ count: 1 });
  });

  it('does not block reading on another computer when the first computer hangs on release', async () => {
    voice.setAnswer((request, deviceId) => {
      if (deviceId === 'dev-a') return new Promise(() => undefined);
      if (request.op === 'open-reply') return { count: 1 };
      if (request.op === 'read-segment') voice.push(request.callId, audioChunk('0', 0));
      return { ok: true };
    });
    startReplyReading(reply('m-a', 'dev-a'), vi.fn());
    await voice.passed(0);
    startReplyReading(reply('m-b', 'dev-b'), vi.fn());
    await voice.passed(100);

    expect(getReplyReading()).toMatchObject({ address: { deviceId: 'dev-b', messageId: 'm-b' }, playing: true });
    expect(voice.sentCalls.some(({ deviceId, request }) => deviceId === 'dev-b' && request.op === 'open-reply')).toBe(
      true,
    );
  });

  it.each<[string, () => void]>([
    ['the page closes', () => window.dispatchEvent(new Event('pagehide'))],
    ['the computer is gone', () => voice.tellApp({ type: 'link-closed', data: { deviceId: 'dev' } })],
    ['the browser is offline', () => voice.tellApp({ type: 'status', data: { status: 'offline' } })],
    ['another voice conversation took over', () => voice.push(voice.callId(), { type: 'ended' })],
  ])('goes silent when %s', async (_why, happen) => {
    voice.setAnswer(soundless);
    startReplyReading(reply('m-1'), vi.fn());
    await voice.passed(0);
    voice.push(voice.callId(), audioChunk('0', 0, false));
    expect(getReplyReading()?.playing).toBe(true);

    happen();
    expect(getReplyReading()).toBeNull();
    expect(voice.contexts[0]!.closed).toBe(true);
    expect(voice.ops().at(-1)).toBe('end');
  });

  it('stops silently on account switch or sign-out without firing a failure callback', async () => {
    syncAccountCacheScope('global:alice:org-1', '["global","alice"]');
    const onFailed = vi.fn();
    voice.setAnswer(soundless);
    startReplyReading(reply('m-1'), onFailed);
    await voice.passed(0);
    voice.push(voice.callId(), audioChunk('0', 0, false));
    const sentBeforeReset = voice.sent.length;

    syncAccountCacheScope('', '');
    // A subsequent link teardown event must not trigger a false error toast.
    voice.tellApp({ type: 'status', data: { status: 'stopped' } });
    await voice.passed(REMOTE_REPLY_SEGMENT_TIMEOUT_MS + 1_000);

    expect(getReplyReading()).toBeNull();
    expect(voice.contexts[0]!.closed).toBe(true);
    expect(voice.pushes.size).toBe(0);
    expect(voice.appListeners.size).toBe(0);
    expect(voice.sent).toHaveLength(sentBeforeReset);
    expect(onFailed).not.toHaveBeenCalled();

    // Direct clearAccountCaches also stops silently.
    startReplyReading(reply('m-2'), onFailed);
    await voice.passed(0);
    clearAccountCaches();
    expect(getReplyReading()).toBeNull();
    expect(onFailed).not.toHaveBeenCalled();
  });

  it('clears the segment timeout when stopped mid-segment', async () => {
    const onFailed = vi.fn();
    voice.setAnswer(soundless);
    startReplyReading(reply('m-1'), onFailed);
    await voice.passed(0);

    stopReplyReading();
    await voice.passed(REMOTE_REPLY_SEGMENT_TIMEOUT_MS + 1_000);
    expect(onFailed).not.toHaveBeenCalled();
  });

  it('keeps going when another computer is gone', async () => {
    startReplyReading(reply('m-1'), vi.fn());
    voice.tellApp({ type: 'link-closed', data: { deviceId: 'other' } });
    expect(getReplyReading()).not.toBeNull();
  });

  it('tells the computer that it still listens', async () => {
    voice.setAnswer(soundless);
    startReplyReading(reply('m-1'), vi.fn());
    await voice.passed(30_000);
    expect(voice.ops().filter((op) => op === 'ping')).toHaveLength(2);
  });

  it('fails when a piece of the sound is missing', async () => {
    const onFailed = vi.fn();
    voice.setAnswer(soundless);
    startReplyReading(reply('m-1'), onFailed);
    await voice.passed(0);
    voice.push(voice.callId(), audioChunk('0', 0, false));
    voice.push(voice.callId(), audioChunk('0', 2));
    await voice.passed(0);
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
    voice.setAnswer((request) => {
      if (request.op !== 'open-reply') return { ok: true };
      throw Object.assign(new Error(`[IPC_ERROR] [${tag}] refused`), { code: 'IPC_ERROR' });
    });
    startReplyReading(reply('m-1'), onFailed);
    await voice.passed(0);
    expect(voiceErrorKey(onFailed.mock.calls[0]![0])).toBe(key);
  });

  it('says that the quota ran out in the middle', async () => {
    const onFailed = vi.fn();
    voice.setAnswer(soundless);
    startReplyReading(reply('m-1'), onFailed);
    await voice.passed(0);
    voice.push(voice.callId(), { type: 'error', text: 'quota' });
    expect(voiceErrorKey(onFailed.mock.calls[0]![0])).toBe('voice.quota');
  });
});
