import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BadgeCheck,
  Building2,
  ChevronLeft,
  ChevronRight,
  Download,
  Folder,
  Monitor,
  Search,
  Users,
} from 'lucide-react';
import { useI18n } from '../i18n';
import { formatLocalizedIsoDate } from '../i18n/format';
import { isPluginOfMarket, type NaraInstalledPlugin } from '../plugins/pluginClient';
import {
  MARKET_QUERY_MAX,
  readMarketEntry,
  readMarketPage,
  readMarketProblem,
  type MarketEntry,
  type MarketEntryDetail,
  type MarketFilter,
  type MarketOrigin,
  type MarketPage,
  type MarketProblem,
} from '../plugins/pluginMarket';
import type { RunnerDevice } from '../types';
import type { PluginOperation } from '../plugins/pluginOperations';
import { Entries, Failed, Fold } from './PluginAbout';
import { PluginUpdateQuestion } from './PluginUpdateQuestion';

const SEARCH_DELAY_MS = 300;

const ORIGIN_ICONS = { official: BadgeCheck, community: Users, organization: Building2, custom: Folder };

function EntryIcon({ entry }: { entry: MarketEntry }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (entry.iconUrl && entry.iconUrl !== broken) {
    return (
      <img
        src={entry.iconUrl}
        alt=""
        width={28}
        height={28}
        loading="lazy"
        referrerPolicy="no-referrer"
        className="nara-plugin-avatar-img"
        onError={() => setBroken(entry.iconUrl)}
      />
    );
  }
  return (
    <span className="nara-plugin-avatar-fallback" style={{ width: 28, height: 28 }} aria-hidden="true">
      {[...entry.name][0]!.toUpperCase()}
    </span>
  );
}

function OriginMark({ origin }: { origin: MarketOrigin }) {
  const { t } = useI18n();
  const Icon = ORIGIN_ICONS[origin];
  const label = t(`plugins.market.filter.${origin}`);
  return (
    <span role="img" className="nara-plugin-row-update" aria-label={label} title={label}>
      <Icon size={13} aria-hidden="true" />
    </span>
  );
}

export function InstallState({ operation }: { operation: PluginOperation }) {
  const { t } = useI18n();
  if (operation.phase === 'succeeded' || operation.phase === 'cancelled') return null;
  const isRunning = operation.phase === 'running' && !operation.question;
  const key = isRunning
    ? 'plugins.install.running'
    : operation.question
      ? 'plugins.update.waiting'
      : operation.phase === 'unconfirmed'
        ? 'plugins.install.unsure'
        : 'plugins.install.failed';
  return (
    <span className={`nara-settings-pill${isRunning ? '' : ' nara-plugin-pill-warn'}`}>
      {isRunning && <span className="nara-working-light" aria-hidden="true" />}
      {t(key)}
    </span>
  );
}

function Loading({ label }: { label?: string }) {
  const { t } = useI18n();
  return (
    <div className="nara-plugin-loading-row" role="status">
      <span className="nara-working-light" aria-hidden="true" />
      <span>{label ?? t('plugins.loading')}</span>
    </div>
  );
}

function Problem({ problem, onRetry }: { problem: MarketProblem; onRetry: () => void }) {
  const { t } = useI18n();
  if (problem === 'missing' || problem === 'none' || problem === 'outdated') {
    const key = problem === 'missing' ? 'plugins.notFound' : `plugins.market.${problem}` as const;
    return <div className="nara-plugin-state-note">{t(key)}</div>;
  }
  return <Failed onRetry={onRetry}>{t('plugins.market.failed')}</Failed>;
}

interface InstallControls {
  operationOf: (pluginId: string) => PluginOperation | undefined;
  problemOf: (operation: PluginOperation | undefined) => string | null;
  onInstall: (entry: MarketEntry) => void;
  onAnswer: (operation: PluginOperation, allowed: boolean) => void;
  onForget: (operation: PluginOperation) => void;
}

interface MarketList {
  /** What it answers. */
  key: string;
  installedKey: string | null;
  loading: boolean;
  /** What was asked last adds to what is shown. */
  more: boolean;
  page: MarketPage | null;
  problem: MarketProblem | null;
}

/** What a computer offers to install. Mount it anew for another computer. */
export function PluginMarket({
  runnerId,
  runner,
  installed,
  entryId,
  onOpenEntry,
  onOpenList,
  onOpenPlugin,
  onClose,
  ...controls
}: InstallControls & {
  runnerId: string;
  /** Null when the account has no such computer. */
  runner: RunnerDevice | null;
  /** Null until it is known. */
  installed: readonly NaraInstalledPlugin[] | null;
  entryId?: string;
  onOpenEntry: (pluginId: string) => void;
  onOpenList: () => void;
  onOpenPlugin: (pluginId: string) => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const online = Boolean(runner?.online && runner.remoteControlEnabled);
  const [query, setQuery] = useState('');
  const [sought, setSought] = useState('');
  const [filter, setFilter] = useState<MarketFilter>('all');
  const [list, setList] = useState<MarketList | null>(null);
  const listRef = useRef(list);
  /** The list may have changed since it was read. */
  const outdated = useRef(false);
  const [groups, setGroups] = useState({ organization: false, custom: false });
  // The market tells what is installed already, so a change of that outdates its answers.
  const installedKey = installed && JSON.stringify(installed.map(({ id, version, update }) => [id, version, update?.releaseId]).sort());
  const key = JSON.stringify([sought, filter, locale]);

  useEffect(() => {
    const next = query.trim().slice(0, MARKET_QUERY_MAX);
    const timer = window.setTimeout(() => setSought(next), next ? SEARCH_DELAY_MS : 0);
    return () => window.clearTimeout(timer);
  }, [query]);

  const change = (next: MarketList) => {
    listRef.current = next;
    setList(next);
  };
  useEffect(() => () => void (listRef.current = null), []);

  const forgetEntry = () => {
    outdated.current = true;
    const { page } = listRef.current ?? {};
    if (!page) return;
    const entries = page.entries.filter(({ pluginId }) => pluginId !== entryId);
    change({ ...listRef.current!, page: { ...page, entries } });
  };

  const load = async (previous: MarketPage | null, more: boolean): Promise<void> => {
    const asked: MarketList = { key, installedKey, loading: true, more, page: previous, problem: null };
    change(asked);
    if (!more) outdated.current = false;
    const cursor = more ? (previous?.nextCursor ?? null) : null;
    let ended: Partial<MarketList>;
    try {
      const page = await readMarketPage(
        runnerId,
        { query: sought, filter, cursor, sort: cursor ? (previous?.sort ?? null) : null },
        { locale, isWanted: () => listRef.current === asked },
      );
      if (page && listRef.current === asked) {
        setGroups((known) => ({
          organization: page.hasOrganization ?? known.organization,
          custom: page.hasCustomSources,
        }));
      }
      if (!page) {
        ended = { page: null, problem: 'none' };
      } else if (page.unavailable && page.entries.length === 0) {
        ended = { page: cursor ? previous : page, problem: 'failed' };
      } else if (cursor) {
        const known = new Set(previous!.entries.map(({ pluginId }) => pluginId));
        const added = page.entries.filter(({ pluginId }) => !known.has(pluginId));
        ended = { page: { ...page, entries: [...previous!.entries, ...added] } };
      } else {
        ended = { page };
      }
    } catch (error) {
      const problem = readMarketProblem(error);
      if (cursor && (problem === 'moved' || problem === 'outdated')) {
        if (listRef.current === asked) await load(null, false);
        return;
      }
      ended = { problem };
    }
    if (listRef.current === asked) change({ ...asked, ...ended, loading: false });
  };

  useEffect(() => {
    if (!online) outdated.current = true;
    if (!online || entryId) return;
    const shown = listRef.current?.key === key ? listRef.current : null;
    if (shown && !shown.problem && !outdated.current) {
      if (shown.installedKey === installedKey || installedKey === null) return;
      if (shown.installedKey === null) return void (shown.installedKey = installedKey);
    }
    void load(shown?.page ?? null, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online, entryId, key, installedKey]);

  if (entryId) {
    return (
      <Entry
        key={entryId}
        runnerId={runnerId}
        runner={runner}
        online={online}
        entryId={entryId}
        listed={list?.page?.entries.find(({ pluginId }) => pluginId === entryId) ?? null}
        installed={installed}
        installedKey={installedKey}
        onMissing={forgetEntry}
        onBack={onOpenList}
        onOpenPlugin={onOpenPlugin}
        {...controls}
      />
    );
  }

  const page = list?.key === key ? list.page : null;
  const filters: MarketFilter[] = ['all', 'official', 'community', 'organization', 'custom'];
  const notices = page
    ? [
        page.unavailable && page.entries.length > 0 ? t('plugins.market.unavailable') : null,
        page.organizationUnavailable ? t('plugins.market.organizationUnavailable') : null,
        page.unavailableSources.length > 0
          ? t('plugins.market.sourcesUnavailable', { names: page.unavailableSources.join(', ') })
          : null,
      ].filter((notice) => notice !== null)
    : [];
  const problem = list?.key === key ? list.problem : null;

  return (
    <div className="nara-settings-stack nara-plugin-detail" data-testid="nara-plugin-market">
      <div className="nara-plugin-detail-bar">
        <button
          type="button"
          className="nara-icon-btn"
          aria-label={t('plugins.backToList')}
          title={t('plugins.backToList')}
          onClick={onClose}
        >
          <ChevronLeft size={16} aria-hidden="true" />
        </button>
        <div className="nara-plugin-detail-titles">
          <span className="nara-plugin-detail-name">{t('plugins.market')}</span>
          <DeviceName runner={runner} />
        </div>
      </div>

      {online && problem !== 'none' && problem !== 'outdated' && (
        <div className="nara-plugin-market-tools">
          <div className="nara-search-box">
            <Search size={13} className="nara-search-icon" aria-hidden="true" />
            <input
              type="search"
              className="nara-search-input"
              placeholder={t('plugins.market.search')}
              aria-label={t('plugins.market.search')}
              maxLength={MARKET_QUERY_MAX}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <select
            className="nara-settings-select"
            aria-label={t('plugins.market.filter')}
            value={filter}
            onChange={(event) => setFilter(event.target.value as MarketFilter)}
          >
            {filters
              .filter((value) => value === filter || (value !== 'organization' && value !== 'custom') || groups[value])
              .map((value) => (
                <option key={value} value={value}>
                  {t(`plugins.market.filter.${value}`)}
                </option>
              ))}
          </select>
        </div>
      )}

      <section className="nara-settings-card nara-plugin-runner-card">
        {!online ? (
          <div className="nara-plugin-state-note">{t('plugins.runnerOffline')}</div>
        ) : (
          <>
            {notices.map((notice) => (
              <div key={notice} className="nara-plugin-state-note">
                {notice}
              </div>
            ))}
            {page && page.entries.length > 0 && (
              <div className="nara-plugin-list">
                {page.entries.map((entry) => {
                  const operation = controls.operationOf(entry.pluginId);
                  return (
                    <div key={entry.pluginId} className="nara-plugin-row">
                      <button type="button" className="nara-plugin-row-main" onClick={() => onOpenEntry(entry.pluginId)}>
                        <EntryIcon entry={entry} />
                        <span className="nara-plugin-row-copy">
                          <span className="nara-plugin-row-title-line">
                            <span className="nara-plugin-row-name">{entry.name}</span>
                            {entry.origins.map((origin) => (
                              <OriginMark key={origin} origin={origin} />
                            ))}
                            {operation && <InstallState operation={operation} />}
                            {(entry.state === 'installed' || entry.state === 'update-available') && (
                              <span className="nara-settings-pill">{t('plugins.market.installed')}</span>
                            )}
                          </span>
                          {entry.description && <span className="nara-plugin-row-desc">{entry.description}</span>}
                        </span>
                        <ChevronRight size={15} aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            {problem ? (
              <Problem problem={problem} onRetry={() => void load(page, list!.more)} />
            ) : !page || list?.loading ? (
              <Loading />
            ) : page.nextCursor ? (
              <div className="nara-plugin-state-action">
                <button type="button" className="nara-btn-secondary" onClick={() => void load(page, true)}>
                  {t('plugins.market.loadMore')}
                </button>
              </div>
            ) : (
              page.entries.length === 0 && <div className="nara-plugin-state-note">{t('plugins.market.empty')}</div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

function DeviceName({ runner }: { runner: RunnerDevice | null }) {
  return (
    runner && (
      <div className="nara-plugin-detail-sub">
        <Monitor size={11} aria-hidden="true" />
        <span>{runner.name}</span>
      </div>
    )
  );
}

function Entry({
  runnerId,
  runner,
  online,
  entryId,
  listed,
  installed,
  installedKey,
  onMissing,
  onBack,
  onOpenPlugin,
  operationOf,
  problemOf,
  onInstall,
  onAnswer,
  onForget,
}: InstallControls & {
  runnerId: string;
  runner: RunnerDevice | null;
  online: boolean;
  entryId: string;
  listed: MarketEntry | null;
  installed: readonly NaraInstalledPlugin[] | null;
  installedKey: string | null;
  onMissing: () => void;
  onBack: () => void;
  onOpenPlugin: (pluginId: string) => void;
}) {
  const { t, locale } = useI18n();
  const [detail, setDetail] = useState<MarketEntryDetail | null>(null);
  const [problem, setProblem] = useState<MarketProblem | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Only what the market says after an installation has ended tells whether there is still one to begin.
  const [isFresh, setFresh] = useState(false);
  const operation = operationOf(entryId);
  const isBusy = operation?.phase === 'running';

  useEffect(() => {
    setFresh(false);
    if (!online) return;
    let stopped = false;
    setProblem(null);
    readMarketEntry(runnerId, entryId, { locale }).then(
      (next) => {
        if (stopped) return;
        setDetail(next);
        setFresh(!isBusy);
      },
      (error: unknown) => {
        if (stopped) return;
        const next = readMarketProblem(error);
        // The id in a link can be anything.
        const isMissing = next === 'missing' || next === 'outdated';
        if (isMissing) onMissing();
        setProblem(isMissing ? 'missing' : next);
      },
    );
    return () => void (stopped = true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runnerId, entryId, online, locale, installedKey, attempt, isBusy]);

  const latest = problem === 'missing' ? null : (detail ?? listed);
  // The market can offer another release by now than the one the computer asks about.
  const entry = isBusy && latest?.releaseId !== operation.update?.releaseId ? null : latest;
  const isInstalled = entry?.state === 'installed' || entry?.state === 'update-available';
  const plugin = entry && installed?.find((candidate) => isPluginOfMarket(candidate, entry));
  const { source } = entry ?? {};
  const isVerified = entry?.sourceType === 'server' || Boolean(source);
  const canInstall =
    online && !isBusy && isFresh && !problem && installed !== null && !plugin && entry?.state === 'not-installed' && isVerified;
  const failure = problemOf(operation);

  return (
    <div className="nara-settings-stack nara-plugin-detail" data-testid="nara-plugin-market-entry">
      <div className="nara-plugin-detail-bar">
        <button
          type="button"
          className="nara-icon-btn"
          aria-label={t('plugins.market')}
          title={t('plugins.market')}
          onClick={() => {
            if (operation && !isBusy) onForget(operation);
            onBack();
          }}
        >
          <ChevronLeft size={16} aria-hidden="true" />
        </button>
        <div className="nara-plugin-detail-identity">
          {entry && <EntryIcon entry={entry} />}
          <div className="nara-plugin-detail-titles">
            <div className="nara-plugin-detail-name-row">
              <span className="nara-plugin-detail-name">{entry?.name ?? operation?.name ?? t('plugins.market')}</span>
              {entry && <span className="nara-plugin-version">v{entry.version}</span>}
            </div>
            <DeviceName runner={runner} />
          </div>
        </div>
      </div>

      <section className="nara-settings-card nara-plugin-detail-card">
        {!online && <div className="nara-plugin-state-note">{t('plugins.runnerOffline')}</div>}
        {online && failure && (
          <div className="nara-plugin-error-card" role="alert">
            <div className="nara-plugin-error-row">
              <AlertCircle size={15} aria-hidden="true" />
              <span>{failure}</span>
            </div>
          </div>
        )}
        {online && isBusy && operation.question && operation.update ? (
          <PluginUpdateQuestion
            key={operation.question.requestId}
            question={operation.question}
            update={operation.update}
            installedVersion={null}
            isNew
            onAnswer={(allowed) => onAnswer(operation, allowed)}
          />
        ) : (
          online && isBusy && <Loading label={t('plugins.install.running')} />
        )}
        {canInstall && (
          <div className="nara-plugin-task-actions">
            <button type="button" className="nara-btn-primary" onClick={() => onInstall(entry)}>
              <Download size={14} aria-hidden="true" />
              <span>{t('plugins.install.to', { device: runner!.name })}</span>
            </button>
            <p className="nara-plugin-origin">{t('plugins.install.note')}</p>
          </div>
        )}
        {entry?.state === 'not-installed' && !isVerified && (
          <div className="nara-plugin-state-note">{t('plugins.install.unverified')}</div>
        )}
        {entry && (
          <>
            {(isInstalled || entry.state === 'conflict') && (
              <div className="nara-plugin-task-actions">
                {entry.state === 'conflict' ? (
                  <span className="nara-plugin-detail-desc">{t('plugins.market.conflict')}</span>
                ) : (
                  <span className="nara-settings-pill">{t('plugins.market.installed')}</span>
                )}
                {isInstalled && plugin && (
                  <button type="button" className="nara-btn-secondary" onClick={() => onOpenPlugin(plugin.id)}>
                    {t('plugins.market.manage')}
                  </button>
                )}
              </div>
            )}
            <div className="nara-plugin-detail-meta">
              {entry.description && <p className="nara-plugin-detail-desc">{entry.description}</p>}
              {entry.origins.map((origin) => {
                const Icon = ORIGIN_ICONS[origin];
                return (
                  <p key={origin} className="nara-plugin-origin">
                    <Icon size={14} aria-hidden="true" />
                    <span>
                      {origin !== 'custom'
                        ? `${t(`plugins.market.filter.${origin}`)} · ${t(`plugins.market.about.${origin}`)}`
                        : entry.sourceName
                          ? t('plugins.update.market', { name: entry.sourceName })
                          : t('plugins.update.marketUnnamed')}
                      {origin === 'custom' &&
                        (source?.kind === 'git'
                          ? ` · ${source.repository}${source.ref ? ` (${source.ref})` : ''}`
                          : source && ` · ${t('plugins.update.localFolder')}`)}
                    </span>
                  </p>
                );
              })}
              {entry.origins.includes('custom') && (
                <p className="nara-plugin-origin">
                  <AlertCircle size={14} aria-hidden="true" />
                  <span>{t('plugins.market.customNotice')}</span>
                </p>
              )}
              <p className="nara-plugin-origin">
                <span>
                  {[
                    entry.author,
                    entry.publishedOn && formatLocalizedIsoDate(entry.publishedOn, locale),
                    entry.manifestId,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </p>
            </div>
          </>
        )}
        {online && problem ? (
          <Problem problem={problem} onRetry={() => setAttempt((count) => count + 1)} />
        ) : (
          online && !detail && <Loading />
        )}
      </section>

      {entry && detail && detail.tools.length > 0 && (
        <section className="nara-settings-card nara-plugin-about">
          <Fold title={t('plugins.tools')} count={detail.tools.length}>
            <Entries items={detail.tools.map(({ name, description }) => ({ title: name, description }))} />
          </Fold>
        </section>
      )}
    </div>
  );
}
