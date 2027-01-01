import {
  REMOTE_VOICE_PREVIEW_TIMEOUT_MS,
  type RemoteVoiceCallSelection,
  type RemoteVoiceCallSpeechSelection,
} from '@cindy/device-link';
import { api } from '../api';
import { base64ToUint8Array, randomUuid } from '../net/browserCrypto';
import { PcmPlayer } from './pcmPlayer';
import { pushedVoiceError } from './voiceErrors';
import { losesDevice } from './voiceLink';
import { releaseVoice, voiceReleased } from './voiceRelease';

export type VoicePreviewSelection = RemoteVoiceCallSelection | RemoteVoiceCallSpeechSelection;

export interface VoicePreview {
  id: string;
  playing: boolean;
}

interface Run {
  stop: () => void;
}

let current: Run | null = null;
let preview: VoicePreview | null = null;
const listeners = new Set<() => void>();

function publish(next: VoicePreview | null): void {
  preview = next;
  for (const listener of [...listeners]) listener();
}

export function subscribeVoicePreview(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getVoicePreview = (): VoicePreview | null => preview;

export const stopVoicePreview = (): void => current?.stop();

export function startVoicePreview(
  deviceId: string,
  id: string,
  selection: VoicePreviewSelection,
  text: string,
  onFailed: (error: unknown) => void,
): void {
  const player = new PcmPlayer();
  stopVoicePreview();

  const callId = randomUuid();
  const end = () => api.voiceRequest(deviceId, { op: 'end', callId }).catch(() => undefined);
  let asking: Promise<unknown> | null = null;
  let answered = false;
  let timer = 0;
  let seq = 0;
  let allHeard = () => {};
  const heard = new Promise<void>((resolve) => {
    allHeard = resolve;
  });

  const fail = (error: unknown) => {
    if (current !== run) return;
    run.stop();
    onFailed(error);
  };
  const unlisten = [
    api.onVoicePush(deviceId, callId, ({ event }) => {
      if (event.type === 'error') return fail(pushedVoiceError(event.text));
      if (event.type !== 'realtime-audio-chunk' || event.itemId !== callId) return;
      if (event.seq !== seq++) return fail(new Error('A part of the sound is missing'));
      try {
        player.enqueue(base64ToUint8Array(event.pcmBase64), event.sampleRate);
      } catch (error) {
        return fail(error);
      }
      if (!preview?.playing) publish({ id, playing: true });
      if (event.done) allHeard();
    }),
    api.subscribeEvents((event) => {
      if (losesDevice(event, deviceId)) fail(new Error('The connection was lost'));
    }),
  ];
  const run: Run = {
    stop: () => {
      if (current !== run) return;
      current = null;
      window.clearTimeout(timer);
      window.removeEventListener('pagehide', run.stop);
      for (const off of unlisten) off();
      player.close();
      if (asking && !answered) {
        const ended = end();
        releaseVoice(asking.then(end, () => ended));
      }
      publish(null);
    },
  };
  current = run;
  window.addEventListener('pagehide', run.stop);
  publish({ id, playing: false });

  void (async () => {
    await voiceReleased();
    if (current !== run) return;
    timer = window.setTimeout(
      () => fail(new Error('The sound did not arrive')),
      REMOTE_VOICE_PREVIEW_TIMEOUT_MS,
    );
    asking = api.voiceRequest(deviceId, { op: 'preview-voice', callId, selection, text });
    await asking;
    answered = true;
    await heard;
    window.clearTimeout(timer);
    await player.playedDownTo(0);
    run.stop();
  })().catch(fail);
}
