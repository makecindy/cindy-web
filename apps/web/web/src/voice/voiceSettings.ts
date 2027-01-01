import {
  voiceModelKey,
  type RemoteVoiceCallCompanionOverride,
  type RemoteVoiceCallMode,
  type RemoteVoiceCallModelOption,
  type RemoteVoiceCallProtocol,
  type RemoteVoiceCallRequest,
  type RemoteVoiceCallSelection,
  type RemoteVoiceCallSettingsResult,
  type RemoteVoiceCallSpeechModelOption,
  type RemoteVoiceCallSpeechSelection,
  type RemoteVoiceCallVoiceOption,
} from '@cindy/device-link';

export type VoiceSettings = RemoteVoiceCallSettingsResult;
type Change = Extract<RemoteVoiceCallRequest, { op: 'set-settings' }>;
export type GlobalVoiceChange = Omit<Extract<Change, { scope: 'global' }>, 'op' | 'scope'>;

/** What the computer picks by itself. */
export const DEFAULT = 'default';
const TIERS = ['standard', 'pro'] as const;
const SPEEDS = [0.85, 1, 1.1, 1.25, 1.5];
/** For a model of your own that does not list its voices. The other protocols know this one. */
const FIRST_VOICE: Readonly<Partial<Record<RemoteVoiceCallProtocol, string>>> = {
  'glm-realtime': 'tongtong',
  'gemini-live': 'Puck',
};

/** Computers before these settings leave out the mode. */
export function readVoiceSettings(answer: unknown): VoiceSettings | null {
  const settings = answer as Partial<VoiceSettings> | null;
  return settings && Array.isArray(settings.models) && settings.globalMode
    ? (settings as VoiceSettings)
    : null;
}

export const conversationMode = (settings: VoiceSettings): RemoteVoiceCallMode =>
  settings.models.length > 0 ? (settings.globalMode ?? 'realtime') : 'speech';

function speedsIn(
  range: { min: number; max: number; default?: number } | null | undefined,
  current: number,
): number[] {
  if (!range) return [];
  const edges = range.default === undefined ? [] : [range.min, range.default, range.max];
  const within = SPEEDS.filter((speed) => speed >= range.min && speed <= range.max);
  return [...new Set([...edges, ...within, current])].sort((a, b) => a - b);
}

/** Voices with the chosen one among them, even if the computer does not list it. */
export function voicesWith(
  voices: readonly RemoteVoiceCallVoiceOption[],
  current: string,
): RemoteVoiceCallVoiceOption[] {
  return current && !voices.some((voice) => voice.id === current)
    ? [{ id: current, name: current }, ...voices]
    : [...voices];
}

/** The models to choose from, each once, and the chosen one even if it is out of the list. */
function listed<T extends { providerId: string; id: string; agent?: string; pickerVisible?: boolean }>(
  models: readonly T[],
  chosenKey: string | null,
): { key: string; model: T }[] {
  const byKey = new Map<string, T>();
  for (const model of models) {
    const key = voiceModelKey(model);
    if (!byKey.has(key) && (model.pickerVisible !== false || key === chosenKey)) byKey.set(key, model);
  }
  return [...byKey].map(([key, model]) => ({ key, model }));
}

export function realtimeView(settings: VoiceSettings) {
  const own = settings.globalRealtimeSelection ?? null;
  const selection = own ?? settings.resolvedDefault;
  const ownKey = own ? voiceModelKey(own) : null;
  const key = selection ? voiceModelKey(selection) : null;
  const model = settings.models.find((each) => voiceModelKey(each) === key);
  const tiers = settings.globalRealtimeTier
    ? TIERS.flatMap((tier) => {
        const found = settings.models.find(
          (each) => each.providerId === 'xd' && each.recommendedTier === tier,
        );
        return found ? [{ tier, model: found }] : [];
      })
    : [];
  const tier = own
    ? null
    : ((tiers.find((each) => each.tier === settings.globalRealtimeTier) ?? tiers[0])?.tier ?? null);
  const recommended = new Set(tiers.map((each) => voiceModelKey(each.model)));
  const speed = selection?.speed ?? model?.realtimeVoice?.speed?.default ?? 1;
  const range = model?.realtimeVoice?.speed;
  return {
    selection,
    model,
    tiers,
    tier,
    others: listed(settings.models, ownKey).filter((each) => !recommended.has(each.key) || each.key === ownKey),
    value: tier ?? ownKey ?? DEFAULT,
    voices: selection && model?.realtimeVoice !== null ? voicesWith(model?.systemVoices ?? [], selection.voice) : [],
    speed,
    speeds:
      model?.realtimeVoice === undefined && selection?.protocol === 'openai-realtime'
        ? [...new Set([...SPEEDS, speed])].sort((a, b) => a - b)
        : speedsIn(range, speed),
  };
}
export type RealtimeView = ReturnType<typeof realtimeView>;

export function chooseRealtimeModel(settings: VoiceSettings, value: string): GlobalVoiceChange {
  const view = realtimeView(settings);
  const tier = view.tiers.find((each) => each.tier === value)?.tier;
  if (tier) return { realtimeTier: tier };
  const model = view.others.find((each) => each.key === value)?.model;
  return { realtimeSelection: model ? realtimeSelectionFor(model, settings) : null };
}

function realtimeSelectionFor(
  model: RemoteVoiceCallModelOption,
  settings: VoiceSettings,
): RemoteVoiceCallSelection {
  const last = settings.globalRealtimeSelection ?? settings.previousSelection;
  if (
    last &&
    voiceModelKey(last) === voiceModelKey(model) &&
    (!model.protocolLocked || last.protocol === model.protocol)
  ) {
    return last;
  }
  const protocol = model.protocol ?? 'openai-realtime';
  return {
    mode: 'realtime',
    providerId: model.providerId,
    ...(model.agent ? { agent: model.agent } : {}),
    modelId: model.id,
    protocol,
    voice:
      model.realtimeVoice === undefined
        ? (model.systemVoices[0]?.id ?? FIRST_VOICE[protocol] ?? 'marin')
        : (model.realtimeVoice?.defaultVoiceId ?? ''),
  };
}

/** The voice and speed of a recommended model belong to it, those of another one to your choice. */
export function chooseRealtimeVoice(
  { tier, selection }: RealtimeView,
  change: { voice?: string; speed?: number },
): GlobalVoiceChange | null {
  if (tier) return { realtimeTier: tier, realtimeTierVoice: change };
  return selection ? { realtimeSelection: { ...selection, ...change } } : null;
}

const speechProtocol = (model: RemoteVoiceCallSpeechModelOption | undefined) =>
  model?.protocol ?? (model?.providerId === 'xd' ? 'openai' : undefined);

export function speechView(settings: VoiceSettings) {
  const models = settings.speechModels ?? [];
  const own = settings.globalSpeechSelection ?? null;
  const ownKey = own ? voiceModelKey(own) : null;
  const selection = own ?? settings.resolvedSpeechDefault ?? null;
  const key = selection ? voiceModelKey(selection) : null;
  const model = models.find((each) => voiceModelKey(each) === key);
  const speed = selection?.speed ?? 1;
  return {
    selection,
    model,
    protocol: model?.protocolLocked
      ? speechProtocol(model)
      : (selection?.protocol ?? speechProtocol(model)),
    // Without a protocol a model cannot be used before somebody sets one on the computer.
    models: listed(models, ownKey).filter((each) => speechProtocol(each.model) || each.key === ownKey),
    value: ownKey ?? DEFAULT,
    speed,
    speeds: speedsIn(model?.speedRange, speed),
  };
}

/** Null while the model needs a voice that the computer did not name. */
export function speechSelectionFor(
  model: RemoteVoiceCallSpeechModelOption,
  voices: readonly RemoteVoiceCallVoiceOption[] = model.voices ?? [],
): RemoteVoiceCallSpeechSelection | null {
  const voice = model.defaultVoice || voices[0]?.id;
  const protocol = speechProtocol(model);
  if (!voice || !protocol) return null;
  return {
    mode: 'speech',
    providerId: model.providerId,
    ...(model.agent ? { agent: model.agent } : {}),
    modelId: model.id,
    protocol,
    voice,
  };
}

export const hasOwnVoiceSettings = (settings: VoiceSettings): boolean =>
  Boolean(
    settings.globalModeCustomized ||
      settings.globalRealtimeTierCustomized ||
      Object.keys(settings.globalRealtimeTierVoicePreferences ?? {}).length > 0 ||
      settings.globalRealtimeSelection ||
      settings.globalSpeechSelection ||
      settings.sentencePlaybackCustomized ||
      settings.openingGreetingCustomized,
  );

export const restoredVoiceSettings = (settings: VoiceSettings): GlobalVoiceChange => ({
  mode: null,
  realtimeSelection: null,
  speechSelection: null,
  sentencePlayback: null,
  ...(typeof settings.openingGreeting === 'boolean' ? { openingGreeting: null } : {}),
});

/** How one buddy differs from the settings of the computer. */
export function buddyView(settings: VoiceSettings) {
  const own = settings.companionOverride ?? {};
  const canRealtime = settings.models.length > 0;
  const ownMode = own.mode === 'realtime' && !canRealtime ? undefined : own.mode;
  const mode = canRealtime ? (ownMode ?? conversationMode(settings)) : 'speech';
  const realtime = realtimeView(settings);
  const speech = speechView(settings);
  const isSpeech = mode === 'speech';
  const voice = isSpeech ? own.speechVoice : own.realtimeVoice;
  const madeFor = isSpeech ? own.speechProtocol : own.realtimeProtocol;
  const protocol = isSpeech ? speech.protocol : realtime.selection?.protocol;
  const fits = !settings.voiceOverrideFallback && (!madeFor || madeFor === protocol);
  return {
    canRealtime,
    ownMode: ownMode ?? null,
    mode,
    realtime,
    speech,
    ownVoice: (fits && voice) || null,
    commonVoice: (isSpeech ? speech.selection?.voice : realtime.selection?.voice) ?? '',
  };
}
export type BuddyVoiceView = ReturnType<typeof buddyView>;

const orNull = (own: RemoteVoiceCallCompanionOverride) =>
  own.mode || own.realtimeVoice || own.speechVoice ? own : null;

export function chooseBuddyMode(
  settings: VoiceSettings,
  mode: RemoteVoiceCallMode | null,
): RemoteVoiceCallCompanionOverride | null {
  const { mode: _old, ...rest } = settings.companionOverride ?? {};
  return orNull(mode ? { ...rest, mode } : rest);
}

export function chooseBuddyVoice(
  settings: VoiceSettings,
  { mode, realtime, speech }: BuddyVoiceView,
  voice: string | null,
): RemoteVoiceCallCompanionOverride | null {
  const own = { ...settings.companionOverride };
  if (mode === 'speech') {
    delete own.speechVoice;
    delete own.speechProtocol;
    delete own.speechModelKey;
    if (!voice || !speech.selection || !speech.protocol) return orNull(own);
    return {
      ...own,
      speechVoice: voice,
      speechProtocol: speech.protocol,
      speechModelKey: voiceModelKey(speech.selection),
    };
  }
  delete own.realtimeVoice;
  delete own.realtimeProtocol;
  delete own.realtimeModelKey;
  if (!voice || !realtime.selection) return orNull(own);
  return {
    ...own,
    realtimeVoice: voice,
    realtimeProtocol: realtime.selection.protocol,
    realtimeModelKey: voiceModelKey(realtime.selection),
  };
}
