import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteVoiceCallPushPayload } from '@cindy/device-link';
import { createDemoVoice } from './demoVoice';

describe('demoVoice', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('tracks active voice sessions independently per device and clears them on teardown', async () => {
    const pushed: Array<{ deviceId: string; payload: RemoteVoiceCallPushPayload }> = [];
    const voice = createDemoVoice((deviceId, payload) => pushed.push({ deviceId, payload }));

    const linuxOpen = voice.handle('runner-linux', {
      op: 'open-reply',
      callId: 'linux-1',
      sessionId: 's-1',
      messageId: 'm-1',
    });
    const linuxRejection = expect(linuxOpen).rejects.toThrow('VOICE_QUOTA_EXCEEDED');

    // Starting on runner-studio while runner-linux is still opening must not be blocked or cleared by Linux's refusal.
    const studioOpen = voice.handle('runner-studio', {
      op: 'open-reply',
      callId: 'studio-1',
      sessionId: 's-2',
      messageId: 'm-2',
    });

    await vi.advanceTimersByTimeAsync(750);
    await linuxRejection;
    await expect(studioOpen).resolves.toEqual({ count: 2 });

    const segment = voice.handle('runner-studio', { op: 'read-segment', callId: 'studio-1', index: 0 });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(segment).resolves.toEqual({ ok: true });
    expect(pushed.some(({ deviceId, payload }) => deviceId === 'runner-studio' && payload.callId === 'studio-1')).toBe(
      true,
    );

    // Clearing sessions (e.g. on sign-out / controller stop) frees the device for the next session.
    voice.clear();
    const reopened = voice.handle('runner-studio', {
      op: 'open-reply',
      callId: 'studio-2',
      sessionId: 's-3',
      messageId: 'm-3',
    });
    await vi.advanceTimersByTimeAsync(750);
    await expect(reopened).resolves.toEqual({ count: 2 });
  });
});
