import type {
  RemoteVoiceCallPushPayload,
  RemoteVoiceCallRecord,
  RemoteVoiceCallRequest,
} from '@cindy/device-link';
import { createDemoVoiceSettings } from './demoVoiceSettings';

const SAMPLE_RATE = 24_000;
const REPLY_PARTS = 2;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const refusal = (tag: string): Error =>
  Object.assign(new Error(`[IPC_ERROR] [${tag}] demo`), { code: 'IPC_ERROR', deviceAnswered: true });

function toBase64(samples: Int16Array): string {
  let binary = '';
  for (const byte of new Uint8Array(samples.buffer)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Soft hummed syllables in place of a voice. */
function hum(seconds: number, seed: number): Int16Array {
  const samples = new Int16Array(Math.floor(seconds * SAMPLE_RATE));
  for (let i = 0; i < samples.length; i += 1) {
    const time = i / SAMPLE_RATE;
    const syllable = Math.floor(time / 0.22);
    const pitch = 165 + ((syllable * 37 + seed * 23) % 60);
    const swell = Math.sin((Math.PI * (time % 0.22)) / 0.22) ** 2;
    const pause = syllable % 9 === 8 ? 0 : 1;
    const wave = Math.sin(2 * Math.PI * pitch * time) + 0.35 * Math.sin(4 * Math.PI * pitch * time);
    samples[i] = Math.round(wave * swell * pause * 3_600);
  }
  return samples;
}

/** Studio reads aloud and takes calls, the Linux box has no quota left, and the others have no voice. */
export function createDemoVoice(push: (deviceId: string, payload: RemoteVoiceCallPushPayload) => void) {
  const activeByDevice = new Map<string, string>();
  const settings = new Map([
    ['runner-studio', createDemoVoiceSettings(undefined, true)],
    ['runner-linux', createDemoVoiceSettings([], true)],
  ]);

  const speak = async (deviceId: string, callId: string, itemId: string, samples: Int16Array) => {
    const size = SAMPLE_RATE / 2;
    for (let seq = 0; seq * size < samples.length; seq += 1) {
      await wait(60);
      if (activeByDevice.get(deviceId) !== callId) throw refusal('VOICE_CALL_ENDED');
      push(deviceId, {
        callId,
        event: {
          type: 'realtime-audio-chunk',
          itemId,
          seq,
          pcmBase64: toBase64(samples.slice(seq * size, (seq + 1) * size)),
          sampleRate: SAMPLE_RATE,
          done: (seq + 1) * size >= samples.length,
        },
      });
    }
  };

  /** You ask, Studio thinks and answers, as often as you let it. */
  const converse = async (deviceId: string, callId: string, sessionId: string) => {
    const isOn = () => activeByDevice.get(deviceId) === callId;
    const turns: RemoteVoiceCallRecord['turns'] = [];
    const startedAt = Date.now();
    const say = (role: 'user' | 'assistant', text: string) => {
      turns.push({ id: `${callId}-${turns.length}`, role, text, at: Date.now() });
      push(deviceId, { callId, event: { type: 'call-record', record: { callId, startedAt, turns: [...turns], handoffs: [] } } });
    };
    for (let round = 0; isOn(); round += 1) {
      await wait(2_500);
      if (!isOn()) return;
      say('user', round % 2 ? '再说说下一步。' : '昨晚的构建怎么样了？');
      push(deviceId, { callId, event: { type: 'realtime-thinking' } });
      await wait(1_500);
      if (!isOn()) return;
      say('assistant', round % 2 ? '先补上测试，再合并。' : '构建通过了，只有一个测试偶尔失败。');
      await speak(deviceId, callId, `${sessionId}-${round}`, hum(4, round)).catch(() => undefined);
      await wait(5_000);
    }
  };

  const handle = async (deviceId: string, request: RemoteVoiceCallRequest): Promise<unknown> => {
    switch (request.op) {
      case 'probe':
        return {
          ...(deviceId === 'runner-studio' || deviceId === 'runner-linux'
            ? { available: true, readAloud: true }
            : { available: false, reason: 'model_unavailable' }),
        };
      case 'get-settings':
      case 'set-settings':
      case 'get-voices': {
        await wait(300);
        const answer = settings.get(deviceId);
        if (answer) return answer(request);
        throw Object.assign(new Error('[CHANNEL_NOT_ALLOWED] demo'), { code: 'CHANNEL_NOT_ALLOWED' });
      }
      case 'start':
        activeByDevice.set(deviceId, request.callId);
        await wait(700);
        if (deviceId === 'runner-linux') {
          if (activeByDevice.get(deviceId) === request.callId) activeByDevice.delete(deviceId);
          throw refusal('VOICE_QUOTA_EXCEEDED');
        }
        void converse(deviceId, request.callId, request.sessionId);
        return { callId: request.callId, inputGeneration: 0, mode: 'realtime' };
      case 'set-muted':
        return { inputGeneration: 0 };
      case 'audio':
      case 'ping':
        if (activeByDevice.get(deviceId) !== request.callId) throw refusal('VOICE_CALL_ENDED');
        return { ok: true };
      case 'open-reply':
        if (activeByDevice.has(deviceId)) throw refusal('VOICE_CONVERSATION_BUSY');
        activeByDevice.set(deviceId, request.callId);
        await wait(700);
        if (deviceId === 'runner-linux') {
          if (activeByDevice.get(deviceId) === request.callId) activeByDevice.delete(deviceId);
          throw refusal('VOICE_QUOTA_EXCEEDED');
        }
        return { count: REPLY_PARTS };
      case 'preview-voice':
        if (activeByDevice.has(deviceId)) throw refusal('VOICE_CONVERSATION_BUSY');
        activeByDevice.set(deviceId, request.callId);
        await wait(700);
        try {
          if (deviceId === 'runner-linux') throw refusal('VOICE_QUOTA_EXCEEDED');
          const seed = [...request.selection.voice].reduce((sum, letter) => sum + letter.charCodeAt(0), 0);
          await speak(deviceId, request.callId, request.callId, hum(3, seed));
        } finally {
          if (activeByDevice.get(deviceId) === request.callId) activeByDevice.delete(deviceId);
        }
        return { ok: true };
      case 'read-segment':
        await speak(deviceId, request.callId, String(request.index), hum(4, request.index));
        return { ok: true };
      case 'end':
        if (activeByDevice.get(deviceId) === request.callId) activeByDevice.delete(deviceId);
        return { ok: true };
      default:
        return { ok: true };
    }
  };

  return {
    handle,
    clear: () => {
      activeByDevice.clear();
    },
  };
}
