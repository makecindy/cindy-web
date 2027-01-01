import {
  parseRemoteVoiceCallPushPayload,
  type RemoteVoiceCallPushPayload,
} from '@cindy/device-link';
import type { BrowserRuntimeContext } from './context';

export type VoicePushListener = (push: RemoteVoiceCallPushPayload) => void;

const keyOf = (deviceId: string, callId: string): string => JSON.stringify([deviceId, callId]);

/** Hears one call of this tab. The sound of a call reaches nothing else. */
export function onVoicePush(
  runtime: BrowserRuntimeContext,
  deviceId: string,
  callId: string,
  listener: VoicePushListener,
): () => void {
  const key = keyOf(deviceId, callId);
  runtime.voiceListeners.set(key, listener);
  return () => {
    if (runtime.voiceListeners.get(key) === listener) runtime.voiceListeners.delete(key);
  };
}

/** True when the call belongs to this tab. */
export function deliverVoicePush(runtime: BrowserRuntimeContext, data: unknown): boolean {
  const { deviceId, payload } = data as { deviceId: string; payload: unknown };
  const push = parseRemoteVoiceCallPushPayload(payload);
  const listener = push && runtime.voiceListeners.get(keyOf(deviceId, push.callId));
  if (!listener) return false;
  listener(push);
  return true;
}
