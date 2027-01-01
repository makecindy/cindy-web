import { useState } from 'react';
import { EyeOff } from 'lucide-react';
import type { BotGroupRemoteChatData } from '@cindy/maker-shared/botGroupChat';
import {
  groupAssistantComputerOptions,
  type GroupAssistantComputerOption,
} from '@cindy/maker-shared/botGroupPresentation';
import { useI18n } from '../../i18n';
import type { RunnerDevice } from '../../types';

/** The computers that may run the group's Cindy for the user; empty when none can be chosen. */
export function useAssistantComputers(
  group: BotGroupRemoteChatData | null,
  runners: readonly RunnerDevice[],
): GroupAssistantComputerOption[] {
  const { t } = useI18n();
  return (
    groupAssistantComputerOptions(
      group?.assistantComputers,
      runners,
      t('buddy.settings.unknownDevice'),
      { selectedId: group?.assistantDeviceId },
    ) ?? []
  );
}

/** Requests to the group's Cindy that wait until the user names a computer for them. */
export function BotGroupComputerWait({
  group,
  runners,
  busy,
  disabled,
  onContinue,
  onCancel,
}: {
  group: BotGroupRemoteChatData;
  runners: readonly RunnerDevice[];
  busy: boolean;
  disabled: boolean;
  onContinue: (deviceId: string) => void;
  onCancel: (executionIds: string[]) => void;
}) {
  const { t } = useI18n();
  const computers = useAssistantComputers(group, runners);
  const [picked, setPicked] = useState('');
  const chosen = computers.find((computer) => computer.id === picked) ?? computers[0];
  const waits = group.assistantDeviceWaits ?? [];
  const request = waits[0]?.requestText;
  const label = t('botGroup.settings.computer');

  return (
    <section className="nara-bg-computer-wait" aria-label={t('botGroup.computerWait.title')}>
      <header>
        {busy && <span className="nara-working-light" aria-hidden="true" />}
        <strong>{t('botGroup.computerWait.title')}</strong>
        <span
          role="img"
          aria-label={t('botGroup.computerWait.onlyYou')}
          title={t('botGroup.computerWait.onlyYou')}
        >
          <EyeOff size={13} aria-hidden="true" />
        </span>
      </header>
      <p>
        {waits.length > 1
          ? t('botGroup.computerWait.requests', { count: waits.length })
          : request
            ? t('botGroup.computerWait.request', { request })
            : t('botGroup.computerWait.requestUnknown')}
      </p>
      <div>
        {chosen && (
          <select
            className="nara-settings-select"
            value={chosen.id}
            aria-label={label}
            title={t('botGroup.computerWait.remember')}
            disabled={disabled || busy}
            onChange={(event) => setPicked(event.target.value)}
          >
            {computers.map((computer) => (
              <option key={computer.id} value={computer.id}>
                {computer.name}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          className="nara-bg-btn-quiet"
          disabled={disabled || busy}
          onClick={() => onCancel(waits.map((wait) => wait.executionId))}
        >
          {t('botGroup.computerWait.cancel')}
        </button>
        {chosen && (
          <button
            type="button"
            className="nara-btn-primary"
            disabled={disabled || busy}
            onClick={() => onContinue(chosen.id)}
          >
            {t('botGroup.computerWait.continue')}
          </button>
        )}
      </div>
    </section>
  );
}
