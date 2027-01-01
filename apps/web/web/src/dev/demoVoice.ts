import type { RemoteVoiceCallPushPayload, RemoteVoiceCallRequest } from '@cindy/device-link';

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

/** Studio reads aloud, the Linux box has no quota left, and the others cannot. */
export function createDemoVoice(push: (deviceId: string, payload: RemoteVoiceCallPushPayload) => void) {
  let active: string | null = null;

  const speak = async (deviceId: string, callId: string, itemId: string, samples: Int16Array) => {
    const size = SAMPLE_RATE / 2;
    for (let seq = 0; seq * size < samples.length; seq += 1) {
      await wait(60);
      if (active !== callId) throw refusal('VOICE_CALL_ENDED');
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

  return async (deviceId: string, request: RemoteVoiceCallRequest): Promise<unknown> => {
    switch (request.op) {
      case 'probe':
        return {
          available: false,
          reason: 'model_unavailable',
          ...(deviceId === 'runner-studio' || deviceId === 'runner-linux' ? { readAloud: true } : {}),
        };
      case 'open-reply':
        if (active) throw refusal('VOICE_CONVERSATION_BUSY');
        active = request.callId;
        await wait(700);
        if (deviceId === 'runner-linux') {
          active = null;
          throw refusal('VOICE_QUOTA_EXCEEDED');
        }
        return { count: REPLY_PARTS };
      case 'read-segment':
        await speak(deviceId, request.callId, String(request.index), hum(4, request.index));
        return { ok: true };
      case 'end':
        if (active === request.callId) active = null;
        return { ok: true };
      default:
        return { ok: true };
    }
  };
}
