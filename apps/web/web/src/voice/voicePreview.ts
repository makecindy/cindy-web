import {
  REMOTE_VOICE_PREVIEW_TIMEOUT_MS,
  type RemoteVoiceCallSelection,
  type RemoteVoiceCallSpeechSelection,
} from '@cindy/device-link';
import { api } from '../api';
import { createVoicePlaybackStore } from './voicePlayback';
import { releasePendingVoice, voiceReleased } from './voiceRelease';

export type VoicePreviewSelection = RemoteVoiceCallSelection | RemoteVoiceCallSpeechSelection;

export interface VoicePreview {
  id: string;
  playing: boolean;
}

const store = createVoicePlaybackStore<VoicePreview>();

export const subscribeVoicePreview = store.subscribe;
export const getVoicePreview = store.get;
export const stopVoicePreview = (): void => store.stop();

export function startVoicePreview(
  deviceId: string,
  id: string,
  selection: VoicePreviewSelection,
  text: string,
  onFailed: (error: unknown) => void,
): void {
  store.start(deviceId, { id, playing: false }, onFailed, async (run) => {
    let asking: Promise<unknown> | null = null;
    let answered = false;

    // `preview-voice` pushes audio and releases the host slot before returning, so only an
    // interrupted in-flight RPC sends `end` and serializes the next voice session.
    run.onCleanup((release) => {
      if (release && asking && !answered) releasePendingVoice(deviceId, asking, false, run.end);
    });

    await voiceReleased(deviceId);
    if (!run.isCurrent()) return;

    await run.awaitAudio(run.callId, REMOTE_VOICE_PREVIEW_TIMEOUT_MS, () => {
      asking = api.voiceRequest(deviceId, {
        op: 'preview-voice',
        callId: run.callId,
        selection,
        text,
      });
      return asking.then(() => {
        if (run.isCurrent()) answered = true;
      });
    });
    if (!run.isCurrent()) return;
    await run.player.playedDownTo(0);
    run.stop();
  });
}
