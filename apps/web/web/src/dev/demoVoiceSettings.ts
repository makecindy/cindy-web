import type {
  RemoteVoiceCallModelOption,
  RemoteVoiceCallRequest,
  RemoteVoiceCallSelection,
  RemoteVoiceCallSettingsResult,
  RemoteVoiceCallSpeechModelOption,
} from '@cindy/device-link';

const named = (...names: string[]) => names.map((name) => ({ id: name.toLowerCase(), name }));

const realtimeModel = (
  tier: 'standard' | 'pro',
  name: string,
  price: string,
): RemoteVoiceCallModelOption => ({
  id: tier === 'pro' ? 'cindy/realtime-pro' : 'cindy/realtime',
  name,
  providerId: 'xd',
  providerName: 'Cindy AI',
  protocol: 'openai-realtime',
  protocolLocked: true,
  recommendedTier: tier,
  systemVoices: named('Marin', 'Cedar', 'Coral', 'Sage'),
  realtimeVoice: { defaultVoiceId: 'marin', speed: { min: 0.5, max: 1.5, default: 1 } },
  estimatedPerMinute: { currency: 'USD', min: 0, max: 1, rangeLabel: price },
});
const REALTIME = [
  realtimeModel('standard', 'Cindy Realtime', '$0.03–0.06'),
  realtimeModel('pro', 'Cindy Realtime Pro', '$0.10–0.20'),
];
const SPEECH: RemoteVoiceCallSpeechModelOption[] = [
  {
    id: 'cindy/speech',
    name: 'Cindy Speech',
    providerId: 'xd',
    providerName: 'Cindy AI',
    protocolLocked: true,
    defaultVoice: 'clara',
    speedRange: { min: 0.5, max: 2 },
    voices: named('Clara', 'Theo'),
  },
  {
    id: 'eleven_v3',
    name: 'Eleven v3',
    providerId: 'elevenlabs',
    providerName: 'ElevenLabs',
    protocol: 'elevenlabs',
    protocolLocked: true,
  },
];

const selectionOf = (model: RemoteVoiceCallModelOption): RemoteVoiceCallSelection => ({
  mode: 'realtime',
  providerId: model.providerId,
  modelId: model.id,
  protocol: 'openai-realtime',
  voice: 'marin',
});

/** Keeps the voice settings of one demo computer. */
export function createDemoVoiceSettings(models = REALTIME, previews = false) {
  const initial = (): RemoteVoiceCallSettingsResult => ({
    models,
    selection: null,
    previousSelection: null,
    resolvedDefault: models[0] ? selectionOf(models[0]) : null,
    speechModels: SPEECH,
    globalMode: models.length > 0 ? 'realtime' : 'speech',
    globalRealtimeTier: 'standard',
    globalSpeechSelection: null,
    resolvedSpeechDefault: {
      mode: 'speech',
      providerId: 'xd',
      modelId: 'cindy/speech',
      protocol: 'openai',
      voice: 'clara',
    },
    sentencePlayback: true,
    openingGreeting: true,
    playInteractionSound: true,
    ...(previews ? { voicePreview: true as const } : {}),
  });
  let shared = initial();
  const overrides = new Map<string, RemoteVoiceCallSettingsResult['companionOverride']>();
  const read = (botId?: string) =>
    botId ? { ...shared, companionOverride: overrides.get(botId) ?? null } : shared;

  return (request: RemoteVoiceCallRequest): unknown => {
    if (request.op === 'get-voices') {
      return request.modelId === 'eleven_v3'
        ? { voices: named('Rachel', 'Adam', 'Bella'), source: 'provider' }
        : { voices: named('Clara', 'Theo'), source: 'system' };
    }
    if (request.op === 'get-settings') return read(request.botId);
    if (request.op !== 'set-settings') return { ok: true };
    if (!('scope' in request)) {
      if ('override' in request) overrides.set(request.botId, request.override);
      return read(request.botId);
    }
    if (request.mode === null) {
      shared = { ...initial(), playInteractionSound: shared.playInteractionSound };
      return shared;
    }
    const { mode, realtimeTier, realtimeTierVoice, speechSelection } = request;
    shared = { ...shared };
    if (mode) Object.assign(shared, { globalMode: mode, globalModeCustomized: true });
    if (realtimeTier) {
      const { globalRealtimeTierVoicePreferences: kept } = shared;
      const voice = { ...kept?.[realtimeTier], ...realtimeTierVoice };
      const model = models.find((each) => each.recommendedTier === realtimeTier);
      shared.globalRealtimeTier = realtimeTier;
      shared.globalRealtimeTierCustomized = realtimeTier !== 'standard';
      if (realtimeTierVoice) {
        shared.globalRealtimeTierVoicePreferences = { ...kept, [realtimeTier]: voice };
      }
      if (model) shared.resolvedDefault = { ...selectionOf(model), ...voice };
    }
    if (speechSelection !== undefined) shared.globalSpeechSelection = speechSelection;
    if (typeof request.sentencePlayback === 'boolean') {
      shared.sentencePlayback = request.sentencePlayback;
      shared.sentencePlaybackCustomized = true;
    }
    if (typeof request.openingGreeting === 'boolean') {
      shared.openingGreeting = request.openingGreeting;
      shared.openingGreetingCustomized = true;
    }
    if (typeof request.playInteractionSound === 'boolean') {
      shared.playInteractionSound = request.playInteractionSound;
    }
    return shared;
  };
}
