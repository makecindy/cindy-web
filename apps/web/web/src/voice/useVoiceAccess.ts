import { useEffect, useMemo, useState } from 'react';
import { isScopedPeer, type RemoteVoiceCallProbeResult } from '@cindy/device-link';
import { api } from '../api';
import { isBuddyPersonalThread } from '../net/buddyTasks';
import type { UnifiedThread } from '../types';

export interface VoiceAccess {
  /** Changes with the task and the account. */
  key: string;
  deviceId: string;
  sessionId: string;
  botId?: string;
  canRead: boolean;
  canCall: boolean;
}

/** What the computer of this task can do with its voice, or null while that is not known. */
export function useVoiceAccess(
  thread: UnifiedThread,
  accountScope: string,
  enabled: boolean,
): VoiceAccess | null {
  const { executorId: deviceId, sessionId } = thread;
  const botId = (isBuddyPersonalThread(thread) && thread.companionId) || undefined;
  const key =
    enabled && sessionId && !isScopedPeer(deviceId)
      ? JSON.stringify([accountScope, deviceId, sessionId, botId])
      : null;
  const [found, setFound] = useState<{ key: string; probe: Partial<RemoteVoiceCallProbeResult> } | null>(null);

  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    void api
      .voiceRequest(deviceId, { op: 'probe', sessionId, ...(botId ? { botId } : {}) })
      .then((answer) => {
        if (live && answer) setFound({ key, probe: answer as Partial<RemoteVoiceCallProbeResult> });
      })
      // A computer that cannot tell has no voice either.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [key, deviceId, sessionId, botId]);

  return useMemo(() => {
    if (!key || found?.key !== key) return null;
    const { readAloud, available, reason } = found.probe;
    return {
      key,
      deviceId,
      sessionId,
      ...(botId ? { botId } : {}),
      canRead: readAloud === true,
      // Busy passes, so the button stays and the call says so.
      canCall: available === true || reason === 'busy',
    };
  }, [key, found, deviceId, sessionId, botId]);
}
