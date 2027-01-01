import { useSyncExternalStore } from 'react';
import { AudioLines } from 'lucide-react';
import { useI18n } from '../i18n';
import type { VoiceAccess } from '../voice/useVoiceAccess';
import { isInVoiceCall, startVoiceCall, subscribeVoiceCall } from '../voice/voiceCall';

export function VoiceCallButton({
  voice,
  threadId,
  title,
}: {
  voice: VoiceAccess;
  threadId: string;
  title: string;
}) {
  const { t, locale } = useI18n();
  const busy = useSyncExternalStore(subscribeVoiceCall, isInVoiceCall);
  return (
    <button
      type="button"
      className="nara-send-circle"
      disabled={busy}
      title={t('voiceCall.start')}
      aria-label={t('voiceCall.start')}
      onClick={() => {
        const { deviceId, sessionId, botId } = voice;
        startVoiceCall({
          threadId,
          deviceId,
          sessionId,
          ...(botId ? { botId } : {}),
          title,
          locale,
        });
      }}
    >
      <AudioLines size={15} />
    </button>
  );
}
