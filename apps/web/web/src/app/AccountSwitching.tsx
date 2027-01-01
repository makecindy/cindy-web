import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api';
import { ActionModal } from '../components/ActionModal';
import { savedAccountTarget } from '../components/SavedAccountList';
import { Spinner } from '../components/Spinner';
import { useModalFocusScope } from '../components/useModalFocusScope';
import { useI18n, type MessageKey } from '../i18n';
import type { AccountScopeTarget, SavedAccountView } from '../net/runtimeContract';
import type { CapturedWebAuthCallback } from '../net/webAuthCallback';
import type { AuthState } from '../types';
import { AppLoadingShell, LoginView } from './lazyViews';

type Region = AuthState['region'];
export type AccountDialog =
  | { kind: 'switch'; goOn: () => void }
  /** With the answer of the provider when this page comes back from its sign-in. */
  | { kind: 'add'; region: Region; callback?: CapturedWebAuthCallback }
  | { kind: 'sign-out'; all: boolean };

/** Going on as another account of this browser, adding one, and signing out of all of them. */
export function useAccountSwitching(
  [dialog, setDialog]: [AccountDialog | null, (next: AccountDialog | null) => void],
  showToast: (message: string, tone: 'error') => void,
  /** The menu is open while the page lists archived tasks, and so cannot tell what is running. */
  overArchived: boolean,
) {
  const { t } = useI18n();
  const [switchingTo, setSwitchingTo] = useState<AccountScopeTarget | null>(null);
  const close = () => setDialog(null);

  useEffect(() => {
    if (overArchived) api.listThreads('active').catch(() => undefined);
  }, [overArchived]);

  // The page starts again as the other account once this has worked.
  const switchTo = async (target: AccountScopeTarget): Promise<void> => {
    setSwitchingTo(target);
    try {
      await api.switchAccount(target);
      close();
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (code === 'SAVED_ACCOUNT_EXPIRED') {
        setDialog({ kind: 'add', region: target.region });
        return;
      }
      close();
      // Another tab has switched already, and this one follows it.
      if (code === 'ACCOUNT_SCOPE_CHANGED') return;
      showToast(
        t(
          code === 'ACCOUNT_SWITCH_HANDOFF_UNAVAILABLE'
            ? 'account.signOutReloadOtherTabs'
            : 'account.switchFailed',
        ),
        'error',
      );
    } finally {
      setSwitchingTo(null);
    }
  };

  const unlessRunning = (running: boolean, goOn: () => void): void => {
    if (running || api.getCachedThreads('active')?.counts.running) setDialog({ kind: 'switch', goOn });
    else goOn();
  };

  return {
    dialog,
    switchingTo,
    close,
    switchTo,
    select: (account: SavedAccountView, running: boolean) =>
      unlessRunning(running, () =>
        account.expired
          ? setDialog({ kind: 'add', region: account.region })
          : void switchTo(savedAccountTarget(account)),
      ),
    add: (region: Region, running: boolean) =>
      unlessRunning(running, () => setDialog({ kind: 'add', region })),
    askSignOut: () => setDialog({ kind: 'sign-out', all: api.listSavedAccounts().length > 0 }),
  };
}

export function AccountSwitchingDialogs({
  switching: { dialog, switchingTo, close, switchTo },
  signingOut,
  onSignOut,
}: {
  switching: ReturnType<typeof useAccountSwitching>;
  signingOut: boolean;
  onSignOut: () => Promise<void>;
}) {
  if (!dialog) return null;
  if (dialog.kind === 'add') {
    return (
      <AddAccountPage
        initialRegion={dialog.region}
        callback={dialog.callback}
        switching={switchingTo !== null}
        onAdded={(account) => void switchTo(account)}
        onClose={close}
      />
    );
  }
  return dialog.kind === 'switch' ? (
    <ConfirmDialog
      title="account.switch"
      text="account.switchRunning"
      confirm="account.switchConfirm"
      busy={switchingTo !== null}
      onConfirm={dialog.goOn}
      onClose={close}
    />
  ) : (
    <ConfirmDialog
      title="account.signOutTitle"
      text={dialog.all ? 'account.signOutAllHint' : 'account.signOutHint'}
      confirm="account.signOut"
      danger
      busy={signingOut}
      onConfirm={() => void onSignOut().finally(close)}
      onClose={close}
    />
  );
}

function ConfirmDialog({
  title,
  text,
  confirm,
  danger = false,
  busy,
  onConfirm,
  onClose,
}: {
  title: MessageKey;
  text: MessageKey;
  confirm: MessageKey;
  danger?: boolean;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  return createPortal(
    <ActionModal
      variant="confirm"
      title={t(title)}
      titleId={titleId}
      closeDisabled={busy}
      closeOnBackdrop
      initialFocusRef={cancelRef}
      onClose={onClose}
      footer={
        <>
          <button
            ref={cancelRef}
            type="button"
            className="nara-btn-secondary"
            disabled={busy}
            onClick={onClose}
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className={danger ? 'nara-btn-danger' : 'nara-btn-primary'}
            disabled={busy}
            aria-busy={busy}
            onClick={onConfirm}
          >
            {busy && <Spinner size={12} />}
            {t(confirm)}
          </button>
        </>
      }
    >
      <p className="nara-confirm-dialog-desc">{t(text)}</p>
    </ActionModal>,
    document.body,
  );
}

/** The sign-in page over the app. Until it is done, the account in use stays as it is. */
function AddAccountPage({
  initialRegion,
  callback,
  switching,
  onAdded,
  onClose,
}: {
  initialRegion: Region;
  callback?: CapturedWebAuthCallback;
  switching: boolean;
  onAdded: (account: AccountScopeTarget) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const pageRef = useRef<HTMLDivElement | null>(null);
  const [region, setRegion] = useState(initialRegion);
  const [login, setLogin] = useState<ReturnType<typeof api.openAccountLogin> | null>(null);
  useModalFocusScope(
    pageRef,
    () => {
      if (!switching) onClose();
    },
    undefined,
    { initialFocus: 'container' },
  );

  useEffect(() => {
    const opened = api.openAccountLogin(initialRegion);
    setLogin(opened);
    return () => opened.cancel();
  }, [initialRegion]);

  let content: ReactNode = <AppLoadingShell />;
  if (login && !switching) {
    content = (
      <LoginView
        region={region}
        client={login}
        initialAuthCallback={callback}
        onRegionChange={async (next) => {
          await login.setRegion(next);
          setRegion(next);
        }}
        onAuthenticated={() => {
          const added = login.getAddedAccount();
          if (added) onAdded(added);
        }}
        onClose={onClose}
      />
    );
  }
  return createPortal(
    <div
      ref={pageRef}
      className="nara-add-account"
      role="dialog"
      aria-modal="true"
      aria-label={t('account.add')}
      tabIndex={-1}
      data-owns-horizontal-swipe=""
    >
      {content}
    </div>,
    document.body,
  );
}
