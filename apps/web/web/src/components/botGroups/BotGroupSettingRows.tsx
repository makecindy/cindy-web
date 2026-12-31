import type { ReactNode } from 'react';
import type { BotGroupEnding, BotGroupJoinDecision } from '../../net/botGroups';
import type { PluginConfirmPrompt } from '../PluginDialogs';
import type { BotGroupSettingsPatch } from '../../useBotGroupChat';

export type BotGroupSettingsAction =
  | { kind: 'update'; patch: BotGroupSettingsPatch; revision: number | undefined }
  | { kind: 'add'; botId: string }
  | { kind: 'remove'; actorId: string; revision: number | undefined }
  | { kind: 'decide'; requestId: string; decision: BotGroupJoinDecision }
  | { kind: 'end'; ending: BotGroupEnding; input?: Record<string, unknown> };

/** Runs an action, after the user agreed to `ask` when it is given. */
export type BotGroupSettingsStep = (
  action: BotGroupSettingsAction,
  ask?: Omit<PluginConfirmPrompt, 'id'>,
) => void;

export function SettingRow({
  label,
  hint,
  className = '',
  children,
}: {
  label: string;
  hint?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`nara-settings-row ${className}`}>
      <div className="nara-shortcut-info">
        <div className="nara-shortcut-label">{label}</div>
        {hint && <div className="nara-shortcut-desc">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

export function ChoiceRow<T extends string>({
  label,
  hint,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  disabled: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <SettingRow label={label} hint={hint}>
      <select
        className="nara-settings-select"
        value={value}
        aria-label={label}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value as T)}
      >
        {options.map(([id, text]) => (
          <option key={id} value={id}>
            {text}
          </option>
        ))}
      </select>
    </SettingRow>
  );
}

export function SwitchRow({
  label,
  hint,
  on,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <SettingRow label={label} hint={hint} className="nara-bg-settings-inline">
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
    </SettingRow>
  );
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="nara-settings-card">
      {title && <div className="nara-settings-card-head">{title}</div>}
      {children}
    </section>
  );
}
