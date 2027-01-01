import { createContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useI18n } from '../i18n';
import {
  getReplyReading,
  startReplyReading,
  stopReplyReading,
  subscribeReplyReading,
  type ReplyAddress,
} from './replyReader';
import type { VoiceAccess } from './useVoiceAccess';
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

export function useReadAloud(
  voice: VoiceAccess | null,
  onToast?: (message: string, kind?: 'info' | 'error') => void,
): ReadAloud | null {
  const { t } = useI18n();
  const started = useRef<ReplyAddress | null>(null);
  const tell = useRef({ t, onToast });
  tell.current = { t, onToast };
  const reading = useSyncExternalStore(subscribeReplyReading, getReplyReading);

  useEffect(
    () => () => {
      if (started.current) stopReplyReading(started.current);
    },
    [voice?.key],
  );

  return useMemo(() => {
    if (!voice?.canRead) return null;
    const { deviceId, sessionId, botId } = voice;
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
  }, [voice, reading]);
}
