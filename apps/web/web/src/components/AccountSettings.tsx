import { useCallback, useEffect, useRef, useState } from 'react';
import type { AccountDeletionAvailability, AccountDeletionChallenge } from '@cindy/auth-client';
import { Check } from 'lucide-react';
import { api } from '../api';
import { useI18n, type MessageKey } from '../i18n';
import type { AuthState } from '../types';
import { Spinner } from './Spinner';

const ERROR_KEYS: Readonly<Record<string, MessageKey>> = {
  ACCOUNT_DELETION_CHALLENGE_INVALID: 'accountDeletion.error.code',
  CODE_ATTEMPTS_EXCEEDED: 'accountDeletion.error.attempts',
  RATE_LIMITED: 'accountDeletion.error.rate',
  ACCOUNT_DELETION_PENDING: 'accountDeletion.error.pending',
  ACCOUNT_DELETION_PROCESSING: 'accountDeletion.error.processing',
  ACCOUNT_DELETION_UNAVAILABLE: 'accountDeletion.error.unavailable',
  ACCOUNT_DELETION_UNCLEAR: 'accountDeletion.error.unclear',
  NETWORK_ERROR: 'accountDeletion.error.network',
  REQUEST_TIMEOUT: 'accountDeletion.error.network',
  RPC_TIMEOUT: 'accountDeletion.error.network',
  LOGOUT_HANDOFF_UNAVAILABLE: 'account.signOutReloadOtherTabs',
  UNKNOWN_RPC: 'account.signOutReloadOtherTabs',
};

const DELETION_CHECK_MS = 5_000;
const DELETION_CHECK_MAX_MS = 60_000;

const deletionTaken = (err: unknown): boolean =>
  (err as { deletionTaken?: unknown } | null)?.deletionTaken === true;
const errorCode = (err: unknown): string =>
  String((err as { code?: unknown } | null)?.code ?? '');

/** Mount with a key per account: everything in here belongs to the account it was opened for. */
export function AccountSettings({ auth, onDeleted }: { auth: AuthState; onDeleted: () => void }) {
  const { t } = useI18n();
  const user = auth.user;
  const [account] = useState(() => ({ region: auth.region, userId: user?.id ?? '' }));
  const [availability, setAvailability] = useState<AccountDeletionAvailability | null>(null);
  const [open, setOpen] = useState(false);
  const [challenge, setChallenge] = useState<AccountDeletionChallenge | null>(null);
  const [code, setCode] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  /**
   * The request is out: its outcome is unknown, or only the sign-out is left. Only the server's
   * answer ends this, never another confirmation.
   */
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const onDeletedRef = useRef(onDeleted);
  onDeletedRef.current = onDeleted;

  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      if (mounted.current) setError(errorCode(err) || 'FAILED');
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, []);

  const load = useCallback(
    () =>
      run(async () => {
        // A deletion confirmed here earlier may have arrived although its answer did not.
        if (await api.settleAccountDeletion(account)) {
          onDeletedRef.current();
          return;
        }
        const next = await api.getAccountDeletionAvailability(account);
        if (mounted.current) setAvailability(next);
      }),
    [account, run],
  );

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  const sendCode = () =>
    run(async () => {
      const next = await api.requestAccountDeletionChallenge(account);
      if (!mounted.current) return;
      setCode('');
      setChallenge(next);
    });

  const confirm = () =>
    run(async () => {
      if (!challenge) return;
      try {
        await api.confirmAccountDeletion(account, challenge, code);
      } catch (err) {
        const unclear = errorCode(err) === 'ACCOUNT_DELETION_UNCLEAR';
        if (mounted.current && (unclear || deletionTaken(err))) setSent(true);
        throw err;
      }
      onDeletedRef.current();
    });

  useEffect(() => {
    if (!sent) return;
    let active = true;
    let delay = DELETION_CHECK_MS;
    let timer: number | undefined;
    const check = async () => {
      try {
        const deleted = await api.settleAccountDeletion(account);
        if (!active) return;
        if (deleted) {
          onDeletedRef.current();
          return;
        }
        setSent(false);
        setChallenge(null);
        setError(null);
      } catch (err) {
        if (!active) return;
        // The request was taken, and only signing out fails: say why.
        if (deletionTaken(err)) setError(errorCode(err) || 'FAILED');
        delay = Math.min(delay * 2, DELETION_CHECK_MAX_MS);
        timer = window.setTimeout(() => void check(), delay);
      }
    };
    timer = window.setTimeout(() => void check(), delay);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [account, sent]);

  const verification = availability?.available ? availability.verification : undefined;
  const errorText = error && (
    <p className="nara-account-deletion-error" role="alert">
      {t(ERROR_KEYS[error] ?? 'accountDeletion.error.fallback')}
    </p>
  );

  return (
    <div className="nara-settings-stack">
      <section className="nara-settings-card">
        <div className="nara-settings-row">
          <div className="nara-shortcut-info">
            <div className="nara-shortcut-label">{user?.displayName}</div>
            <div className="nara-shortcut-desc">
              {[user?.email, user?.orgName].filter(Boolean).join(' · ')}
            </div>
          </div>
        </div>
      </section>

      {!availability && (
        <section className="nara-settings-card">
          <div className="nara-settings-row">
            <div className="nara-shortcut-info">
              <div className="nara-shortcut-label">{t('accountDeletion.title')}</div>
              {errorText}
            </div>
            {busy ? (
              <Spinner />
            ) : (
              <button
                type="button"
                className="nara-btn-secondary nara-buddy-settings-inline-btn"
                onClick={() => void load()}
              >
                {t('settings.general.languageRetry')}
              </button>
            )}
          </div>
        </section>
      )}

      {availability && !verification && (
        <section className="nara-settings-card">
          <div className="nara-settings-row">
            <div className="nara-shortcut-info">
              <div className="nara-shortcut-label">{t('accountDeletion.title')}</div>
              <div className="nara-shortcut-desc">{t('accountDeletion.error.unavailable')}</div>
            </div>
          </div>
        </section>
      )}

      {verification && !open && (
        <section className="nara-settings-card">
          <div className="nara-settings-row">
            <div className="nara-shortcut-label">{t('accountDeletion.title')}</div>
            <button
              type="button"
              className="nara-btn-danger nara-buddy-settings-inline-btn"
              onClick={() => setOpen(true)}
            >
              {t('login.continue')}
            </button>
          </div>
        </section>
      )}

      {verification && open && (
        <section className="nara-settings-card nara-buddy-danger-card">
          <div className="nara-settings-card-head nara-buddy-danger-head">
            {t('accountDeletion.title')}
          </div>
          <div className="nara-buddy-form-body">
            <ul className="nara-account-deletion-facts">
              <li>{t('accountDeletion.scope')}</li>
              <li>{t('accountDeletion.grace')}</li>
              <li>{t('accountDeletion.permanent')}</li>
              {availability?.manualAppleRevocationRequired && <li>{t('accountDeletion.apple')}</li>}
            </ul>

            {challenge && !sent && (
              <>
                <p className="nara-buddy-danger-desc">
                  {t('accountDeletion.codeSent', { target: challenge.maskedTarget })}
                </p>
                {/* No form and no key handler: Enter in the field must never delete the account. */}
                <input
                  className="nara-input nara-account-deletion-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  autoFocus
                  aria-label={t('login.codePlaceholder')}
                  placeholder={t('login.codePlaceholder')}
                  value={code}
                  disabled={busy}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                />
                <label className="nara-action-modal-check nara-buddy-danger-check">
                  <input
                    type="checkbox"
                    checked={acknowledged}
                    disabled={busy}
                    onChange={(e) => setAcknowledged(e.target.checked)}
                  />
                  <span
                    className={`nara-checkbox-box ${acknowledged ? 'checked' : ''}`}
                    aria-hidden="true"
                  >
                    {acknowledged && <Check size={12} strokeWidth={2.75} />}
                  </span>
                  <span>{t('accountDeletion.acknowledge')}</span>
                </label>
              </>
            )}
            {!challenge && (
              <p className="nara-buddy-danger-desc">
                {t('accountDeletion.codeWillSend', { target: verification.maskedTarget })}
              </p>
            )}
            {errorText}

            {sent ? (
              <Spinner />
            ) : (
              <div className="nara-buddy-settings-actions">
                <button
                  type="button"
                  className="nara-btn-secondary nara-buddy-settings-btn"
                  disabled={busy}
                  onClick={() => {
                    setOpen(false);
                    setChallenge(null);
                    setCode('');
                    setAcknowledged(false);
                    setError(null);
                  }}
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  className="nara-btn-secondary nara-buddy-settings-btn"
                  disabled={busy}
                  onClick={() => void sendCode()}
                >
                  {busy && !challenge && <Spinner size={13} />}
                  {t(challenge ? 'login.resendCode' : 'login.sendCode')}
                </button>
                {challenge && (
                  <button
                    type="button"
                    className="nara-btn-danger nara-buddy-settings-btn"
                    disabled={busy || !acknowledged || code.length !== 6}
                    onClick={() => void confirm()}
                  >
                    {busy && <Spinner size={13} />}
                    {t('accountDeletion.title')}
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
