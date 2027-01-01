import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  RemoteVoiceCallCompanionOverride,
  RemoteVoiceCallSpeechModelOption,
  RemoteVoiceCallVoiceOption,
  RemoteVoiceCallVoicesResult,
} from '@cindy/device-link';
import { api } from '../api';
import { isDeviceMissingChannelError } from '../net/channelErrors';
import { readVoiceSettings, type GlobalVoiceChange, type VoiceSettings } from './voiceSettings';

/** The voice settings a computer keeps, for everyone or for one buddy. */
export function useVoiceSettings(deviceId: string, botId?: string) {
  const [settings, setSettings] = useState<VoiceSettings | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unsupported' | 'failed'>('loading');
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const alive = useRef(0);

  const load = useCallback(() => {
    const turn = ++alive.current;
    setState('loading');
    void api.voiceRequest(deviceId, { op: 'get-settings', ...(botId ? { botId } : {}) }).then(
      (answer) => {
        if (turn !== alive.current) return;
        const found = readVoiceSettings(answer);
        setSettings(found);
        setState(found ? 'ready' : 'unsupported');
      },
      (error: unknown) => {
        if (turn !== alive.current) return;
        setState(isDeviceMissingChannelError(error) ? 'unsupported' : 'failed');
      },
    );
  }, [deviceId, botId]);

  useEffect(() => {
    load();
    return () => void (alive.current += 1);
  }, [load]);

  const save = useCallback(
    (make: () => Promise<unknown>) => {
      const turn = alive.current;
      setSaving(true);
      setSaveFailed(false);
      void make()
        .then((answer) => {
          const saved = readVoiceSettings(answer);
          if (!saved) throw new Error('The computer did not take the settings');
          if (turn === alive.current) setSettings(saved);
        })
        .catch(() => {
          if (turn === alive.current) setSaveFailed(true);
        })
        .finally(() => {
          if (turn === alive.current) setSaving(false);
        });
    },
    [],
  );
  const saveForAll = useCallback(
    (change: GlobalVoiceChange | null | Promise<GlobalVoiceChange>) => {
      if (!change) return;
      save(async () =>
        api.voiceRequest(deviceId, { op: 'set-settings', scope: 'global', ...(await change) }),
      );
    },
    [deviceId, save],
  );
  const saveForBuddy = useCallback(
    (override: RemoteVoiceCallCompanionOverride | null) => {
      if (botId) save(() => api.voiceRequest(deviceId, { op: 'set-settings', botId, override }));
    },
    [deviceId, botId, save],
  );

  return { settings, state, saving, saveFailed, load, saveForAll, saveForBuddy };
}

export async function listSpeechVoices(
  deviceId: string,
  model: RemoteVoiceCallSpeechModelOption,
): Promise<RemoteVoiceCallVoiceOption[]> {
  const answer = (await api.voiceRequest(deviceId, {
    op: 'get-voices',
    providerId: model.providerId,
    ...(model.agent ? { agent: model.agent } : {}),
    modelId: model.id,
    ...(model.protocol ? { protocol: model.protocol } : {}),
  })) as Partial<RemoteVoiceCallVoicesResult> | null;
  return Array.isArray(answer?.voices) ? answer.voices : [];
}

/** All voices of a speech model, starting with the ones the computer knows at once. */
export function useSpeechVoices(
  deviceId: string,
  model: RemoteVoiceCallSpeechModelOption | undefined,
): readonly RemoteVoiceCallVoiceOption[] {
  const [found, setFound] = useState<{ key: string; voices: RemoteVoiceCallVoiceOption[] } | null>(null);
  const key = model ? JSON.stringify([deviceId, model.providerId, model.agent, model.id, model.protocol]) : null;
  const wanted = useRef(model);
  wanted.current = model;
  useEffect(() => {
    if (!key || !wanted.current) return undefined;
    let live = true;
    void listSpeechVoices(deviceId, wanted.current).then(
      (voices) => {
        if (live) setFound({ key, voices });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [deviceId, key]);
  return found?.key === key && found.voices.length > 0 ? found.voices : (model?.voices ?? []);
}
