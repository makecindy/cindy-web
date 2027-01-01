// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserNaraRuntime } from '../browserRuntime';

const CHANNEL = 'device-link:voice:call:event';
const chunk = (callId: string) => ({
  callId,
  event: { type: 'realtime-audio-chunk', itemId: '0', seq: 0, pcmBase64: 'AAAA', sampleRate: 24_000, done: true },
});

describe('the sound of a voice call', () => {
  let runtime: BrowserNaraRuntime;
  const setUp = () => {
    runtime = new BrowserNaraRuntime();
    const broadcast = vi.spyOn(runtime.tabHub, 'broadcastEvent');
    const everyone = vi.fn();
    runtime.onEvent(everyone);
    const heard = vi.fn();
    const off = runtime.onVoicePush('dev-1', 'mine', heard);
    const receive = (deviceId: string, callId: string) =>
      (
        runtime.controller as unknown as {
          state: { handleInboundPush(deviceId: string, payload: unknown): void };
        }
      ).state.handleInboundPush(deviceId, { channel: CHANNEL, payload: chunk(callId) });
    return { broadcast, everyone, heard, off, receive };
  };
  afterEach(() => runtime.dispose());

  it('goes only to the tab that has the call', () => {
    const { broadcast, everyone, heard, off, receive } = setUp();

    receive('dev-1', 'mine');
    expect(heard).toHaveBeenCalledExactlyOnceWith(chunk('mine'));
    expect(broadcast).not.toHaveBeenCalled();

    // Another tab may have this one. The tab with the connection passes it on and hears nothing.
    receive('dev-1', 'other');
    receive('dev-2', 'mine');
    expect(heard).toHaveBeenCalledOnce();
    expect(broadcast.mock.calls.map(([event]) => event)).toEqual([
      { type: 'voice-push', data: { deviceId: 'dev-1', payload: chunk('other') } },
      { type: 'voice-push', data: { deviceId: 'dev-2', payload: chunk('mine') } },
    ]);

    off();
    receive('dev-1', 'mine');
    expect(heard).toHaveBeenCalledOnce();
    expect(everyone).not.toHaveBeenCalled();
  });

  it('is dropped by a tab that did not ask for it', () => {
    const { everyone, heard } = setUp();
    const pass = (callId: string) =>
      runtime.state.handleRemoteHubEvent({
        type: 'voice-push',
        data: { deviceId: 'dev-1', payload: chunk(callId) },
      });

    pass('other');
    expect(heard).not.toHaveBeenCalled();
    pass('mine');
    expect(heard).toHaveBeenCalledExactlyOnceWith(chunk('mine'));
    expect(everyone).not.toHaveBeenCalled();
  });
});
