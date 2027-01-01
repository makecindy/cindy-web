import { useState } from 'react';
import { useI18n } from '../i18n';
import type { AccountScopeTarget, SavedAccountView } from '../net/runtimeContract';
import type { AuthUser } from '../types';
import { Spinner } from './Spinner';

export const savedAccountTarget = ({ region, user }: SavedAccountView): AccountScopeTarget => ({
  region,
  userId: user.id,
});

const keyOf = ({ region, userId }: AccountScopeTarget): string => `${region}:${userId}`;

function AccountFace({ user }: { user: AuthUser }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="nara-saved-account-face" aria-hidden="true">
      {user.avatarUrl && !failed ? (
        <img
          src={user.avatarUrl}
          alt=""
          draggable={false}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        (user.displayName || user.email || 'N').slice(0, 1).toUpperCase()
      )}
    </span>
  );
}

/** The other accounts of this browser. Choosing one goes on as it, or signs it in again. */
export function SavedAccountList({
  accounts,
  switchingTo = null,
  disabled = false,
  onSelect,
}: {
  accounts: readonly SavedAccountView[];
  switchingTo?: AccountScopeTarget | null;
  disabled?: boolean;
  onSelect: (account: SavedAccountView) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="nara-account-list" role="group" aria-label={t('account.switch')}>
      {accounts.map((account) => {
        const { region, user, expired } = account;
        const key = keyOf(savedAccountTarget(account));
        const switching = switchingTo !== null && keyOf(switchingTo) === key;
        return (
          <button
            key={key}
            type="button"
            className="nara-account-item"
            disabled={disabled || switchingTo !== null}
            aria-busy={switching || undefined}
            onClick={() => onSelect(account)}
          >
            <AccountFace user={user} />
            <span className="nara-saved-account-text">
              <span className="nara-account-item-label">
                {user.displayName || t('account.defaultUser')}
              </span>
              <span className="nara-account-sub">
                {expired
                  ? t('account.signInAgain')
                  : user.orgName ||
                    user.email ||
                    t(region === 'cn' ? 'login.regionCn' : 'login.regionGlobal')}
              </span>
            </span>
            {switching && <Spinner size={14} />}
          </button>
        );
      })}
    </div>
  );
}
