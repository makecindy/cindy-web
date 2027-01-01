import type { MessageKey } from '../i18n';
import { readHostErrorCode } from '../net/channelErrors';

const REASONS: Readonly<Record<string, MessageKey>> = {
  VOICE_CONVERSATION_BUSY: 'voice.busy',
  VOICE_QUOTA_EXCEEDED: 'voice.quota',
  VOICE_MODEL_UNAVAILABLE: 'voice.noModel',
};

/** Why the computer does not speak, or null when it did not say. */
export function voiceErrorKey(error: unknown): MessageKey | null {
  return REASONS[readHostErrorCode(error) ?? ''] ?? null;
}

/** An error the computer pushed in the middle of a call. */
export function pushedVoiceError(text: string): Error {
  return Object.assign(new Error(text), text === 'quota' ? { code: 'VOICE_QUOTA_EXCEEDED' } : {});
}
