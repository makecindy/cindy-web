import { useId, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Play, RotateCcw, Square } from 'lucide-react';
import type { RemoteVoiceCallModelOption, RemoteVoiceCallVoiceOption } from '@cindy/device-link';
import { useI18n } from '../i18n';
import type { RunnerDevice } from '../types';
import { stopVoicePreview, type VoicePreviewSelection } from '../voice/voicePreview';
import { useVoicePreview } from '../voice/useVoicePreview';
import { listSpeechVoices, useSpeechVoices, useVoiceSettings } from '../voice/useVoiceSettings';
import {
  buddyView,
  chooseBuddyMode,
  chooseBuddyVoice,
  chooseRealtimeModel,
  chooseRealtimeVoice,
  conversationMode,
  DEFAULT,
  hasOwnVoiceSettings,
  realtimeView,
  restoredVoiceSettings,
  speechSelectionFor,
  speechView,
  voicesWith,
} from '../voice/voiceSettings';
import { ConfirmIconButton } from './ConfirmIconButton';
import { Spinner } from './Spinner';

function Row({ label, hint, children }: { label: string; hint?: string | null; children: ReactNode }) {
  return (
    <div className="nara-settings-row">
      <div className="nara-shortcut-info">
        <div className="nara-shortcut-label">{label}</div>
        {hint && <div className="nara-shortcut-desc">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

function Choice({
  group,
  label,
  hint,
  value,
  disabled,
  onChange,
  children,
}: {
  group: string;
  label: string;
  hint?: string | null;
  value: string | number;
  disabled: boolean;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <Row label={label} hint={hint}>
      <select
        className="nara-settings-select nara-voice-select"
        aria-label={`${group}: ${label}`}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </select>
    </Row>
  );
}

function Toggle({
  label,
  on,
  disabled,
  onChange,
}: {
  label: string;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <Row label={label}>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        className={`nara-switch ${on ? 'on' : ''}`}
        disabled={disabled}
        onClick={() => onChange(!on)}
      >
        <span className="nara-switch-thumb" />
      </button>
    </Row>
  );
}

interface VoiceChoiceOption {
  value: string;
  label: string;
  voice: string;
}

const choicesOf = (voices: readonly RemoteVoiceCallVoiceOption[]): VoiceChoiceOption[] =>
  voices.map(({ id, name }) => ({ value: id, label: name || id, voice: id }));

function VoiceChoice({
  group,
  value,
  options,
  saving,
  player,
  selectionFor,
  onChange,
}: {
  group: string;
  value: string;
  options: readonly VoiceChoiceOption[];
  saving: boolean;
  player: ReturnType<typeof useVoicePreview>;
  selectionFor: (voice: string) => VoicePreviewSelection;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const label = t('settings.voice.voice');
  const chosen = options.find((option) => option.value === value);
  return (
    <>
      <Row label={label}>
        <button
          type="button"
          className="nara-settings-select nara-voice-select nara-voice-trigger"
          aria-label={`${group}: ${label}`}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-describedby={`${listId}-chosen`}
          onClick={() => {
            if (open && player.preview?.id.startsWith(`${listId}:`)) stopVoicePreview();
            setOpen(!open);
          }}
        >
          <span id={`${listId}-chosen`}>{chosen?.label ?? value}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      </Row>
      {open && (
        <div id={listId} className="nara-voice-list" role="group" aria-label={`${group}: ${label}`}>
          <p className="nara-voice-cost">{t('settings.voice.previewCost')}</p>
          {options.map((option) => {
            const on = option.value === value;
            const id = `${listId}:${option.value}`;
            const active = player.preview?.id === id;
            const action = t(active ? 'settings.voice.previewStop' : 'settings.voice.preview', {
              voice: option.label,
            });
            const note = player.inCall
              ? t('settings.voice.previewAfterCall')
              : active
                ? action
                : `${action}\n${t('settings.voice.previewCost')}`;
            return (
              <div key={option.value} className={`nara-voice-option${on ? ' is-on' : ''}`}>
                <button
                  type="button"
                  className="nara-voice-option-name"
                  aria-pressed={on}
                  aria-disabled={saving || undefined}
                  onClick={() => {
                    if (!saving && !on) onChange(option.value);
                  }}
                >
                  <span>{option.label}</span>
                  {on && <Check size={14} aria-hidden="true" />}
                </button>
                {option.voice && (
                  <button
                    type="button"
                    className="nara-icon-btn"
                    title={note}
                    aria-label={action}
                    aria-busy={(active && !player.preview?.playing) || undefined}
                    disabled={player.inCall}
                    onClick={() => player.toggle(id, selectionFor(option.voice))}
                  >
                    {!active ? (
                      <Play size={14} aria-hidden="true" />
                    ) : player.preview?.playing ? (
                      <Square size={12} fill="currentColor" aria-hidden="true" />
                    ) : (
                      <Spinner size={14} />
                    )}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

const voiceOptions = (voices: readonly RemoteVoiceCallVoiceOption[]) =>
  voices.map((voice) => (
    <option key={voice.id} value={voice.id}>
      {voice.name || voice.id}
    </option>
  ));
const speedOptions = (speeds: readonly number[]) =>
  speeds.map((speed) => (
    <option key={speed} value={speed}>
      {speed}x
    </option>
  ));

export function VoiceSettings({ runners }: { runners: readonly RunnerDevice[] }) {
  const { t } = useI18n();
  const [chosen, setChosen] = useState<string | null>(null);
  const devices = runners.filter((runner) => runner.online && runner.remoteControlEnabled);
  const device = devices.find((each) => each.deviceId === chosen) ?? devices[0];
  return (
    <div className="nara-settings-stack">
      {!device && (
        <section className="nara-settings-card">
          <div className="nara-mcp-note">{t('settings.voice.noDevice')}</div>
        </section>
      )}
      {device && devices.length > 1 && (
        <section className="nara-settings-card">
          <Row label={t('settings.voice.device')}>
            <select
              className="nara-settings-select nara-voice-select"
              aria-label={t('settings.voice.device')}
              value={device.deviceId}
              onChange={(event) => setChosen(event.target.value)}
            >
              {devices.map((each) => (
                <option key={each.deviceId} value={each.deviceId}>
                  {each.name}
                </option>
              ))}
            </select>
          </Row>
        </section>
      )}
      {device && <DeviceVoice key={device.deviceId} device={device} />}
    </div>
  );
}

function DeviceVoice({ device }: { device: RunnerDevice }) {
  const { t } = useI18n();
  const { deviceId } = device;
  const { settings, state, saving, saveFailed, load, saveForAll } = useVoiceSettings(deviceId);
  const speech = settings && speechView(settings);
  const speechVoices = useSpeechVoices(deviceId, speech?.model);
  const player = useVoicePreview(
    deviceId,
    JSON.stringify(settings && [realtimeView(settings).selection, speech?.selection]),
  );
  if (!settings || !speech) {
    return (
      <section className="nara-settings-card">
        <div className="nara-mcp-note" role="status">
          {state === 'loading' && (
            <span className="nara-mcp-busy-dot" aria-label={t('settings.mcp.loading')} role="img" />
          )}
          {state === 'unsupported' && t('settings.voice.outdated', { device: device.name })}
          {state === 'failed' && (
            <>
              <span>{t('settings.voice.loadFailed')}</span>
              <button type="button" className="nara-btn nara-btn-ghost" onClick={load}>
                {t('settings.voice.retry')}
              </button>
            </>
          )}
        </div>
      </section>
    );
  }

  const mode = conversationMode(settings);
  const realtime = realtimeView(settings);
  const talk = t('settings.voice.conversation');
  const live = t('settings.voice.realtime');
  const read = t('settings.voice.readAloud');
  const nameOf = (model: RemoteVoiceCallModelOption) => model.name || model.id;
  const price = realtime.model?.estimatedPerMinute?.rangeLabel;
  const defaultModel = settings.models.find((model) => model.id === settings.resolvedDefault?.modelId);
  return (
    <>
      <section className="nara-settings-card">
        <div className="nara-settings-card-head nara-voice-head">
          <span>{talk}</span>
          {hasOwnVoiceSettings(settings) && (
            <ConfirmIconButton
              icon={<RotateCcw size={13} />}
              label={t('settings.voice.restore')}
              confirmLabel={t('settings.voice.restore')}
              target={settings}
              disabled={saving}
              onConfirm={(reviewed) => saveForAll(restoredVoiceSettings(reviewed))}
            />
          )}
        </div>
        {settings.models.length > 0 && (
          <Choice
            group={talk}
            label={t('settings.voice.mode')}
            hint={t(mode === 'realtime' ? 'settings.voice.realtimeHint' : 'settings.voice.speechHint')}
            value={mode}
            disabled={saving}
            onChange={(value) => saveForAll({ mode: value === 'speech' ? 'speech' : 'realtime' })}
          >
            <option value="realtime">{live}</option>
            <option value="speech">{t('settings.voice.speech')}</option>
          </Choice>
        )}
        {typeof settings.playInteractionSound === 'boolean' && (
          <Toggle
            label={t('settings.voice.cue')}
            on={settings.playInteractionSound}
            disabled={saving}
            onChange={(playInteractionSound) => saveForAll({ playInteractionSound })}
          />
        )}
        {typeof settings.openingGreeting === 'boolean' && (
          <Toggle
            label={t('settings.voice.greeting')}
            on={settings.openingGreeting}
            disabled={saving}
            onChange={(openingGreeting) => saveForAll({ openingGreeting })}
          />
        )}
      </section>

      {settings.models.length > 0 && (
        <section className="nara-settings-card">
          <div className="nara-settings-card-head">{live}</div>
          <Choice
            group={live}
            label={t('settings.voice.model')}
            hint={price && t('settings.voice.price', { model: nameOf(realtime.model!), price })}
            value={realtime.value}
            disabled={saving}
            onChange={(value) => saveForAll(chooseRealtimeModel(settings, value))}
          >
            {realtime.tiers.length === 0 && (
              <option value={DEFAULT}>
                {defaultModel
                  ? t('settings.voice.defaultsTo', { model: nameOf(defaultModel) })
                  : t('settings.voice.default')}
              </option>
            )}
            {realtime.tiers.map(({ tier, model }) => (
              <option key={tier} value={tier}>
                {`${t(tier === 'pro' ? 'settings.voice.tierPro' : 'settings.voice.tierStandard')} · ${nameOf(model)}`}
              </option>
            ))}
            {realtime.others.map(({ key, model }) => (
              <option key={key} value={key}>
                {`${nameOf(model)} · ${model.providerName}`}
              </option>
            ))}
          </Choice>
          {realtime.voices.length > 0 && settings.voicePreview && realtime.selection && (
            <VoiceChoice
              group={live}
              value={realtime.selection.voice}
              options={choicesOf(realtime.voices)}
              saving={saving}
              player={player}
              selectionFor={(voice) => ({ ...realtime.selection!, voice })}
              onChange={(voice) => saveForAll(chooseRealtimeVoice(realtime, { voice }))}
            />
          )}
          {realtime.voices.length > 0 && !(settings.voicePreview && realtime.selection) && (
            <Choice
              group={live}
              label={t('settings.voice.voice')}
              value={realtime.selection?.voice ?? ''}
              disabled={saving}
              onChange={(voice) => saveForAll(chooseRealtimeVoice(realtime, { voice }))}
            >
              {voiceOptions(realtime.voices)}
            </Choice>
          )}
          {realtime.speeds.length > 0 && (
            <Choice
              group={live}
              label={t('settings.voice.speed')}
              value={realtime.speed}
              disabled={saving}
              onChange={(speed) => saveForAll(chooseRealtimeVoice(realtime, { speed: Number(speed) }))}
            >
              {speedOptions(realtime.speeds)}
            </Choice>
          )}
        </section>
      )}

      <section className="nara-settings-card">
        <div className="nara-settings-card-head">{read}</div>
        <Choice
          group={read}
          label={t('settings.voice.model')}
          value={speech.value}
          disabled={saving}
          onChange={(value) => {
            const model = speech.models.find((each) => each.key === value)?.model;
            if (!model) return saveForAll({ speechSelection: null });
            const selection = speechSelectionFor(model);
            saveForAll(
              selection
                ? { speechSelection: selection }
                : listSpeechVoices(deviceId, model).then((voices) => {
                    const found = speechSelectionFor(model, voices);
                    if (!found) throw new Error('The model has no voice to start with');
                    return { speechSelection: found };
                  }),
            );
          }}
        >
          <option value={DEFAULT}>
            {t(settings.resolvedSpeechDefault ? 'settings.voice.default' : 'settings.voice.none')}
          </option>
          {speech.models.map(({ key, model }) => (
            <option key={key} value={key}>
              {`${model.name || model.id} · ${model.providerName}`}
            </option>
          ))}
        </Choice>
        {speech.selection && speech.protocol && (
          <>
            {settings.voicePreview ? (
              <VoiceChoice
                group={read}
                value={speech.selection.voice}
                options={choicesOf(voicesWith(speechVoices, speech.selection.voice))}
                saving={saving}
                player={player}
                selectionFor={(voice) => ({ ...speech.selection!, protocol: speech.protocol, voice })}
                onChange={(voice) =>
                  saveForAll({ speechSelection: { ...speech.selection!, protocol: speech.protocol, voice } })
                }
              />
            ) : (
              <Choice
                group={read}
                label={t('settings.voice.voice')}
                value={speech.selection.voice}
                disabled={saving}
                onChange={(voice) =>
                  saveForAll({ speechSelection: { ...speech.selection!, protocol: speech.protocol, voice } })
                }
              >
                {voiceOptions(voicesWith(speechVoices, speech.selection.voice))}
              </Choice>
            )}
            {speech.speeds.length > 0 && (
              <Choice
                group={read}
                label={t('settings.voice.speed')}
                value={speech.speed}
                disabled={saving}
                onChange={(speed) =>
                  saveForAll({
                    speechSelection: { ...speech.selection!, protocol: speech.protocol, speed: Number(speed) },
                  })
                }
              >
                {speedOptions(speech.speeds)}
              </Choice>
            )}
          </>
        )}
        <Toggle
          label={t('settings.voice.sentences')}
          on={settings.sentencePlayback !== false}
          disabled={saving}
          onChange={(sentencePlayback) => saveForAll({ sentencePlayback })}
        />
      </section>
      {(saveFailed || player.failure) && (
        <div className="nara-mcp-error" role="alert">
          {saveFailed ? t('settings.voice.saveFailed') : player.failure}
        </div>
      )}
    </>
  );
}

/** How a buddy sounds. Shows nothing where the computer has no voice for it. */
export function BuddyVoice({ deviceId, botId }: { deviceId: string; botId: string }) {
  const { t } = useI18n();
  const { settings, saving, saveFailed, saveForBuddy } = useVoiceSettings(deviceId, botId);
  const view = settings && buddyView(settings);
  const isSpeech = view?.mode === 'speech';
  const speechVoices = useSpeechVoices(deviceId, isSpeech ? view.speech.model : undefined);
  const selection = view && (isSpeech ? view.speech.selection : view.realtime.selection);
  const player = useVoicePreview(deviceId, JSON.stringify([selection, view?.ownVoice]));
  if (!settings || !view || !(view.canRealtime || view.speech.model)) return null;
  const title = t('settings.tab.voice');
  const common = t('settings.voice.common');
  const voices = isSpeech ? speechVoices : (view.realtime.model?.systemVoices ?? []);
  const commonVoice = voices.find((voice) => voice.id === view.commonVoice)?.name || view.commonVoice;
  const commonLabel = commonVoice ? `${common} · ${commonVoice}` : common;
  const offersVoice = isSpeech
    ? Boolean(view.speech.model)
    : Boolean(view.realtime.model) && view.realtime.voices.length > 0;
  return (
    <div className="nara-settings-card">
      <div className="nara-settings-card-head">{title}</div>
      <Choice
        group={title}
        label={t('settings.voice.mode')}
        value={view.ownMode ?? DEFAULT}
        disabled={saving}
        onChange={(value) =>
          saveForBuddy(
            chooseBuddyMode(settings, value === 'realtime' || value === 'speech' ? value : null),
          )
        }
      >
        <option value={DEFAULT}>{common}</option>
        {view.canRealtime && <option value="realtime">{t('settings.voice.realtime')}</option>}
        <option value="speech">{t('settings.voice.speech')}</option>
      </Choice>
      {offersVoice && settings.voicePreview && selection && (
        <VoiceChoice
          group={title}
          value={view.ownVoice ?? DEFAULT}
          options={[
            { value: DEFAULT, label: commonLabel, voice: view.commonVoice },
            ...choicesOf(voicesWith(voices, view.ownVoice ?? '')),
          ]}
          saving={saving}
          player={player}
          selectionFor={(voice) =>
            isSpeech
              ? { ...view.speech.selection!, protocol: view.speech.protocol, voice }
              : { ...view.realtime.selection!, voice }
          }
          onChange={(value) =>
            saveForBuddy(chooseBuddyVoice(settings, view, value === DEFAULT ? null : value))
          }
        />
      )}
      {offersVoice && !(settings.voicePreview && selection) && (
        <Choice
          group={title}
          label={t('settings.voice.voice')}
          value={view.ownVoice ?? DEFAULT}
          disabled={saving}
          onChange={(value) =>
            saveForBuddy(chooseBuddyVoice(settings, view, value === DEFAULT ? null : value))
          }
        >
          <option value={DEFAULT}>{commonLabel}</option>
          {voiceOptions(voicesWith(voices, view.ownVoice ?? ''))}
        </Choice>
      )}
      {(saveFailed || player.failure) && (
        <div className="nara-mcp-error" role="alert">
          {saveFailed ? t('settings.voice.saveFailed') : player.failure}
        </div>
      )}
    </div>
  );
}
