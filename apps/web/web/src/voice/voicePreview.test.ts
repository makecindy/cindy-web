// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteVoiceCallRequest } from '@cindy/device-link';
import { syncAccountCacheScope } from '../accountCacheReset';
import { startReplyReading, stopReplyReading } from './replyReader';
import { endVoiceCall, startVoiceCall } from './voiceCall';
import { getVoicePreview, startVoicePreview, stopVoicePreview } from './voicePreview';
import { audioChunk, setupVoiceTest, type VoiceTestHarness } from './voiceTestHarness';

const SELECTION = { providerId: 'cindy', model: 'realtime', voice: 'marin' } as never;

let voice: VoiceTestHarness;
let finish = (_value: unknown) => {};

const silent = (request: RemoteVoiceCallRequest) => {
  if (request.op === 'preview-voice') return new Promise((resolve) => (finish = resolve));
  finish({ ok: true });
  return { ok: true };
};

const play = (id: string, onFailed = vi.fn(), deviceId = 'dev') => {
  startVoicePreview(deviceId, id, SELECTION, 'Hello', onFailed);
  return onFailed;
};

beforeEach(() => {
  syncAccountCacheScope('', '');
  voice = setupVoiceTest((request) => {
    if (request.op === 'preview-voice') {
      voice.push(request.callId, audioChunk(request.callId, 0, false));
      voice.push(request.callId, audioChunk(request.callId, 1, true));
    }
    return { ok: true };
  });
});

afterEach(async () => {
  syncAccountCacheScope('', '');
  await voice.teardown(() => {
    stopVoicePreview();
    stopReplyReading();
    endVoiceCall();
  });
});

describe('listening to a voice', () => {
  it('plays to the end and leaves nothing to release', async () => {
    const onFailed = play('marin');
    expect(getVoicePreview()).toEqual({ id: 'marin', playing: false });
    await voice.passed(100);
    expect(getVoicePreview()).toEqual({ id: 'marin', playing: true });
    expect(voice.sent).toEqual([
      { op: 'preview-voice', callId: voice.callId(), selection: SELECTION, text: 'Hello' },
    ]);
    await voice.passed(3_000);
    expect(getVoicePreview()).toBeNull();
    expect(voice.contexts[0]!.closed).toBe(true);
    expect(voice.pushes.size).toBe(0);
    expect(voice.appListeners.size).toBe(0);
    expect(voice.ops()).toEqual(['preview-voice']);
    expect(onFailed).not.toHaveBeenCalled();
  });

  it('sends no end when stopped after preview-voice already returned', async () => {
    play('marin');
    await voice.passed(100);
    expect(getVoicePreview()).toEqual({ id: 'marin', playing: true });
    stopVoicePreview();
    await voice.passed(0);
    expect(getVoicePreview()).toBeNull();
    expect(voice.ops()).toEqual(['preview-voice']);
  });

  it('ends the first voice before it asks for the next one on the same computer', async () => {
    voice.setAnswer((request) => (request.op === 'end' ? { ok: true } : silent(request)));
    play('marin');
    await voice.passed(0);
    play('cedar');
    await voice.passed(0);
    expect(voice.contexts.map(({ closed }) => closed)).toEqual([true, false]);
    expect(getVoicePreview()?.id).toBe('cedar');
    expect(voice.ops()).toEqual(['preview-voice', 'end']);
    finish({ ok: true });
    await voice.passed(0);
    expect(voice.ops()).toEqual(['preview-voice', 'end', 'end', 'preview-voice']);
    finish({ ok: true });
  });

  it('does not block preview on another computer when the first computer hangs on release', async () => {
    voice.setAnswer((request, deviceId) => {
      if (deviceId === 'dev-a') return new Promise(() => undefined);
      if (request.op === 'preview-voice') {
        voice.push(request.callId, audioChunk(request.callId, 0, true));
      }
      return { ok: true };
    });
    play('marin', vi.fn(), 'dev-a');
    await voice.passed(0);
    play('cedar', vi.fn(), 'dev-b');
    await voice.passed(100);
    expect(getVoicePreview()).toEqual({ id: 'cedar', playing: true });
    expect(
      voice.sentCalls.some(({ deviceId, request }) => deviceId === 'dev-b' && request.op === 'preview-voice'),
    ).toBe(true);
  });

  it.each<[string, () => void]>([
    ['the page closes', () => window.dispatchEvent(new Event('pagehide'))],
    ['the computer is gone', () => voice.tellApp({ type: 'link-closed', data: { deviceId: 'dev' } })],
    ['a reply is read', () => startReplyReading({ deviceId: 'dev', sessionId: 's', messageId: 'm' }, vi.fn())],
    ['a call starts', () => void startVoiceCall({ deviceId: 'dev', sessionId: 's' } as never)],
  ])('goes quiet and tells the computer when %s', async (_why, happen) => {
    voice.setAnswer(silent);
    play('marin');
    await voice.passed(0);
    const first = voice.callId();
    happen();
    await voice.passed(0);
    expect(voice.contexts[0]!.closed).toBe(true);
    expect(getVoicePreview()).toBeNull();
    expect(voice.sent).toContainEqual({ op: 'end', callId: first });
  });

  it('stops silently on account switch without triggering failure or sending end', async () => {
    syncAccountCacheScope('global:alice:org-1', '["global","alice"]');
    voice.setAnswer(silent);
    const onFailed = play('marin');
    await voice.passed(0);
    const sentBeforeReset = voice.sent.length;

    syncAccountCacheScope('global:alice:org-2', '["global","alice"]');
    voice.tellApp({ type: 'status', data: { status: 'stopped' } });
    await voice.passed(46_000);

    expect(getVoicePreview()).toBeNull();
    expect(voice.contexts[0]!.closed).toBe(true);
    expect(voice.pushes.size).toBe(0);
    expect(voice.appListeners.size).toBe(0);
    expect(voice.sent).toHaveLength(sentBeforeReset);
    expect(onFailed).not.toHaveBeenCalled();
  });

  it('fails when no sound arrives in time', async () => {
    voice.setAnswer(silent);
    const onFailed = play('marin');
    await voice.passed(44_000);
    expect(onFailed).not.toHaveBeenCalled();
    await voice.passed(1_500);
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(getVoicePreview()).toBeNull();
  });

  it('fails at the preview deadline even if audio finished but the RPC response is lost', async () => {
    let settleRpc!: (value: unknown) => void;
    voice.setAnswer((request) => {
      if (request.op === 'preview-voice') {
        voice.push(request.callId, audioChunk(request.callId, 0, true));
        return new Promise((resolve) => {
          settleRpc = resolve;
        });
      }
      return { ok: true };
    });
    const onFailed = play('marin');
    await voice.passed(100);
    expect(getVoicePreview()).toEqual({ id: 'marin', playing: true });
    await voice.passed(44_000);
    expect(onFailed).not.toHaveBeenCalled();
    await voice.passed(1_500);
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(getVoicePreview()).toBeNull();
    expect(voice.ops()).toEqual(['preview-voice', 'end']);
    settleRpc({ ok: true });
    await voice.passed(0);
  });

  it('fails when a part of the sound is missing, and ignores other sounds', async () => {
    voice.setAnswer(silent);
    const onFailed = play('marin');
    await voice.passed(0);
    voice.push(voice.callId(), audioChunk('another', 5, true));
    voice.push(voice.callId(), audioChunk(voice.callId(), 0, false));
    expect(onFailed).not.toHaveBeenCalled();
    voice.push(voice.callId(), audioChunk(voice.callId(), 2, true));
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(voice.contexts[0]!.closed).toBe(true);
  });

  it('passes on why the computer refused', async () => {
    const refused = new Error('VOICE_QUOTA_EXCEEDED');
    voice.setAnswer(() => Promise.reject(refused));
    const onFailed = play('marin');
    await voice.passed(0);
    expect(onFailed).toHaveBeenCalledWith(refused);
  });
});
