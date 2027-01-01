import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useI18n } from '../i18n';
import { stopReplyReading } from './replyReader';
import { isInVoiceCall, subscribeVoiceCall } from './voiceCall';
import { voiceErrorKey } from './voiceErrors';
import {
  getVoicePreview,
  startVoicePreview,
  stopVoicePreview,
  subscribeVoicePreview,
  type VoicePreviewSelection,
} from './voicePreview';

export function useVoicePreview(deviceId: string, selectionKey: string) {
  const { t } = useI18n();
  const preview = useSyncExternalStore(subscribeVoicePreview, getVoicePreview);
  const inCall = useSyncExternalStore(subscribeVoiceCall, isInVoiceCall);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    setFailure(null);
    return stopVoicePreview;
  }, [deviceId, selectionKey]);

  const toggle = useCallback(
    (id: string, selection: VoicePreviewSelection) => {
      setFailure(null);
      if (getVoicePreview()?.id === id) return stopVoicePreview();
      if (isInVoiceCall()) return;
      stopReplyReading();
      startVoicePreview(deviceId, id, selection, t('settings.voice.previewText'), (error) =>
        setFailure(t(voiceErrorKey(error) ?? 'settings.voice.previewFailed')),
      );
    },
    [deviceId, t],
  );
  return { preview, inCall, failure, toggle };
}
