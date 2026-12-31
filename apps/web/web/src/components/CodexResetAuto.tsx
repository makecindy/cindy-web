import { Check } from 'lucide-react';
import { useContext, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { registerAccountCacheReset } from '../accountCacheReset';
import { api } from '../api';
import type { CodexResetRules, CodexResets } from '../codexReset';
import { useI18n, type MessageKey } from '../i18n';
import { isAnswerLost } from '../net/uncertainDelivery';
import { ProviderUsageScopeContext } from '../providerUsageScope';
import { ActionModal } from './ActionModal';
import { Spinner } from './Spinner';
import { formatUsageDateTime } from './usageWindowFormat';

const DAYS = [0, 1, 2, 3];
const LEAD_MINUTES = [30, 60, 360, 1440];

/** The computer keeps the rules it is not using. Here a rule is checked only when it can use a reset. */
function shownRules(rules: CodexResetRules): CodexResetRules {
  return rules.enabled ? rules : { ...rules, lowQuota: false, expiring: false };
}

/** Everything that is on screen is sent, so a rule changed elsewhere in the meantime cannot slip in. */
function patchOf(shown: CodexResetRules): Partial<CodexResetRules> {
  return shown.lowQuota || shown.expiring ? { ...shown, enabled: true } : { enabled: false };
}

function holds(rules: CodexResetRules, patch: Partial<CodexResetRules>): boolean {
  return (Object.keys(patch) as (keyof CodexResetRules)[]).every((key) => rules[key] === patch[key]);
}

/**
 * Changes without an answer, which may still arrive after the dialog was closed. `null` stands for
 * more than one: then the rules of the computer cannot tell whether all of them did.
 */
const unsettled = new Map<string, Partial<CodexResetRules> | null>();
registerAccountCacheReset(() => unsettled.clear());

/** When a computer may use Codex resets without being asked. */
export function CodexResetAuto({
  deviceId,
  providerId,
  onRead,
  onClose,
}: {
  deviceId: string;
  providerId: string;
  onRead: (resets: CodexResets) => void;
  onClose: () => void;
}) {
  const { t, tp, locale } = useI18n();
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(true);
  const device =
    useContext(ProviderUsageScopeContext)?.runners.find((runner) => runner.deviceId === deviceId)?.name ?? deviceId;
  /** The account whose rules are on screen, as the computer reported it. */
  const [current, setCurrent] = useState<CodexResets | null>(null);
  const [shown, setShown] = useState<CodexResetRules | null>(null);
  const [busy, setBusy] = useState<'reading' | 'saving' | null>('reading');
  const [problem, setProblem] = useState<MessageKey | null>(null);

  const changeKey = (accountKey: string) => JSON.stringify([deviceId, providerId, accountKey]);
  const read = () => api.readCodexResets(deviceId, providerId).catch(() => null);
  const show = (next: CodexResets) => {
    onRead(next);
    setCurrent(next);
    if (next.auto) setShown(shownRules(next.auto.rules));
  };

  useEffect(() => {
    let stale = false;
    mountedRef.current = true;
    void read().then((next) => {
      if (stale) return;
      setBusy(null);
      if (!next?.auto) {
        setProblem('codexReset.unavailable');
        return;
      }
      show(next);
      const key = changeKey(next.auto.accountKey);
      const sent = unsettled.get(key);
      if (sent && holds(next.auto.rules, sent)) unsettled.delete(key);
      else if (sent !== undefined) setProblem('codexReset.auto.unknown');
    });
    return () => {
      stale = true;
      mountedRef.current = false;
    };
    // The dialog is keyed by account; it reads once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const auto = current?.auto ?? null;
  const patch = shown && patchOf(shown);
  const changed = Boolean(
    // Rules that may still arrive must be possible to take back.
    auto && patch && (problem === 'codexReset.auto.unknown' || !holds(auto.rules, patch)),
  );

  const save = async () => {
    if (!auto || !patch || busy) return;
    setBusy('saving');
    setProblem(null);
    const key = changeKey(auto.accountKey);
    const earlier = unsettled.get(key);
    unsettled.set(key, earlier === undefined ? patch : null);
    // An earlier change without an answer may still arrive after a refused one.
    let lost = earlier !== undefined;
    let arrived = true;
    const saved = await api
      .setCodexResetRules(deviceId, providerId, auto.accountKey, patch)
      .catch((error: unknown) => {
        const unanswered = isAnswerLost(error);
        lost ||= unanswered;
        arrived = unanswered || (error as { deviceAnswered?: unknown } | null)?.deviceAnswered === true;
        return null;
      });
    // The computer can also save and then fail to read the quota, so without an answer look again.
    const next = saved?.auto ? saved : await read();
    const sameAccount = next?.auto?.accountKey === auto.accountKey;
    // Rules that were already like this before do not prove that this change arrived.
    const proven =
      sameAccount &&
      holds(next.auto!.rules, patch) &&
      (Boolean(saved?.auto) || !holds(auto.rules, patch));
    const unknown = !proven && (lost || (!next?.auto && arrived));
    if (!unknown) unsettled.delete(key);
    if (!mountedRef.current) return;
    setBusy(null);
    if (!next?.auto) {
      setProblem(unknown ? 'codexReset.auto.unknown' : 'codexReset.auto.failed');
    } else if (!sameAccount) {
      show(next);
      setProblem('codexReset.accountChanged');
    } else {
      onRead(next);
      setCurrent(next);
      if (proven) onClose();
      else setProblem(unknown ? 'codexReset.auto.unknown' : 'codexReset.auto.failed');
    }
  };

  const rule = (field: 'lowQuota' | 'expiring', label: MessageKey, rules: CodexResetRules) => (
    <label className="nara-action-modal-check">
      <input
        type="checkbox"
        checked={rules[field]}
        disabled={busy !== null}
        onChange={({ target }) => setShown({ ...rules, [field]: target.checked })}
      />
      <span className={`nara-checkbox-box ${rules[field] ? 'checked' : ''}`} aria-hidden="true">
        {rules[field] && <Check size={12} strokeWidth={2.75} />}
      </span>
      <span>{t(label)}</span>
    </label>
  );
  /** Other values can come from Cindy on another device. */
  const options = (values: number[], field: 'minimumDays' | 'expiryMinutes') =>
    [...new Set([...values, auto?.rules[field] ?? 0, shown?.[field] ?? 0])]
      .filter((value) => value > 0 || field === 'minimumDays')
      .sort((a, b) => a - b);

  return createPortal(
    <ActionModal
      title={t('codexReset.auto.title')}
      titleId={titleId}
      closeDisabled={busy === 'saving'}
      initialFocusRef={cancelRef}
      onClose={onClose}
      footer={
        <>
          <button
            ref={cancelRef}
            type="button"
            className="nara-btn-secondary"
            disabled={busy === 'saving'}
            onClick={onClose}
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="nara-btn-primary"
            disabled={busy !== null || !changed}
            aria-busy={busy !== null}
            onClick={() => void save()}
          >
            {busy && <Spinner size={12} />}
            {t('common.save')}
          </button>
        </>
      }
    >
      <div className="nara-codex-auto">
        {current && auto && shown && (
          <>
            <p className="nara-codex-auto-note">
              {[current.account ?? 'OpenAI', device].join(' · ')}
              <br />
              {[
                `${t('codexReset.available')}: ${current.available}`,
                auto.lastUsedAtMs !== null &&
                  t('codexReset.auto.lastUsed', { date: formatUsageDateTime(auto.lastUsedAtMs, locale) }),
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <div>
              {rule('lowQuota', 'codexReset.auto.lowQuota', shown)}
              {shown.lowQuota && (
                <label className="nara-codex-auto-detail">
                  <span>{t('codexReset.auto.distance')}</span>
                  <select
                    className="nara-settings-select"
                    disabled={busy !== null}
                    value={shown.minimumDays}
                    onChange={({ target }) => setShown({ ...shown, minimumDays: Number(target.value) })}
                  >
                    {options(DAYS, 'minimumDays').map((count) => (
                      <option key={count} value={count}>
                        {count === 0
                          ? t('codexReset.auto.anyTime')
                          : tp(count, 'codexReset.auto.day', 'codexReset.auto.days', { count })}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <div>
              {rule('expiring', 'codexReset.auto.expiring', shown)}
              {shown.expiring && (
                <div className="nara-codex-auto-detail">
                  <select
                    className="nara-settings-select"
                    aria-label={t('codexReset.auto.lead')}
                    disabled={busy !== null}
                    value={shown.expiryMinutes}
                    onChange={({ target }) => setShown({ ...shown, expiryMinutes: Number(target.value) })}
                  >
                    {options(LEAD_MINUTES, 'expiryMinutes').map((minutes) => (
                      <option key={minutes} value={minutes}>
                        {minutes % 60 === 0
                          ? tp(minutes / 60, 'codexReset.auto.hour', 'codexReset.auto.hours', { count: minutes / 60 })
                          : t('codexReset.auto.minutes', { count: minutes })}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            <p className="nara-codex-auto-note" role="status">
              {patch?.enabled ? t('codexReset.auto.effect', { device }) : t('codexReset.auto.none')}
            </p>
          </>
        )}
        {problem && (
          <p className="nara-action-modal-err" role="alert">
            {t(problem)}
          </p>
        )}
      </div>
    </ActionModal>,
    document.body,
  );
}
