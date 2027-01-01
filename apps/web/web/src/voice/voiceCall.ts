import {
  REMOTE_VOICE_CALL_PING_INTERVAL_MS,
  remoteVoiceExitIntent,
  type RemoteVoiceCallPushPayload,
  type RemoteVoiceCallRequest,
  type RemoteVoiceCallSetMutedResult,
  type RemoteVoiceCallStartResult,
} from '@cindy/device-link';
import { registerAccountCacheReset } from '../accountCacheReset';
import { api } from '../api';
import type { MessageKey } from '../i18n';
import { base64ToUint8Array, randomUuid, uint8ArrayToBase64 } from '../net/browserCrypto';
import { readHostErrorCode } from '../net/channelErrors';
import { COARSE_TOUCH_MEDIA_QUERY } from '../responsive';
import { CallAudio } from './callAudio';
import { stopReplyReading } from './replyReader';
import { pushedVoiceError, voiceErrorKey } from './voiceErrors';
import { losesDevice } from './voiceLink';
import { stopVoicePreview } from './voicePreview';
import { releasePendingVoice, voiceReleased } from './voiceRelease';

export interface CallAddress {
  threadId: string;
  deviceId: string;
  sessionId: string;
  botId?: string;
  title: string;
  locale: string;
}

export interface VoiceCall {
  address: CallAddress;
  phase: 'connecting' | 'listening' | 'thinking' | 'speaking' | 'ended';
  startedAt: number | null;
  muted: boolean;
  /** The last thing that was said, by you or by the other side. */
  words: { mine: boolean; text: string } | null;
  /** You are in the middle of a sentence that can be sent now. */
  canFinish: boolean;
  reconnecting: { attempt: number; max: number } | null;
  /** When the call ends, after a goodbye. */
  leavesAt: number | null;
  /** Why it ended, when you did not end it. */
  problem: MessageKey | null;
}

interface Run {
  threadId: string;
  audio: CallAudio;
  stop: (problem: MessageKey | null, release?: boolean) => void;
  toggleMute: () => Promise<void>;
  interrupt: () => void;
  finishUtterance: () => void;
  stay: () => void;
  askQuestion: () => void;
}

/** At most half a second waits for a slow connection. What is older is not worth hearing. */
const MAX_WAITING_BYTES = 16_000;
/** What you said. These belong to one round of the microphone, and a mute starts a new one. */
const INPUT_EVENTS: ReadonlySet<RemoteVoiceCallPushPayload['event']['type']> = new Set([
  'draft',
  'utterance',
  'realtime-input-start',
  'realtime-utterance',
]);
const FAREWELL_MS = 5_000;
/** Lets the first tone ring out. */
const GREETING_DELAY_MS = 300;

let current: Run | null = null;
let call: VoiceCall | null = null;
/** The open questions that take what you say, instead of the chat. Several tasks can be on screen. */
const questions = new Set<{ threadId: string; receive: (text: string) => void }>();
const listeners = new Set<() => void>();

function publish(next: VoiceCall | null): void {
  call = next;
  for (const listener of [...listeners]) listener();
}

export function subscribeVoiceCall(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getVoiceCall = (): VoiceCall | null => call;
/** Whether the microphone of this tab may be on. */
export const isInVoiceCall = (): boolean => current !== null;
export const getCallLevel = (): number =>
  current && call && !(call.muted && call.phase !== 'speaking')
    ? current.audio.level(call.phase === 'speaking')
    : 0;

/** Hangs up, or clears away why the last call ended. */
export function endVoiceCall(): void {
  if (current) current.stop(null);
  else if (call) publish(null);
}

registerAccountCacheReset(() => {
  if (current) current.stop(null, false);
  else if (call) publish(null);
});
export const toggleCallMute = (): void => void current?.toggleMute();
export const interruptCall = (): void => current?.interrupt();
export const finishCallUtterance = (): void => current?.finishUtterance();
export const stayInCall = (): void => current?.stay();

/** While a question is open in the task of the call, what you say becomes its answer. */
export function answerByVoice(threadId: string, receive: (text: string) => void): () => void {
  const mine = { threadId, receive };
  questions.add(mine);
  current?.askQuestion();
  return () => {
    questions.delete(mine);
    current?.askQuestion();
  };
}

/** Calls the computer. Only a click may do this, as it turns the microphone on. */
export function startVoiceCall(address: CallAddress): void {
  const audio = new CallAudio();
  stopReplyReading();
  stopVoicePreview();
  current?.stop(null);

  const { deviceId, sessionId, botId, locale, threadId } = address;
  const callId = randomUuid();
  const send = (request: RemoteVoiceCallRequest) => api.voiceRequest(deviceId, request);
  const tell = (request: RemoteVoiceCallRequest) => void send(request).catch(() => undefined);

  let starting: Promise<unknown> | null = null;
  let opened = false;
  let cues = true;
  let isSpeechModel = false;
  let inputGeneration = 0;
  let muting = 0;
  let asked = false;
  let missedPings = 0;
  /** Somebody said something, so it is too late for a greeting. */
  let begun = false;
  let thinking = false;
  let lastItem: string | null = null;
  let hushedItem: string | null = null;
  let farewell = 0;
  let greeting = 0;
  let waiting: Uint8Array[] = [];
  let sending = false;

  const isCurrent = () => current === run;
  const show = (next: Partial<VoiceCall>) => {
    if (isCurrent() && call) publish({ ...call, ...next });
  };
  const fail = (error: unknown) => run.stop(voiceErrorKey(error) ?? 'voiceCall.error.connection');
  const isOver = (error: unknown) => readHostErrorCode(error) === 'VOICE_CALL_ENDED';
  const question = () => [...questions].findLast((each) => each.threadId === threadId);

  const stay = () => {
    window.clearTimeout(farewell);
    if (call?.leavesAt) show({ leavesAt: null });
  };
  const hush = () => {
    const position = audio.hush();
    hushedItem = lastItem;
    thinking = false;
    return position;
  };
  const interrupt = () => {
    const position = hush();
    if (call?.phase === 'speaking') show({ phase: 'listening' });
    tell({ op: 'interrupt', callId, ...(position ? { position } : {}) });
  };

  const sendSound = async () => {
    if (sending) return;
    sending = true;
    try {
      while (isCurrent() && waiting.length > 0) {
        const pcm = new Uint8Array(waiting.reduce((sum, piece) => sum + piece.length, 0));
        let offset = 0;
        for (const piece of waiting) {
          pcm.set(piece, offset);
          offset += piece.length;
        }
        waiting = [];
        await send({ op: 'audio', callId, inputGeneration, pcmBase64: uint8ArrayToBase64(pcm) });
      }
    } catch (error) {
      if (isCurrent() && isOver(error)) fail(error);
    } finally {
      sending = false;
    }
  };
  const onSound = (pcm: Uint8Array) => {
    if (!isCurrent() || !opened || !call || call.muted || call.reconnecting) return;
    waiting.push(pcm);
    while (waiting.reduce((sum, piece) => sum + piece.length, 0) > MAX_WAITING_BYTES) waiting.shift();
    void sendSound();
  };

  const heard = (text: string, isAnswer: boolean) => {
    const intent = remoteVoiceExitIntent(text);
    if (intent === 'command') return run.stop(null);
    if (intent === 'farewell') {
      window.clearTimeout(farewell);
      farewell = window.setTimeout(() => run.stop(null), FAREWELL_MS);
      return show({ leavesAt: Date.now() + FAREWELL_MS });
    }
    if (isAnswer && text.trim()) question()?.receive(text.trim());
  };

  const onPush = (event: RemoteVoiceCallPushPayload['event']): void => {
    switch (event.type) {
      case 'call-record': {
        const turn = event.record.turns.findLast(({ text }) => text.trim());
        if (turn) show({ words: { mine: turn.role === 'user', text: turn.text } });
        return;
      }
      case 'draft':
        if (!event.text.trim()) return show({ canFinish: false });
        begun = true;
        stay();
        return show({ words: { mine: true, text: event.text }, canFinish: isSpeechModel });
      case 'utterance':
        begun = true;
        stay();
        show({ canFinish: false });
        return heard(event.text, true);
      case 'realtime-utterance':
        begun = true;
        return heard(event.text, event.question);
      case 'realtime-input-start':
        begun = true;
        stay();
        return show({ phase: 'listening' });
      case 'realtime-thinking':
        begun = true;
        thinking = true;
        if (call?.phase !== 'speaking') show({ phase: 'thinking' });
        return;
      case 'realtime-interrupt': {
        const position = hush();
        show({ phase: 'listening' });
        if (isSpeechModel) return;
        const { throughResponse } = event;
        return tell({ op: 'interrupt', callId, throughResponse, ...(position ? { position } : {}) });
      }
      case 'realtime-audio-chunk': {
        const { itemId, pcmBase64, sampleRate, done } = event;
        if (itemId === hushedItem) return;
        begun = true;
        lastItem = itemId;
        if (question()) return interrupt();
        thinking = false;
        audio.play(itemId, base64ToUint8Array(pcmBase64), sampleRate);
        if (call?.phase !== 'speaking') show({ phase: 'speaking' });
        if (!done) return;
        const quiet = () => {
          if (lastItem !== itemId || call?.phase !== 'speaking') return;
          show({ phase: thinking ? 'thinking' : 'listening' });
        };
        void audio.playedAll().then(quiet, quiet);
        return;
      }
      case 'realtime-reconnecting':
        begun = true;
        stay();
        hush();
        waiting = [];
        if (cues && !call?.reconnecting) audio.cue('lost');
        return show({
          phase: 'connecting',
          reconnecting: { attempt: event.attempt, max: event.maxAttempts },
        });
      case 'realtime-reconnected':
        if (cues && call?.reconnecting) audio.cue('back');
        return show({ phase: 'listening', reconnecting: null });
      case 'error':
        return fail(pushedVoiceError(event.text));
      case 'ended':
        return run.stop(opened ? null : 'voiceCall.error.connection');
    }
  };

  const unlisten = [
    api.onVoicePush(deviceId, callId, ({ event, inputGeneration: round = inputGeneration }) => {
      if (!isCurrent()) return;
      if (INPUT_EVENTS.has(event.type) && (call?.muted || round !== inputGeneration)) return;
      onPush(event);
    }),
    api.subscribeEvents((event) => {
      if (losesDevice(event, deviceId)) run.stop('voiceCall.error.offline');
    }),
  ];
  const ping = window.setInterval(() => {
    if (!opened) return;
    send({ op: 'ping', callId }).then(
      () => (missedPings = 0),
      (error) => {
        missedPings += 1;
        if (missedPings > 1 || isOver(error)) fail(error);
      },
    );
  }, REMOTE_VOICE_CALL_PING_INTERVAL_MS);
  const onPageHide = () => run.stop(null);
  // A phone stops the microphone of a page in the background, without telling the page.
  const onVisibility = () => {
    if (document.hidden && window.matchMedia(COARSE_TOUCH_MEDIA_QUERY).matches) {
      run.stop('voiceCall.error.background');
    }
  };

  const run: Run = {
    threadId,
    audio,
    interrupt,
    stay,
    stop: (problem, release = true) => {
      if (!isCurrent() || !call) return;
      const last = call;
      current = null;
      audio.close();
      waiting = [];
      window.clearInterval(ping);
      window.clearTimeout(farewell);
      window.clearTimeout(greeting);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibility);
      for (const off of unlisten) off();
      if (release && starting) {
        const end = () => send({ op: 'end', callId }).catch(() => undefined);
        releasePendingVoice(deviceId, starting, opened, end);
      }
      publish(problem ? { ...last, phase: 'ended', words: null, leavesAt: null, problem } : null);
    },
    toggleMute: async () => {
      if (!opened || !call) return;
      const turn = ++muting;
      const muted = !call.muted;
      if (muted) {
        begun = true;
        waiting = [];
        audio.setMuted(true);
        show({ muted, canFinish: false });
      }
      const answer = (await send({ op: 'set-muted', callId, muted }).catch((error: unknown) => {
        if (isCurrent() && isOver(error)) fail(error);
      })) as RemoteVoiceCallSetMutedResult | undefined;
      if (!isCurrent() || turn !== muting || !answer) return;
      inputGeneration = answer.inputGeneration;
      if (muted) return;
      audio.setMuted(false);
      show({ muted });
    },
    finishUtterance: () => {
      show({ canFinish: false });
      tell({ op: 'finish-utterance', callId });
    },
    askQuestion: () => {
      const pending = question() !== undefined;
      if (!opened || pending === asked) return;
      asked = pending;
      if (pending && call?.phase === 'speaking') interrupt();
      tell({ op: 'set-question', callId, pending });
    },
  };
  current = run;
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', onVisibility);
  publish({
    address,
    phase: 'connecting',
    startedAt: null,
    muted: false,
    words: null,
    canFinish: false,
    reconnecting: null,
    leavesAt: null,
    problem: null,
  });

  const microphone = audio.listen(onSound, () => run.stop('voiceCall.error.microphone'));
  void (async () => {
    try {
      await microphone;
    } catch (error) {
      const refused = error instanceof DOMException && error.name === 'NotAllowedError';
      return run.stop(refused ? 'voiceCall.error.permission' : 'voiceCall.error.microphone');
    }
    await voiceReleased(deviceId);
    if (!isCurrent()) return;
    starting = send({ op: 'start', callId, sessionId, locale, ...(botId ? { botId } : {}) });
    try {
      const answer = (await starting) as RemoteVoiceCallStartResult;
      if (!isCurrent()) return;
      opened = true;
      cues = answer.playInteractionSound !== false;
      isSpeechModel = answer.mode === 'speech';
      inputGeneration = answer.inputGeneration;
      show({ phase: 'listening', startedAt: Date.now() });
      if (cues) audio.cue('connected');
      run.askQuestion();
      if (!answer.openingGreeting) return;
      greeting = window.setTimeout(() => {
        if (!begun && !question()) tell({ op: 'play-opening-greeting', callId });
      }, GREETING_DELAY_MS);
    } catch (error) {
      if (isCurrent()) fail(error);
    }
  })();
}
