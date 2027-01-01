import {
  REMOTE_REPLY_SEGMENT_TIMEOUT_MS,
  REMOTE_VOICE_CALL_PING_INTERVAL_MS,
  type RemoteVoiceCallPushPayload,
} from '@cindy/device-link';
import { api } from '../api';
import { base64ToUint8Array, randomUuid } from '../net/browserCrypto';
import { PcmPlayer } from './pcmPlayer';
import { pushedVoiceError } from './voiceErrors';
import { losesDevice } from './voiceLink';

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

interface Run {
  address: ReplyAddress;
  stop: () => void;
}

/** The computer is asked for the next part when this much is left to hear. */
const NEXT_PART_S = 5;

let current: Run | null = null;
let reading: ReplyReading | null = null;
/** The computer does one reading at a time, so the next one waits until it let go of the last. */
let released: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();

function publish(next: ReplyReading | null): void {
  reading = next;
  for (const listener of [...listeners]) listener();
}

export function subscribeReplyReading(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Waits until the computer let go of the last reading. */
export const replyReaderReleased = (): Promise<unknown> => released;

export const getReplyReading = (): ReplyReading | null => reading;

/** Stops what is read aloud in this tab, or only this reply. */
export function stopReplyReading(address?: ReplyAddress): void {
  if (current && (!address || current.address === address)) current.stop();
}

/** Reads a reply aloud instead of the one before. Call it in the click, or the browser stays silent. */
export function startReplyReading(address: ReplyAddress, onFailed: (error: unknown) => void): void {
  const player = new PcmPlayer();
  stopReplyReading();

  const { deviceId, sessionId, botId, messageId } = address;
  const callId = randomUuid();
  const end = () => api.voiceRequest(deviceId, { op: 'end', callId }).catch(() => undefined);
  let opening: Promise<unknown> | null = null;
  let opened = false;
  let onPush: ((event: RemoteVoiceCallPushPayload['event']) => void) | null = null;

  const fail = (error: unknown) => {
    if (current !== run) return;
    run.stop();
    onFailed(error);
  };
  const unlisten = [
    api.onVoicePush(deviceId, callId, ({ event }) => {
      if (event.type === 'error') fail(pushedVoiceError(event.text));
      else if (event.type === 'ended') fail(new Error('The computer stopped reading'));
      else onPush?.(event);
    }),
    api.subscribeEvents((event) => {
      if (losesDevice(event, deviceId)) fail(new Error('The connection was lost'));
    }),
  ];
  const ping = window.setInterval(() => {
    if (opened) void api.voiceRequest(deviceId, { op: 'ping', callId }).catch(fail);
  }, REMOTE_VOICE_CALL_PING_INTERVAL_MS);
  const run: Run = {
    address,
    stop: () => {
      if (current !== run) return;
      current = null;
      window.clearInterval(ping);
      window.removeEventListener('pagehide', run.stop);
      for (const off of unlisten) off();
      player.close();
      if (opening) {
        const ended = end();
        // It may have come too early for the computer to have anything to end.
        released = opened ? ended : opening.then(end, () => ended);
      }
      publish(null);
    },
  };
  current = run;
  window.addEventListener('pagehide', run.stop);
  publish({ address, playing: false });

  const isCurrent = () => current === run;
  const readPart = async (index: number): Promise<void> => {
    let timer = 0;
    const heard = new Promise<void>((resolve, reject) => {
      let seq = 0;
      timer = window.setTimeout(
        () => reject(new Error('The sound did not arrive')),
        REMOTE_REPLY_SEGMENT_TIMEOUT_MS,
      );
      onPush = (event) => {
        if (event.type !== 'realtime-audio-chunk' || event.itemId !== String(index)) return;
        if (event.seq !== seq++) return reject(new Error('A part of the sound is missing'));
        try {
          player.enqueue(base64ToUint8Array(event.pcmBase64), event.sampleRate);
        } catch (error) {
          return reject(error);
        }
        if (!reading?.playing) publish({ address, playing: true });
        if (event.done) resolve();
      };
    });
    try {
      await Promise.all([api.voiceRequest(deviceId, { op: 'read-segment', callId, index }), heard]);
    } finally {
      window.clearTimeout(timer);
    }
  };

  void (async () => {
    await released;
    if (!isCurrent()) return;
    opening = api.voiceRequest(deviceId, {
      op: 'open-reply',
      callId,
      sessionId,
      ...(botId ? { botId } : {}),
      messageId,
    });
    const answer = (await opening) as { count?: unknown } | null;
    if (!isCurrent()) return;
    opened = true;
    const count = Number(answer?.count);
    if (!Number.isSafeInteger(count) || count < 1) throw new Error('Nothing to read');
    for (let index = 0; index < count && isCurrent(); index += 1) {
      await readPart(index);
      await player.playedDownTo(index + 1 < count ? NEXT_PART_S : 0);
    }
    run.stop();
  })().catch(fail);
}
