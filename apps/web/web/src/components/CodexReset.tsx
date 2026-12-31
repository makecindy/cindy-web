import { CalendarClock, RotateCcw } from 'lucide-react';
import { useContext, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api';
import type { CodexResetOutcome, CodexResets } from '../codexReset';
import { useI18n, type MessageKey } from '../i18n';
import { readHostErrorCode } from '../net/channelErrors';
import { ProviderUsageScopeContext } from '../providerUsageScope';
import { useDocumentVisible } from '../useDocumentVisible';
import { ActionModal } from './ActionModal';
import { CodexResetAuto } from './CodexResetAuto';
import { Spinner } from './Spinner';
import { formatUsageDateTime } from './usageWindowFormat';

const REFRESH_MS = 5 * 60_000;
const RETRY_MS = 60_000;
const MAX_RETRIES = 3;

const OUTCOME_TEXT: Readonly<Record<CodexResetOutcome, MessageKey>> = {
  reset: 'codexReset.done',
  nothingToReset: 'codexReset.nothing',
  noCredit: 'codexReset.noCredit',
  alreadyRedeemed: 'codexReset.already',
};

/** Resets sent without an answer, by account. They outlive the sidebar; only the same key can be sent again safely. */
const unanswered = new Map<string, string>();

/** The resets left on a Codex subscription. Give it a key per account: nothing carries over to another one. */
export function CodexReset({
  deviceId,
  providerId,
  onOpenChange,
}: {
  deviceId: string;
  providerId: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const accountKey = `${deviceId}\n${providerId}`;
  const usageScope = useContext(ProviderUsageScopeContext);
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(true);
  /** Closing the dialog or using a reset leaves earlier readings behind. */
  const readSeqRef = useRef(0);
  const [resets, setResets] = useState<CodexResets | null>(null);
  /** Whether the offer shown was read for this confirmation. */
  const [fresh, setFresh] = useState(false);
  const [open, setOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [busy, setBusy] = useState<'reading' | 'using' | null>(null);
  const [problem, setProblem] = useState<MessageKey | null>(null);
  const [outcome, setOutcome] = useState<CodexResetOutcome | null>(null);

  const visible = useDocumentVisible();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const anyOpen = open || rulesOpen;
  /** Resets are granted and used elsewhere too. An open dialog does its own reading. */
  useEffect(() => {
    if (anyOpen || !visible) return;
    let current = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = (retriesLeft: number) => {
      void api
        .readCodexResets(deviceId, providerId)
        .then((next) => {
          if (current && next) setResets(next);
        })
        .catch(() => {
          if (current && retriesLeft > 0) retry = setTimeout(() => load(retriesLeft - 1), RETRY_MS);
        });
    };
    load(MAX_RETRIES);
    const refresh = setInterval(() => {
      clearTimeout(retry);
      load(MAX_RETRIES);
    }, REFRESH_MS);
    return () => {
      current = false;
      clearTimeout(retry);
      clearInterval(refresh);
    };
  }, [deviceId, providerId, anyOpen, visible]);

  useEffect(() => {
    onOpenChange?.(anyOpen);
    return () => onOpenChange?.(false);
  }, [anyOpen, onOpenChange]);

  /** An offer lasts minutes, so each confirmation starts from a new reading. */
  const read = async () => {
    const seq = ++readSeqRef.current;
    setBusy('reading');
    setFresh(false);
    const next = await api.readCodexResets(deviceId, providerId).catch(() => null);
    if (!mountedRef.current || seq !== readSeqRef.current) return;
    setBusy(null);
    if (!next) {
      setProblem('codexReset.unavailable');
      return;
    }
    setResets(next);
    setFresh(true);
    const sent = unanswered.get(accountKey);
    // The computer has finished with the reset sent before, so the next one would be another.
    if (next.offer?.continues) setProblem('codexReset.unknown');
    else if (sent && next.offer && next.offer.key !== sent) setProblem('codexReset.another');
  };

  const begin = () => {
    setOpen(true);
    setProblem(null);
    setOutcome(null);
    void read();
  };

  const confirm = async () => {
    const { key, continues } = resets?.offer ?? {};
    if (!key || busy || !fresh) return;
    setBusy('using');
    setProblem(null);
    const again = continues || unanswered.get(accountKey) === key;
    unanswered.set(accountKey, key);
    try {
      const result = await api.useCodexReset(deviceId, providerId, key);
      unanswered.delete(accountKey);
      if (!mountedRef.current) return;
      setOutcome(result.outcome);
      usageScope?.connect().notifyChanged(deviceId);
      if (result.resets) {
        setResets(result.resets);
        setBusy(null);
      } else {
        await read();
      }
    } catch (error) {
      const refused = readHostErrorCode(error) === 'PRECONDITION_FAILED';
      // Refusing the second try says nothing about how the first one ended.
      if (refused && !again) unanswered.delete(accountKey);
      if (!mountedRef.current) return;
      if (refused) {
        setProblem(/ACCOUNT_CHANGED/.test(String(error)) ? 'codexReset.accountChanged' : 'codexReset.reconfirm');
        await read();
      } else {
        setProblem('codexReset.unknown');
        setBusy(null);
      }
    }
  };

  const available = resets?.available ?? 0;
  const canUse = Boolean(resets?.offer && (available > 0 || resets.offer.continues));
  // Rules that are on would also use the next reset that is granted.
  const auto = resets?.auto ?? null;
  if (!anyOpen && !canUse && !auto?.rules.enabled) return null;
  const rulesLabel = t(auto?.rules.enabled ? 'codexReset.auto.on' : 'codexReset.auto.off');
  const close = () => {
    readSeqRef.current += 1;
    setBusy(null);
    setOpen(false);
  };
  const expiresAtMs = resets?.offer?.expiresAtMs ?? null;

  return (
    <>
      <div className="nara-rside-usage-block-head">
        <span className="nara-rside-usage-sublabel">{t('codexReset.available')}</span>
        <div className="nara-rside-usage-head-right">
          <span className="nara-rside-usage-val">{available}</span>
          {auto && (
            <button
              type="button"
              className={`nara-icon-btn nara-rside-usage-icon-btn${auto.rules.enabled ? ' is-on' : ''}`}
              title={rulesLabel}
              aria-label={rulesLabel}
              onClick={() => setRulesOpen(true)}
            >
              <CalendarClock size={12} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="nara-icon-btn nara-rside-usage-icon-btn"
            title={t('codexReset.action')}
            aria-label={t('codexReset.action')}
            disabled={!canUse}
            onClick={begin}
          >
            <RotateCcw size={12} aria-hidden="true" />
          </button>
        </div>
      </div>
      {rulesOpen && (
        <CodexResetAuto
          deviceId={deviceId}
          providerId={providerId}
          onRead={setResets}
          onClose={() => setRulesOpen(false)}
        />
      )}
      {open &&
        createPortal(
          <ActionModal
            variant="confirm"
            title={t(outcome ? 'codexReset.action' : 'codexReset.title')}
            titleId={titleId}
            closeDisabled={busy === 'using'}
            closeOnBackdrop={busy !== 'using'}
            initialFocusRef={cancelRef}
            onClose={close}
            footer={
              <>
                <button
                  ref={cancelRef}
                  type="button"
                  className="nara-btn-secondary"
                  disabled={busy === 'using'}
                  onClick={close}
                >
                  {t(outcome ? 'taskBulk.close' : 'common.cancel')}
                </button>
                {!outcome && (
                  <button
                    type="button"
                    className="nara-btn-primary"
                    disabled={busy !== null || !canUse || !fresh}
                    aria-busy={busy !== null}
                    onClick={() => void confirm()}
                  >
                    {busy && <Spinner size={12} />}
                    {t('codexReset.confirm')}
                  </button>
                )}
              </>
            }
          >
            {outcome ? (
              <p className="nara-confirm-dialog-desc" role="status">
                {t(OUTCOME_TEXT[outcome])}
              </p>
            ) : (
              <>
                <p className="nara-confirm-dialog-desc">
                  {t('codexReset.body', { account: resets?.account ?? 'OpenAI' })}
                </p>
                <p className="nara-confirm-dialog-desc">
                  {[
                    `${t('codexReset.available')}: ${available}`,
                    expiresAtMs !== null &&
                      t('codexReset.expires', { date: formatUsageDateTime(expiresAtMs, locale) }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </>
            )}
            {problem && !outcome && (
              <p className="nara-action-modal-err" role="alert">
                {t(problem)}
              </p>
            )}
          </ActionModal>,
          document.body,
        )}
    </>
  );
}
