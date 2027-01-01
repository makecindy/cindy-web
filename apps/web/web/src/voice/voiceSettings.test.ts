import { describe, expect, it } from 'vitest';
import type { RemoteVoiceCallModelOption, RemoteVoiceCallSpeechModelOption } from '@cindy/device-link';
import {
  buddyView,
  chooseBuddyMode,
  chooseBuddyVoice,
  chooseRealtimeModel,
  chooseRealtimeVoice,
  conversationMode,
  DEFAULT,
  hasOwnVoiceSettings,
  readVoiceSettings,
  realtimeView,
  restoredVoiceSettings,
  speechSelectionFor,
  speechView,
  type VoiceSettings,
} from './voiceSettings';

const cindy = (tier: 'standard' | 'pro'): RemoteVoiceCallModelOption => ({
  id: `cindy/${tier}`,
  name: tier,
  providerId: 'xd',
  providerName: 'Cindy AI',
  protocol: 'openai-realtime',
  protocolLocked: true,
  recommendedTier: tier,
  systemVoices: [{ id: 'marin', name: 'Marin' }],
  realtimeVoice: { defaultVoiceId: 'marin', speed: { min: 0.5, max: 1.2, default: 1 } },
});
const hidden = { ...cindy('pro'), id: 'old', recommendedTier: undefined, pickerVisible: false };
const own: RemoteVoiceCallModelOption = {
  id: 'glm',
  name: 'GLM',
  providerId: 'zhipu',
  providerName: 'Zhipu',
  protocol: 'glm-realtime',
  protocolLocked: true,
  systemVoices: [],
};
const ownKey = JSON.stringify(['zhipu', '', 'glm']);
const ownSelection = {
  mode: 'realtime',
  providerId: 'zhipu',
  modelId: 'glm',
  protocol: 'glm-realtime',
  voice: 'tongtong',
} as const;
const speech: RemoteVoiceCallSpeechModelOption = {
  id: 'tts',
  name: 'TTS',
  providerId: 'xd',
  providerName: 'Cindy AI',
  protocolLocked: true,
  defaultVoice: 'clara',
};
const settings: VoiceSettings = {
  models: [cindy('standard'), cindy('pro'), hidden, own],
  selection: null,
  previousSelection: null,
  resolvedDefault: {
    mode: 'realtime',
    providerId: 'xd',
    modelId: 'cindy/standard',
    protocol: 'openai-realtime',
    voice: 'marin',
  },
  speechModels: [speech],
  globalMode: 'realtime',
  globalRealtimeTier: 'standard',
  resolvedSpeechDefault: {
    mode: 'speech',
    providerId: 'xd',
    modelId: 'tts',
    protocol: 'openai',
    voice: 'clara',
  },
  openingGreeting: true,
};

describe('the voice settings of a computer', () => {
  it('are not read from a computer that does not know them yet', () => {
    expect(readVoiceSettings(settings)).toBe(settings);
    expect(readVoiceSettings({ ...settings, globalMode: undefined })).toBeNull();
    expect(readVoiceSettings(null)).toBeNull();
  });

  it('fall back to speech without a realtime model', () => {
    expect(conversationMode(settings)).toBe('realtime');
    expect(conversationMode({ ...settings, models: [] })).toBe('speech');
  });

  it('offer recommended models by quality and the others by name', () => {
    const view = realtimeView(settings);
    expect(view.value).toBe('standard');
    expect(view.tiers.map(({ tier }) => tier)).toEqual(['standard', 'pro']);
    expect(view.others.map(({ model }) => model.id)).toEqual(['glm']);
    expect(view.speeds).toEqual([0.5, 0.85, 1, 1.1, 1.2]);
    expect(chooseRealtimeModel(settings, 'pro')).toEqual({ realtimeTier: 'pro' });
    expect(chooseRealtimeModel(settings, ownKey)).toEqual({ realtimeSelection: ownSelection });
    expect(chooseRealtimeModel(settings, DEFAULT)).toEqual({ realtimeSelection: null });
  });

  it('keep a voice with the recommended model, or with the chosen one', () => {
    expect(chooseRealtimeVoice(realtimeView(settings), { voice: 'cedar' })).toEqual({
      realtimeTier: 'standard',
      realtimeTierVoice: { voice: 'cedar' },
    });
    const view = realtimeView({ ...settings, globalRealtimeSelection: ownSelection });
    expect(view.value).toBe(ownKey);
    expect(view.voices).toEqual([{ id: 'tongtong', name: 'tongtong' }]);
    expect(chooseRealtimeVoice(view, { speed: 1.1 })).toEqual({
      realtimeSelection: { ...ownSelection, speed: 1.1 },
    });
  });

  it('offer only speech models that can be used as they are', () => {
    const unknown = { ...speech, id: 'x', providerId: 'mine', defaultVoice: undefined };
    const view = speechView({ ...settings, speechModels: [speech, unknown] });
    expect(view.models.map(({ model }) => model.id)).toEqual(['tts']);
    expect(view).toMatchObject({ value: DEFAULT, protocol: 'openai' });
    expect(speechSelectionFor(speech)).toMatchObject({
      modelId: 'tts',
      protocol: 'openai',
      voice: 'clara',
    });
    const silent = { ...speech, defaultVoice: undefined };
    expect(speechSelectionFor(silent)).toBeNull();
    expect(speechSelectionFor(silent, [{ id: 'theo', name: 'Theo' }])).toMatchObject({ voice: 'theo' });
  });

  it('can be restored when something was changed', () => {
    expect(hasOwnVoiceSettings(settings)).toBe(false);
    expect(hasOwnVoiceSettings({ ...settings, globalModeCustomized: true })).toBe(true);
    expect(restoredVoiceSettings(settings)).toEqual({
      mode: null,
      realtimeSelection: null,
      speechSelection: null,
      sentencePlayback: null,
      openingGreeting: null,
    });
    expect(restoredVoiceSettings({ ...settings, openingGreeting: undefined })).not.toHaveProperty(
      'openingGreeting',
    );
  });
});

describe('the voice of a buddy', () => {
  it('follows the computer until it gets its own, for the model it was chosen for', () => {
    const view = buddyView(settings);
    expect(view).toMatchObject({ mode: 'realtime', ownMode: null, ownVoice: null, commonVoice: 'marin' });
    const override = chooseBuddyVoice(settings, view, 'cedar');
    expect(override).toEqual({
      realtimeVoice: 'cedar',
      realtimeProtocol: 'openai-realtime',
      realtimeModelKey: JSON.stringify(['xd', '', 'cindy/standard']),
    });
    const changed = { ...settings, companionOverride: override };
    expect(buddyView(changed).ownVoice).toBe('cedar');
    expect(buddyView({ ...changed, voiceOverrideFallback: true }).ownVoice).toBeNull();
    expect(buddyView({ ...changed, globalRealtimeSelection: ownSelection }).ownVoice).toBeNull();
    expect(chooseBuddyVoice(changed, buddyView(changed), null)).toBeNull();
  });

  it('keeps one voice for each way of speaking', () => {
    const live = {
      ...settings,
      companionOverride: chooseBuddyVoice(settings, buddyView(settings), 'cedar'),
    };
    const spoken = { ...live, companionOverride: chooseBuddyMode(live, 'speech') };
    expect(buddyView(spoken)).toMatchObject({ mode: 'speech', ownVoice: null, commonVoice: 'clara' });
    const both = { ...spoken, companionOverride: chooseBuddyVoice(spoken, buddyView(spoken), 'theo') };
    expect(buddyView(both).ownVoice).toBe('theo');
    expect(chooseBuddyMode(both, null)).toMatchObject({ realtimeVoice: 'cedar', speechVoice: 'theo' });
    expect(chooseBuddyMode({ ...settings, companionOverride: { mode: 'speech' } }, null)).toBeNull();
  });
});
