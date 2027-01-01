import type { RemoteVoiceCallPushPayload } from '@cindy/device-link';
import { registerAccountCacheReset } from '../accountCacheReset';
import { api } from '../api';
import { base64ToUint8Array, randomUuid } from '../net/browserCrypto';
import { PcmPlayer } from './pcmPlayer';
import { pushedVoiceError } from './voiceErrors';
import { losesDevice } from './voiceLink';

type VoicePushEvent = RemoteVoiceCallPushPayload['event'];

export interface VoicePlaybackRun {
  readonly callId: string;
  readonly player: PcmPlayer;
  isCurrent(): boolean;
  end(): Promise<unknown>;
  /**
   * Runs `request()` while receiving ordered `realtime-audio-chunk` pushes for `itemId`.
   * The deadline covers both the RPC settlement and `done: true` arrival; missing chunks,
   * decode failures, and timeouts fail synchronously and clean up deterministically.
   */
  awaitAudio(itemId: string, timeoutMs: number, request: () => Promise<unknown>): Promise<void>;
  /** Runs during teardown; `release` is false when stopped by an account switch or sign-out. */
  onCleanup(cleanup: (release: boolean) => void): void;
  onEvent(listener: (event: VoicePushEvent) => void): void;
  stop(release?: boolean): void;
  fail(error: unknown): void;
}

export interface VoicePlaybackStore<S extends { playing: boolean }> {
  subscribe(listener: () => void): () => void;
  get(): S | null;
  stop(match?: (state: S) => boolean, release?: boolean): void;
  start(
    deviceId: string,
    initial: S,
    onFailed: (error: unknown) => void,
    body: (run: VoicePlaybackRun) => Promise<void>,
  ): void;
}

interface ActiveRun<S> {
  state: S;
  stop: (release?: boolean) => void;
}

/** Shared single-slot audio playback store for reply reading and voice previews. */
export function createVoicePlaybackStore<S extends { playing: boolean }>(): VoicePlaybackStore<S> {
  let current: ActiveRun<S> | null = null;
  let state: S | null = null;
  const listeners = new Set<() => void>();

  function publish(next: S | null): void {
    state = next;
    for (const listener of [...listeners]) listener();
  }

  function stop(match?: (currentState: S) => boolean, release = true): void {
    if (current && (!match || match(current.state))) current.stop(release);
  }

  registerAccountCacheReset(() => stop(undefined, false));

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: () => state,
    stop,
    start(deviceId, initial, onFailed, body) {
      const player = new PcmPlayer();
      stop();

      const callId = randomUuid();
      const end = () => api.voiceRequest(deviceId, { op: 'end', callId }).catch(() => undefined);
      const cleanups: Array<(release: boolean) => void> = [];
      let extraEventListener: ((event: VoicePushEvent) => void) | null = null;
      let activeChunkHandler: ((event: VoicePushEvent) => void) | null = null;
      let cancelActiveWait: (() => void) | null = null;
      let playing = initial.playing;

      const isCurrent = () => current === active;
      const onPageHide = () => stopRun(true);

      const stopRun = (release = true) => {
        if (!isCurrent()) return;
        current = null;
        window.removeEventListener('pagehide', onPageHide);
        cancelActiveWait?.();
        for (const off of unlisten) off();
        for (const cleanup of cleanups) cleanup(release);
        player.close();
        publish(null);
      };

      const fail = (error: unknown) => {
        if (!isCurrent()) return;
        stopRun(true);
        onFailed(error);
      };

      const unlisten = [
        api.onVoicePush(deviceId, callId, ({ event }) => {
          if (!isCurrent()) return;
          if (event.type === 'error') return fail(pushedVoiceError(event.text));
          extraEventListener?.(event);
          if (!isCurrent()) return;
          activeChunkHandler?.(event);
        }),
        api.subscribeEvents((event) => {
          if (losesDevice(event, deviceId)) fail(new Error('The connection was lost'));
        }),
      ];

      const active: ActiveRun<S> = { state: initial, stop: stopRun };
      current = active;
      window.addEventListener('pagehide', onPageHide);
      publish(initial);

      const run: VoicePlaybackRun = {
        callId,
        player,
        isCurrent,
        end,
        async awaitAudio(itemId, timeoutMs, request) {
          if (!isCurrent()) return;
          cancelActiveWait?.();
          let seq = 0;
          let timer = 0;
          let heardDone = false;
          let resolveHeard = () => {};
          const finishChunks = () => {
            if (heardDone) return;
            heardDone = true;
            if (activeChunkHandler === handleChunk) activeChunkHandler = null;
            resolveHeard();
          };
          const cancelWait = () => {
            window.clearTimeout(timer);
            if (cancelActiveWait === cancelWait) cancelActiveWait = null;
            finishChunks();
          };
          const handleChunk = (event: VoicePushEvent) => {
            if (event.type !== 'realtime-audio-chunk' || event.itemId !== itemId) return;
            if (event.seq !== seq++) {
              cancelWait();
              fail(new Error('A part of the sound is missing'));
              return;
            }
            try {
              player.enqueue(base64ToUint8Array(event.pcmBase64), event.sampleRate);
            } catch (error) {
              cancelWait();
              fail(error);
              return;
            }
            if (!playing) {
              playing = true;
              active.state = { ...active.state, playing: true };
              publish(active.state);
            }
            if (event.done) finishChunks();
          };
          const heard = new Promise<void>((resolve) => {
            resolveHeard = resolve;
          });
          activeChunkHandler = handleChunk;
          cancelActiveWait = cancelWait;
          timer = window.setTimeout(() => {
            cancelWait();
            fail(new Error('The sound did not arrive'));
          }, timeoutMs);
          try {
            await Promise.all([request(), heard]);
          } finally {
            cancelWait();
          }
        },
        onCleanup(cleanup) {
          cleanups.push(cleanup);
        },
        onEvent(listener) {
          extraEventListener = listener;
        },
        stop: stopRun,
        fail,
      };

      void body(run).catch(fail);
    },
  };
}
