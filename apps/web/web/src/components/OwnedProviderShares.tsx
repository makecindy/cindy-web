import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProviderView } from '@cindy/model-providers';
import { Check, Copy, Monitor, Plus, X } from 'lucide-react';
import { api } from '../api';
import { useI18n, type MessageKey } from '../i18n';
import { modernLocaleOf } from '../i18n/locales';
import { PLUGIN_ENGINE_PROVIDER_PREFIX, filterRemoteEnabledProviders } from '../modelPickerPure';
import { readHostErrorCode } from '../net/channelErrors';
import { isAnswerLost } from '../net/uncertainDelivery';
import {
  applyShareChange,
  shareChangeTarget,
  shareFailure,
  shareName,
  type CreatedShareLink,
  type OwnedShare,
  type ShareChange,
} from '../providerShare';
import type { ShareComputer } from '../providerShareReceiver';
import { useDocumentVisible, useVisibleClock } from '../useDocumentVisible';
import { useRunnerModelCatalog } from '../useRunnerModelCatalog';
import { ConfirmIconButton } from './ConfirmIconButton';
import { ShareMembers, ShareRequestRow } from './SharePeople';
import { Spinner } from './Spinner';
import { formatCountdown } from './usageCountdown';

const REFRESH_MS = 15_000;
const REFRESH_WITH_REQUESTS_MS = 5_000;
/** How long a computer may take until it lists a link it has just made. */
const LISTING_MS = 10_000;

/**
 * When the answer about a new link got lost, by account and computer; Infinity while it is on its way.
 * Kept while the panel is closed: opening it again must not make way for a second link.
 */
const unsettledLinks = new Map<string, number>();

interface OwnedState {
  shares: OwnedShare[] | null;
  /** When the read of `shares` began. */
  readAtMs: number;
  /** `none` is a computer without a desktop app, which has nothing to share. */
  problem: 'none' | 'update' | 'failed' | null;
}

function useOwnedShares(deviceId: string) {
  const visible = useDocumentVisible();
  const [state, setState] = useState<OwnedState>({ shares: null, readAtMs: 0, problem: null });
  const latest = useRef(0);

  const reload = useCallback(async () => {
    latest.current += 1;
    const read = latest.current;
    const readAtMs = Date.now();
    let next: OwnedState;
    try {
      const shares = await api.getOwnedProviderShares(deviceId);
      next = { shares, readAtMs, problem: shares ? null : 'failed' };
    } catch (error) {
      const refused = readHostErrorCode(error) === 'PERMISSION_DENIED';
      next = { shares: null, readAtMs, problem: refused ? 'none' : shareFailure(error) === 'update' ? 'update' : 'failed' };
    }
    if (read === latest.current) {
      setState((shown) => (next.problem === 'failed' ? { ...shown, problem: 'failed' } : next));
    }
    return next.shares;
  }, [deviceId]);
  const apply = useCallback(
    (change: ShareChange) =>
      setState((shown) => ({ ...shown, shares: shown.shares && applyShareChange(shown.shares, change) })),
    [],
  );

  const possible = state.problem !== 'none' && state.problem !== 'update';
  useEffect(() => {
    if (!visible || !possible) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const run = async () => {
      const shares = await reload();
      const waiting = shares?.some((share) => share.requests.length > 0);
      if (!stopped) timer = setTimeout(() => void run(), waiting ? REFRESH_WITH_REQUESTS_MS : REFRESH_MS);
    };
    void run();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [visible, possible, reload]);

  return { ...state, reload, apply };
}

interface ShareableProvider {
  id: string;
  name: string;
  /** Tells two accounts apart that go by the same name. */
  account: string;
  showsClaudeEmail: boolean;
}

function isSameProvider(a: ShareableProvider, b: ShareableProvider | null): boolean {
  return a.id === b?.id && a.name === b.name && a.account === b.account;
}

function shareableProviders(providers: readonly ProviderView[]): ShareableProvider[] {
  return filterRemoteEnabledProviders(providers)
    .filter(
      (provider) =>
        provider.connected &&
        !provider.suspended &&
        !provider.removed &&
        !provider.subscriptionPoolAlias &&
        !provider.id.startsWith(PLUGIN_ENGINE_PROVIDER_PREFIX),
    )
    .map((provider) => {
      const name = shareName(provider.name) ?? provider.id;
      const account = shareName(provider.openAiAccount?.identity ?? provider.subscriptionAccount?.identity);
      return {
        id: provider.id,
        name: account && !name.includes(account) ? `${name} · ${account}` : name,
        account: JSON.stringify([provider.openAiAccount?.accountKey, provider.subscriptionAccountKeys]),
        showsClaudeEmail:
          provider.auth?.method === 'oauth' &&
          (provider.auth.native === 'claude' || (provider.source === 'builtin' && provider.id === 'anthropic')),
      };
    });
}

/** Only what the computer says now: the account behind a provider may have changed since. */
function useShareableProviders(deviceId: string, enabled: boolean): ShareableProvider[] | 'loading' | 'failed' {
  const { runnerMeta, loading } = useRunnerModelCatalog({ executorId: deviceId, enabled, pickerOpen: false });
  const live = enabled && api.getDeviceConfigSnapshot(deviceId)?.coreReady === true;
  return useMemo(() => {
    if (live && runnerMeta && !runnerMeta.providersLoadError) {
      return shareableProviders(runnerMeta.providers as ProviderView[]);
    }
    return loading ? 'loading' : 'failed';
  }, [live, runnerMeta, loading]);
}

function ProviderChoice({
  providers,
  device,
  onChoose,
}: {
  providers: ShareableProvider[] | 'loading' | 'failed';
  device: string;
  onChoose: (provider: ShareableProvider) => void;
}) {
  const { t } = useI18n();
  if (providers === 'loading') return <Spinner size={13} />;
  if (providers === 'failed') return <p>{t('providerShare.loadFailed')}</p>;
  if (providers.length === 0) return <p>{t('providerShare.noneToShare', { device })}</p>;
  return (
    <div className="nara-share-computers">
      {providers.map((provider) => (
        <button key={provider.id} type="button" className="nara-btn-secondary" onClick={() => onChoose(provider)}>
          <span>{provider.name}</span>
        </button>
      ))}
    </div>
  );
}

function CreatedLink({ created, onClose }: { created: CreatedShareLink; onClose: () => void }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState<boolean | null>(null);
  const label = t(copied ? 'providerShare.copied' : 'providerShare.copy');
  return (
    <>
      <div className="nara-share-line">
        <input
          className="nara-input nara-mcp-input"
          readOnly
          aria-label={t('providerShare.link')}
          value={created.link}
          onFocus={(event) => event.target.select()}
        />
        <button
          type="button"
          className="nara-icon-btn"
          title={label}
          aria-label={label}
          autoFocus
          onClick={() =>
            void Promise.resolve()
              .then(() => navigator.clipboard.writeText(created.link))
              .then(
                () => setCopied(true),
                () => setCopied(false),
              )
          }
        >
          {copied ? <Check size={15} /> : <Copy size={15} />}
        </button>
        <button
          type="button"
          className="nara-icon-btn"
          title={t('overlay.close')}
          aria-label={t('overlay.close')}
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>
      <p role={copied === false ? 'alert' : undefined}>
        {t(copied === false ? 'providerShare.copyFailed' : 'providerShare.linkNote')}
      </p>
    </>
  );
}

type Making =
  | { step: 'choose' }
  | { step: 'confirm' | 'busy'; provider: ShareableProvider }
  | { step: 'done'; provider: ShareableProvider; created: CreatedShareLink; atMs: number };

/** What one computer shares. Give it a key per account and computer. */
export function OwnedProviderShares({ accountScope, computer }: { accountScope: string; computer: ShareComputer }) {
  const { t, locale } = useI18n();
  const { shares, readAtMs, problem, reload, apply } = useOwnedShares(computer.deviceId);
  const [making, setMaking] = useState<Making | null>(null);
  const [changing, setChanging] = useState<string | null>(null);
  const [failure, setFailure] = useState<MessageKey | null>(null);
  const [cannotManageLinks, setCannotManageLinks] = useState(false);
  const sectionRef = useRef<HTMLDivElement>(null);
  const done = making?.step === 'done' ? making : null;
  const nowMs = useVisibleClock(30_000, Boolean(shares?.length || done));
  const device = computer.name;
  const outdated = problem === 'update' || cannotManageLinks || shares?.some((share) => share.links === null);
  const unsettledKey = `${accountScope}\n${computer.deviceId}`;
  const canCreate = shares && !outdated && readAtMs >= (unsettledLinks.get(unsettledKey) ?? -LISTING_MS) + LISTING_MS;

  const confirming = making?.step === 'confirm' ? making.provider : null;
  const providers = useShareableProviders(computer.deviceId, making?.step === 'choose' || confirming !== null);
  const confirmable = Array.isArray(providers) && providers.some((item) => isSameProvider(item, confirming));
  useEffect(() => {
    if (making?.step !== 'choose' && !confirming) return;
    // What the computer can do and the account behind a provider may both have changed meanwhile.
    if (!canCreate) setMaking(null);
    else if (confirming && Array.isArray(providers) && !confirmable) setMaking({ step: 'choose' });
  }, [making, confirming, canCreate, providers, confirmable]);

  // A link that was opened, revoked elsewhere or has expired must not be sent on.
  useEffect(() => {
    if (!done) return;
    const gone =
      readAtMs >= done.atMs + LISTING_MS &&
      shares?.every((share) => share.links?.every((link) => link.linkId !== done.created.linkId));
    if (gone || done.created.expiresAtMs <= nowMs) setMaking(null);
  }, [done, shares, readAtMs, nowMs]);

  /** The control that was used goes away, and the focus must not leave the panel with it. */
  const go = (next: Making | null) => {
    sectionRef.current?.focus();
    setMaking(next);
  };
  const leave = () => go(null);

  const create = async (provider: ShareableProvider) => {
    setFailure(null);
    setMaking({ step: 'busy', provider });
    unsettledLinks.set(unsettledKey, Infinity);
    let created: CreatedShareLink | 'update' | null = null;
    let problemText: MessageKey = 'providerShare.unclear';
    let settled = false;
    try {
      created = await api.createProviderShareLink(computer.deviceId, provider.id);
    } catch (error) {
      if (shareFailure(error) === 'update') created = 'update';
      else if (readHostErrorCode(error) === 'PRECONDITION_FAILED') {
        settled = true;
        problemText = 'providerShare.notShareable';
      } else if (shareFailure(error) === 'offline' && !isAnswerLost(error)) {
        settled = true;
        problemText = 'providerShare.createFailed';
      }
    }
    if (created || settled) unsettledLinks.delete(unsettledKey);
    else unsettledLinks.set(unsettledKey, Date.now());
    if (created && created !== 'update') setMaking({ step: 'done', provider, created, atMs: Date.now() });
    else {
      if (created === 'update') setCannotManageLinks(true);
      else setFailure(problemText);
      leave();
    }
    void reload();
  };

  const change = async (request: ShareChange) => {
    sectionRef.current?.focus();
    setFailure(null);
    setChanging(shareChangeTarget(request));
    let changed: ShareChange | null = null;
    try {
      if (await api.changeProviderShare(computer.deviceId, request)) changed = request;
      else setFailure('providerShare.unclear');
    } catch (error) {
      if (isAnswerLost(error)) setFailure('providerShare.unclear');
      else if (shareFailure(error) === 'update') setFailure('providerShare.ownerUpdate');
      // It is gone already.
      else if (readHostErrorCode(error) === 'NOT_FOUND') {
        changed = request.action === 'set-member' ? { ...request, status: 'remove' } : request;
      }
      else setFailure('providerShare.changeFailed');
    }
    if (changed) {
      apply(changed);
      setMaking((shown) =>
        shown?.step === 'done' && shown.created.linkId === shareChangeTarget(request) ? null : shown,
      );
    }
    await reload();
    setChanging(null);
  };

  if (problem === 'none' || (!shares && !problem)) return null;
  const shown = (shares ?? []).filter(
    ({ requests, members, links }) => requests.length > 0 || members.length > 0 || links?.length,
  );

  return (
    <div ref={sectionRef} tabIndex={-1} className="nara-share-owner" role="group" aria-label={device}>
      <div className="nara-share-line nara-share-owner-head">
        <Monitor size={13} aria-hidden="true" />
        <span>{device}</span>
        {canCreate && !making && (
          <button
            type="button"
            className="nara-icon-btn"
            title={t('providerShare.create')}
            aria-label={t('providerShare.createOn', { device })}
            onClick={() => {
              setFailure(null);
              go({ step: 'choose' });
            }}
          >
            <Plus size={15} />
          </button>
        )}
      </div>
      {making && (
        <div className="nara-share-step">
          {making.step === 'choose' ? (
            <>
              <div className="nara-share-line">
                <p>{t('providerShare.chooseProvider', { device })}</p>
                <button
                  type="button"
                  className="nara-icon-btn"
                  title={t('overlay.close')}
                  aria-label={t('overlay.close')}
                  onClick={leave}
                >
                  <X size={15} />
                </button>
              </div>
              <ProviderChoice
                providers={providers}
                device={device}
                onChoose={(provider) => go({ step: 'confirm', provider })}
              />
            </>
          ) : (
            <>
              <p className="nara-share-title">
                {t('providerShare.createTitle', { provider: making.provider.name, device })}
              </p>
              {making.step === 'done' ? (
                <CreatedLink created={making.created} onClose={leave} />
              ) : (
                <>
                  <p>{t('providerShare.createBody')}</p>
                  {making.provider.showsClaudeEmail && <p>{t('providerShare.claudeEmail')}</p>}
                  <div className="nara-share-actions">
                    <button
                      type="button"
                      className="nara-btn-secondary"
                      disabled={making.step === 'busy'}
                      onClick={leave}
                    >
                      {t('common.cancel')}
                    </button>
                    <button
                      type="button"
                      className="nara-btn-primary"
                      disabled={!confirmable}
                      aria-busy={making.step === 'busy'}
                      onClick={() => void create(making.provider)}
                    >
                      {making.step === 'busy' && <Spinner size={12} />}
                      {t('providerShare.create')}
                    </button>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}
      {failure && (
        <p className="nara-share-note nara-share-problem" role="alert">
          {t(failure, { device })}
        </p>
      )}
      {(problem || outdated) && (
        <p className="nara-share-note">
          {t(outdated ? 'providerShare.ownerUpdate' : 'providerShare.loadFailed', { device })}
        </p>
      )}
      {shown.map((share) => (
        <div key={share.shareId} className="nara-share-provider">
          <p className="nara-share-title">{share.provider}</p>
          {share.requests.map((request) => (
            <ShareRequestRow
              key={request.requestId}
              request={request}
              device={device}
              provider={share.provider}
              changing={changing}
              onChange={(request) => void change(request)}
            />
          ))}
          {share.members.length > 0 && (
            <ShareMembers
              members={share.members}
              provider={share.provider}
              changing={changing}
              onChange={(request) => void change(request)}
            />
          )}
          {share.links?.map((link) => (
            <div key={link.linkId} className="nara-share-line">
              <p>
                {t('providerShare.unusedLink')} ·{' '}
                {t('providerShare.createdAt', {
                  time: new Date(link.createdAtMs).toLocaleTimeString(modernLocaleOf(locale)),
                })}{' '}
                ·{' '}
                {link.expiresAtMs > nowMs
                  ? t('providerShare.expiresIn', { time: formatCountdown(link.expiresAtMs - nowMs, t, locale) })
                  : t('providerShare.expired')}
              </p>
              <ConfirmIconButton
                icon={changing === link.linkId ? <Spinner size={13} /> : <X size={15} />}
                label={t('providerShare.revoke')}
                confirmLabel={t('providerShare.revoke')}
                target={link.linkId}
                disabled={changing !== null}
                onConfirm={(linkId) => void change({ action: 'revoke-link', linkId })}
              />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
