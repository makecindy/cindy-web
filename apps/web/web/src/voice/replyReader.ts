import {
  REMOTE_REPLY_SEGMENT_TIMEOUT_MS,
  REMOTE_VOICE_CALL_PING_INTERVAL_MS,
} from '@cindy/device-link';
import { api } from '../api';
import { createVoicePlaybackStore } from './voicePlayback';
import { stopVoicePreview } from './voicePreview';
import { releasePendingVoice, voiceReleased } from './voiceRelease';

export interface ReplyAddress {
  deviceId: string;
  sessionId: string;
  botId?: string;
  messageId: string;
}

export interface ReplyReading {
  address: ReplyAddress;
  /** False while the first words are still on their way. */
  playing: boolean;
}

/** The computer is asked for the next part when this much is left to hear. */
const NEXT_PART_S = 5;

const store = createVoicePlaybackStore<ReplyReading>();

export const subscribeReplyReading = store.subscribe;
export const getReplyReading = store.get;

/** Stops what is read aloud in this tab, or only this reply. */
export function stopReplyReading(address?: ReplyAddress): void {
  store.stop(address ? (reading) => reading.address === address : undefined);
}

/** Reads a reply aloud instead of the one before. Call it in the click, or the browser stays silent. */
export function startReplyReading(address: ReplyAddress, onFailed: (error: unknown) => void): void {
  stopVoicePreview();
  const { deviceId, sessionId, botId, messageId } = address;

  store.start(deviceId, { address, playing: false }, onFailed, async (run) => {
    let opening: Promise<unknown> | null = null;
    let opened = false;

    run.onEvent((event) => {
      if (event.type === 'ended') run.fail(new Error('The computer stopped reading'));
    });

    const ping = window.setInterval(() => {
      if (opened) void api.voiceRequest(deviceId, { op: 'ping', callId: run.callId }).catch(run.fail);
    }, REMOTE_VOICE_CALL_PING_INTERVAL_MS);

    run.onCleanup((release) => {
      window.clearInterval(ping);
      if (release && opening) releasePendingVoice(deviceId, opening, opened, run.end);
    });

    await voiceReleased(deviceId);
    if (!run.isCurrent()) return;

    opening = api.voiceRequest(deviceId, {
      op: 'open-reply',
      callId: run.callId,
      sessionId,
      ...(botId ? { botId } : {}),
      messageId,
    });
    const answer = (await opening) as { count?: unknown } | null;
    if (!run.isCurrent()) return;
    opened = true;

    const count = Number(answer?.count);
    if (!Number.isSafeInteger(count) || count < 1) throw new Error('Nothing to read');

    for (let index = 0; index < count && run.isCurrent(); index += 1) {
      await run.awaitAudio(String(index), REMOTE_REPLY_SEGMENT_TIMEOUT_MS, () =>
        api.voiceRequest(deviceId, { op: 'read-segment', callId: run.callId, index }),
      );
      if (!run.isCurrent()) return;
      await run.player.playedDownTo(index + 1 < count ? NEXT_PART_S : 0);
    }
    run.stop();
  });
}
