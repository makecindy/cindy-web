import { createContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { isScopedPeer } from '@cindy/device-link';
import { api } from '../api';
import { useI18n } from '../i18n';
import { isBuddyPersonalThread } from '../net/buddyTasks';
import type { UnifiedThread } from '../types';
import {
  getReplyReading,
  startReplyReading,
  stopReplyReading,
  subscribeReplyReading,
  type ReplyAddress,
} from './replyReader';
import { voiceErrorKey } from './voiceErrors';

export interface ReadAloud {
  /** The message that is being read, and whether it can be heard yet. */
  messageId: string | null;
  playing: boolean;
  /** Reads this message, or stops it. */
  toggle: (messageId: string) => void;
}

/** Null where the computer cannot read aloud. */
export const ReadAloudContext = createContext<ReadAloud | null>(null);

export function useReadAloud({
  thread,
  accountScope,
  enabled,
  onToast,
}: {
  thread: UnifiedThread;
  accountScope: string;
  enabled: boolean;
  onToast?: (message: string, kind?: 'info' | 'error') => void;
}): ReadAloud | null {
  const { t } = useI18n();
  const { executorId: deviceId, sessionId } = thread;
  const botId = (isBuddyPersonalThread(thread) && thread.companionId) || undefined;
  const key =
    enabled && sessionId && !isScopedPeer(deviceId)
      ? JSON.stringify([accountScope, deviceId, sessionId, botId])
      : null;
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const started = useRef<ReplyAddress | null>(null);
  const tell = useRef({ t, onToast });
  tell.current = { t, onToast };
  const reading = useSyncExternalStore(subscribeReplyReading, getReplyReading);

  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    void api
      .voiceRequest(deviceId, { op: 'probe', sessionId, ...(botId ? { botId } : {}) })
      .then((answer) => {
        if (live && (answer as { readAloud?: unknown } | null)?.readAloud === true) setReadyKey(key);
      })
      // A computer that cannot tell cannot read aloud either.
      .catch(() => undefined);
    return () => {
      live = false;
      if (started.current) stopReplyReading(started.current);
    };
  }, [key, deviceId, sessionId, botId]);

  return useMemo(() => {
    if (!key || readyKey !== key) return null;
    const mine =
      reading?.address.deviceId === deviceId && reading.address.sessionId === sessionId
        ? reading
        : null;
    return {
      messageId: mine?.address.messageId ?? null,
      playing: mine?.playing ?? false,
      toggle: (messageId) => {
        if (mine?.address.messageId === messageId) return stopReplyReading(mine.address);
        const address = { deviceId, sessionId, ...(botId ? { botId } : {}), messageId };
        started.current = address;
        startReplyReading(address, (error) => {
          const { t: text, onToast: toast } = tell.current;
          toast?.(text(voiceErrorKey(error) ?? 'readAloud.failed'), 'error');
        });
      },
    };
  }, [key, readyKey, reading, deviceId, sessionId, botId]);
}
