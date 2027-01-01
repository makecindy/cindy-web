import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import {
  listBuddyAutomations,
  prepareBuddyAutomation,
  type BuddyAutomation,
  type BuddyAutomationChange,
} from '../net/buddyAutomations';
import { parseBuddySettingsError } from '../net/buddySettings';
import { formatNaraUrl } from '../router';
import { makeThreadKey } from '../threadKey';
import { BuddyListNotice, useBuddyList } from './buddyList';
import { NaraLink } from './NaraLink';

export interface BuddyAutomationsProps {
  executorId: string;
  botId: string;
  buddyName: string;
  active: boolean;
  online: boolean;
  describeError: (code: string, message: string) => string;
  trackWork: (delta: 1 | -1) => void;
  /** One may have been switched; the Automations page keeps its own list. */
  onChanged: () => void;
}

/** The automations in a buddy's project. Mount with a key per buddy and computer. */
export function BuddyAutomations({
  executorId,
  botId,
  buddyName,
  active,
  online,
  describeError,
  trackWork,
  onChanged,
}: BuddyAutomationsProps) {
  const { t, locale } = useI18n();
  const [question, setQuestion] = useState<(BuddyAutomationChange & { id: string }) | null>(null);
  const read = useCallback(
    () => listBuddyAutomations(executorId, botId, locale),
    [executorId, botId, locale],
  );
  const describe = (cause: unknown) => {
    const parsed = parseBuddySettingsError(cause);
    if (parsed.code === 'AUTOMATION_ENDED') return t('automations.status.expired');
    return parsed.code === 'NOT_FOUND'
      ? t('automations.unavailableDesc')
      : describeError(parsed.code, parsed.message);
  };
  const { items, loading, loadError, error, setError, busy, load, change } = useBuddyList<BuddyAutomation>(
    active && online,
    read,
    describe,
    trackWork,
  );
  const locked = !online || busy !== null;

  useEffect(() => {
    if (!active || !online) setQuestion(null);
    if (!active) setError(null);
  }, [active, online, setError]);

  const setActive = (id: string, on: boolean, act: () => Promise<boolean>) => {
    setQuestion(null);
    let changed = false;
    void change(
      id,
      async () => {
        changed = await act();
      },
      (rows) => (changed ? rows.map((row) => (row.id === id ? { ...row, active: on } : row)) : rows),
      (rows) => rows.find((row) => row.id === id)?.active === on,
    );
  };

  const run = async (step: BuddyAutomationChange | null) => {
    try {
      await step?.run();
    } finally {
      onChanged();
    }
    return true;
  };

  const toggle = ({ id, active: wasActive }: BuddyAutomation) =>
    setActive(id, !wasActive, async () => {
      const step = await prepareBuddyAutomation(executorId, botId, id, !wasActive, locale);
      if (step?.confirmation) {
        setQuestion({ ...step, id });
        return false;
      }
      return run(step);
    });

  return (
    <>
      <BuddyListNotice
        message={loadError ?? error}
        onRetry={loadError ? () => void load() : undefined}
        retryDisabled={!online || loading}
      />
      {(items || loading) && (
        <div className="nara-settings-card">
          {!items ? (
            <div className="nara-buddy-memory-empty" role="status">
              <span className="nara-working-light" aria-hidden="true" />
            </div>
          ) : items.length === 0 ? (
            <div className="nara-buddy-memory-empty">
              {t('buddy.settings.automations.empty', { name: buddyName })}
            </div>
          ) : (
            <>
              <p className="nara-buddy-list-note">
                {t('buddy.settings.automations.description', { name: buddyName })}
              </p>
              {items.map((item) => (
                <div key={item.id} className="nara-buddy-automation">
                  <div className="nara-buddy-toggle-row">
                    <NaraLink
                      className="nara-buddy-memory-row"
                      href={formatNaraUrl(
                        {
                          kind: 'automations',
                          scheduleId: makeThreadKey(executorId, item.id),
                        },
                        window.location.search,
                      )}
                      title={t('automations.action.openDetail')}
                    >
                      <span className="nara-buddy-memory-row-title">{item.name}</span>
                      {item.detail && (
                        <span className="nara-buddy-memory-row-sub">
                          <span className="nara-buddy-memory-row-preview">{item.detail}</span>
                        </span>
                      )}
                    </NaraLink>
                    {busy === item.id && <span className="nara-working-light" aria-hidden="true" />}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={item.active}
                      aria-label={item.name}
                      className={`nara-switch ${item.active ? 'on' : ''}`}
                      disabled={locked}
                      onClick={() => toggle(item)}
                    >
                      <span className="nara-switch-thumb" />
                    </button>
                  </div>
                  {question?.id === item.id && item.active && (
                    <div className="nara-buddy-inline-confirm" role="alert">
                      <span>{question.confirmation?.body || question.confirmation?.title}</span>
                      <button
                        type="button"
                        className="nara-btn-danger nara-buddy-settings-inline-btn"
                        disabled={locked}
                        onClick={() => setActive(item.id, false, () => run(question))}
                      >
                        {question.confirmation?.confirmLabel || t('automations.action.pause')}
                      </button>
                      <button
                        type="button"
                        className="nara-btn-secondary nara-buddy-settings-inline-btn"
                        onClick={() => setQuestion(null)}
                      >
                        {t('buddy.settings.cancel')}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </>
  );
}
