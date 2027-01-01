import type { RefObject } from 'react';
import {
  Activity,
  Folders,
  Gauge,
  Laptop,
  Loader2,
  LogOut,
  Moon,
  Settings,
  ShieldCheck,
  Sun,
  UserPlus,
} from 'lucide-react';
import { SavedAccountList } from '../components/SavedAccountList';
import { useI18n } from '../i18n';
import type { AccountScopeTarget, SavedAccountView } from '../net/runtimeContract';
import type { ThemeMode } from '../pwa';
import type { AuthState, ControllerStatus } from '../types';
import type { DisplayShortcuts, NavSection } from './types';

export interface AccountMenuProps {
  menuRef: RefObject<HTMLDivElement | null>;
  isMobile: boolean;
  auth: AuthState;
  controller: ControllerStatus | null;
  theme: ThemeMode;
  navSection: NavSection;
  activeSyncErrors: number;
  onlineRunnerCount: number;
  displayShortcuts: DisplayShortcuts;
  projectsMenuTitle: string;
  projectsActive: boolean;
  statusMenuTitle: string;
  preferencesMenuTitle: string;
  signingOut: boolean;
  savedAccounts: readonly SavedAccountView[];
  switchingTo: AccountScopeTarget | null;
  onSelectAccount: (account: SavedAccountView) => void;
  onAddAccount: () => void;
  onThemeChange: (mode: ThemeMode) => void;
  onOpenProjects: () => void;
  onOpenStatus: () => void;
  onOpenUsage: () => void;
  onOpenSettings: () => void;
  onSignOut: () => void;
}

export function AccountMenu({
  menuRef,
  isMobile,
  auth,
  controller,
  theme,
  navSection,
  activeSyncErrors,
  onlineRunnerCount,
  displayShortcuts,
  projectsMenuTitle,
  projectsActive,
  statusMenuTitle,
  preferencesMenuTitle,
  signingOut,
  savedAccounts,
  switchingTo,
  onSelectAccount,
  onAddAccount,
  onThemeChange,
  onOpenProjects,
  onOpenStatus,
  onOpenUsage,
  onOpenSettings,
  onSignOut,
}: AccountMenuProps) {
  const { t } = useI18n();
  const themeOptions: ReadonlyArray<{ mode: ThemeMode; label: string; icon: typeof Laptop }> = [
    { mode: 'system', label: t('account.theme.system'), icon: Laptop },
    { mode: 'light', label: t('account.theme.light'), icon: Sun },
    { mode: 'dark', label: t('account.theme.dark'), icon: Moon },
  ];

  return (
    <div
      ref={menuRef}
      tabIndex={-1}
      className={`nara-account-menu ${isMobile ? 'is-mobile' : ''}`}
      role="dialog"
      aria-label={t('account.menu')}
    >
      <div className="nara-account-head">
        <div className="nara-account-name">{auth.user?.displayName || t('account.defaultUser')}</div>
        <div className="nara-account-sub">
          {auth.user?.orgName ||
            auth.user?.email ||
            (auth.region === 'cn' ? t('login.regionCn') : t('login.regionGlobal'))}
        </div>
        <div className="nara-account-e2ee">
          <ShieldCheck
            size={12}
            style={{
              color:
                controller?.status === 'online' && controller?.primaryEncrypted
                  ? 'var(--nara-green)'
                  : 'var(--nara-fg-muted)',
            }}
          />
          <span>
            {controller?.status === 'online'
              ? controller.primaryEncrypted
                ? t('account.e2eeLabel')
                : t('account.relayLabel')
              : t('account.connecting')}
          </span>
        </div>
      </div>

      <div className="nara-account-divider" />

      {savedAccounts.length > 0 && (
        <SavedAccountList
          accounts={savedAccounts}
          switchingTo={switchingTo}
          onSelect={onSelectAccount}
        />
      )}
      <div className="nara-account-list">
        <button
          type="button"
          className="nara-account-item"
          disabled={switchingTo !== null}
          onClick={onAddAccount}
        >
          <UserPlus size={14} />
          <span className="nara-account-item-label">{t('account.add')}</span>
        </button>
      </div>

      <div className="nara-account-divider" />

      <div className="nara-account-section">
        <div
          className="nara-account-section-label"
          title={
            displayShortcuts.cycleTheme
              ? t('account.appearanceWithShortcut', { shortcut: displayShortcuts.cycleTheme })
              : t('account.appearance')
          }
        >
          {t('account.appearance')}
        </div>
        <div className="nara-theme-segment" role="radiogroup" aria-label={t('account.appearance')}>
          {themeOptions.map(({ mode, label, icon: Icon }) => {
            const selected = theme === mode;
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={label}
                className={`nara-theme-option ${selected ? 'active' : ''}`}
                onClick={() => onThemeChange(mode)}
                title={displayShortcuts.cycleTheme ? `${label} (${displayShortcuts.cycleTheme})` : label}
              >
                <Icon size={15} />
              </button>
            );
          })}
        </div>
      </div>

      <div className="nara-account-divider" />

      <div className="nara-account-list">
        <button
          type="button"
          className={`nara-account-item ${projectsActive ? 'active' : ''}`}
          aria-current={projectsActive ? 'page' : undefined}
          title={projectsMenuTitle}
          onClick={onOpenProjects}
        >
          <Folders size={14} />
          <span className="nara-account-item-label">{t('nav.projects')}</span>
        </button>

        <button
          type="button"
          className={`nara-account-item ${navSection === 'status' ? 'active' : ''}`}
          aria-current={navSection === 'status' ? 'page' : undefined}
          title={statusMenuTitle}
          onClick={onOpenStatus}
        >
          <Activity size={14} />
          <span className="nara-account-item-label">{t('nav.status')}</span>
          {activeSyncErrors > 0 ? (
            <span className="nara-account-item-badge err">{activeSyncErrors}</span>
          ) : (
            <span className={`nara-account-item-badge ${onlineRunnerCount > 0 ? 'ok' : ''}`}>
              {onlineRunnerCount}
            </span>
          )}
        </button>

        <button
          type="button"
          className={`nara-account-item ${navSection === 'usage' ? 'active' : ''}`}
          aria-current={navSection === 'usage' ? 'page' : undefined}
          onClick={onOpenUsage}
        >
          <Gauge size={14} />
          <span className="nara-account-item-label">{t('nav.usage')}</span>
        </button>

        <button
          type="button"
          className={`nara-account-item ${navSection === 'settings' ? 'active' : ''}`}
          aria-current={navSection === 'settings' ? 'page' : undefined}
          title={preferencesMenuTitle}
          onClick={onOpenSettings}
        >
          <Settings size={14} />
          <span className="nara-account-item-label">{t('account.preferences')}</span>
        </button>
      </div>

      <div className="nara-account-divider" />

      <div className="nara-account-list">
        <button
          type="button"
          className="nara-account-item danger"
          disabled={signingOut}
          onClick={onSignOut}
        >
          {signingOut ? (
            <Loader2 size={14} className="nara-spin" aria-hidden="true" />
          ) : (
            <LogOut size={14} />
          )}
          <span className="nara-account-item-label">{t('account.signOut')}</span>
        </button>
      </div>
    </div>
  );
}
