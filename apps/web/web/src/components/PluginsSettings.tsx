import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  CircleArrowUp,
  LayoutDashboard,
  ListChecks,
  Monitor,
  PanelRight,
  Puzzle,
  RotateCcw,
  Settings2,
  Store,
  Trash2,
} from 'lucide-react';
import { useI18n } from '../i18n';
import {
  formatPluginAuthScopeKey,
  syncPluginCleanupContext,
} from '../plugins/pluginCleanupScope';
import { watchPluginChanges } from '../plugins/pluginChanges';
import {
  listRunnerPlugins,
  setPluginEnabled,
  type NaraInstalledPlugin,
  type NaraPluginPageSurface,
  type RunnerPluginCatalogState,
} from '../plugins/pluginClient';
import {
  answerPluginOperation,
  forgetPluginOperation,
  installKey,
  installPlugin,
  listPluginOperations,
  uninstallPlugin,
  updatePlugin,
  usePluginOperations,
  type PluginOperation,
} from '../plugins/pluginOperations';
import type { PluginPageRouteSurface } from '../router';
import type { DraftChange } from '../pluginCommands';
import type { AuthState, RunnerDevice, UnifiedThread } from '../types';
import { PluginAbout } from './PluginAbout';
import { PluginConfirmDialog } from './PluginDialogs';
import { InstallState, PluginMarket } from './PluginMarket';
import { PluginUpdateQuestion } from './PluginUpdateQuestion';
import { PluginSettingsPane } from './PluginSettingsPane';
import { PluginTaskActions } from './PluginTaskActions';

function PluginAvatar({ plugin, size = 28 }: { plugin: NaraInstalledPlugin; size?: number }) {
  if (plugin.iconDataUrl) {
    return (
      <img
        src={plugin.iconDataUrl}
        alt=""
        width={size}
        height={size}
        className="nara-plugin-avatar-img"
      />
    );
  }
  const fallback = plugin.avatar?.fallbackText?.trim() || plugin.name.trim().slice(0, 1).toUpperCase();
  if (plugin.avatar?.kind === 'emoji' && plugin.avatar.value) {
    return (
      <span
        className="nara-plugin-avatar-fallback"
        style={{
          width: size,
          height: size,
          ...(plugin.avatar.color ? { background: plugin.avatar.color } : {}),
        }}
        aria-hidden="true"
      >
        {plugin.avatar.value}
      </span>
    );
  }
  return (
    <span
      className="nara-plugin-avatar-fallback"
      style={{
        width: size,
        height: size,
        ...(plugin.avatar?.color ? { background: plugin.avatar.color } : {}),
      }}
      aria-hidden="true"
    >
      {fallback || <Puzzle size={14} />}
    </span>
  );
}

function resolveDisplayStatusLabel(statusLabel: string | null): string | null {
  if (!statusLabel) return null;
  const trimmed = statusLabel.trim();
  if (!trimmed || /^(?:enabled|disabled)$/i.test(trimmed)) return null;
  return trimmed;
}

function mergeSilentCatalogRefresh(
  previous: RunnerPluginCatalogState | null,
  next: RunnerPluginCatalogState,
): RunnerPluginCatalogState {
  if (!previous || previous.status !== 'supported') return next;
  if (next.status === 'error') return previous;
  if (next.status !== 'supported' || !next.partial) return next;

  const prevById = new Map(previous.plugins.map((plugin) => [plugin.id, plugin]));
  const preserveSnapshot = !next.snapshotAvailable && previous.snapshotAvailable;
  const preserveList = !next.listAvailable && previous.listAvailable;
  const supportsSettingsWebview = preserveSnapshot
    ? previous.supportsSettingsWebview
    : next.supportsSettingsWebview;

  const mergedPlugins = next.plugins.map((plugin) => {
    const prev = prevById.get(plugin.id);
    if (!prev) return plugin;
    const hasSettingsHtml = preserveSnapshot ? prev.hasSettingsHtml : plugin.hasSettingsHtml;
    const surfaces = preserveList ? (plugin.enabled ? prev.surfaces : []) : plugin.surfaces;
    const hasMobileSettingsPage = preserveList
      ? plugin.enabled && prev.hasMobileSettingsPage
      : plugin.hasMobileSettingsPage;
    return {
      ...plugin,
      manifestId: preserveSnapshot ? prev.manifestId : plugin.manifestId,
      namespace: preserveSnapshot ? prev.namespace : plugin.namespace,
      version: preserveSnapshot ? prev.version : plugin.version,
      author: preserveSnapshot ? prev.author : plugin.author,
      description: plugin.description || (preserveSnapshot ? prev.description : ''),
      iconDataUrl: plugin.iconDataUrl ?? (preserveSnapshot ? prev.iconDataUrl : null),
      approval: preserveSnapshot ? prev.approval : plugin.approval,
      approvalToken: preserveSnapshot ? prev.approvalToken : plugin.approvalToken,
      builtin: preserveSnapshot ? prev.builtin : plugin.builtin,
      update: preserveSnapshot ? prev.update : plugin.update,
      accountReconnect: !preserveSnapshot
        ? plugin.accountReconnect
        : plugin.enabled
          ? prev.accountReconnect
          : undefined,
      composer: preserveSnapshot && plugin.enabled ? prev.composer : plugin.composer,
      hasSettingsHtml,
      hasSettingsPage: supportsSettingsWebview && hasSettingsHtml && plugin.enabled,
      hasMobileSettingsPage,
      surfaces,
      canToggle: preserveList ? (prev.enabled === plugin.enabled ? prev.canToggle : false) : plugin.canToggle,
      statusLabel: preserveList ? prev.statusLabel : plugin.statusLabel,
      statusTone: preserveList ? prev.statusTone : plugin.statusTone,
    };
  });

  return {
    ...next,
    supportsSettingsWebview,
    pageConsent: preserveSnapshot ? previous.pageConsent : next.pageConsent,
    hasMarket: preserveSnapshot ? previous.hasMarket : next.hasMarket,
    supportsPages: mergedPlugins.some((p) => p.surfaces.length > 0 || p.hasMobileSettingsPage),
    listAvailable: next.listAvailable || previous.listAvailable,
    snapshotAvailable: next.snapshotAvailable || previous.snapshotAvailable,
    plugins: mergedPlugins,
  };
}

function SurfaceIcon({ surface }: { surface: NaraPluginPageSurface }) {
  if (surface === 'panel') return <PanelRight size={14} aria-hidden="true" />;
  if (surface === 'taskView') return <ListChecks size={14} aria-hidden="true" />;
  return <LayoutDashboard size={14} aria-hidden="true" />;
}

export function PluginsSettings({
  runners,
  auth,
  selectedRunnerId,
  selectedPluginId,
  market,
  onSelectPlugin,
  onOpenMarket,
  onClearSelection,
  onOpenPluginSurface,
  onNewTask,
  onUseInTask,
  onToast,
}: {
  runners: readonly RunnerDevice[];
  auth: AuthState;
  selectedRunnerId?: string;
  selectedPluginId?: string;
  /** What the selected computer offers is shown, where the selected id is one of an entry. */
  market?: boolean;
  onSelectPlugin: (runnerId: string, pluginId: string) => void;
  onOpenMarket: (runnerId: string, pluginId?: string) => void;
  onClearSelection: () => void;
  onOpenPluginSurface: (runnerId: string, pluginId: string, surface: PluginPageRouteSurface) => void;
  onNewTask: (runnerId: string, change: DraftChange) => void;
  onUseInTask: (thread: UnifiedThread, change: DraftChange) => void;
  onToast?: (message: string, kind?: 'info' | 'error') => void;
}) {
  const { t, locale } = useI18n();
  const authScopeKey = formatPluginAuthScopeKey(auth);
  syncPluginCleanupContext(authScopeKey, runners);
  const onlineRunners = useMemo(
    () => runners.filter((runner) => runner.online && runner.remoteControlEnabled),
    [runners],
  );
  const onlineRunnerIdsKey = useMemo(
    () => onlineRunners.map((r) => r.deviceId).sort().join(','),
    [onlineRunners],
  );

  const [catalogByRunner, setCatalogByRunner] = useState<
    Record<string, { loading: boolean; state: RunnerPluginCatalogState | null }>
  >({});
  const [reconcilingRunners, setReconcilingRunners] = useState<ReadonlySet<string>>(() => new Set());
  /** The plugin page that is known to have no settings for tasks either. */
  const [withoutTaskSettings, setWithoutTaskSettings] = useState<string | null>(null);
  const [togglingKeys, setTogglingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const scopeGenRef = useRef(0);
  const prevAuthScopeKeyRef = useRef(authScopeKey);
  const loadGenByRunnerRef = useRef<Map<string, number>>(new Map());
  const toggleGenRef = useRef<Map<string, number>>(new Map());
  const loadedRunnersRef = useRef<Set<string>>(new Set());
  const conflictRetryTimersRef = useRef<Map<string, number>>(new Map());
  const conflictRetriesRef = useRef<Map<string, number>>(new Map());
  const pendingReconcileRunnersRef = useRef<Set<string>>(new Set());
  const unmountedRef = useRef(false);

  const clearConflictRetryTimer = useCallback((deviceId: string) => {
    const timer = conflictRetryTimersRef.current.get(deviceId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      conflictRetryTimersRef.current.delete(deviceId);
    }
  }, []);

  const loadRunner = useCallback(
    async (
      deviceId: string,
      silent = false,
      opts?: { isConflictRetry?: boolean },
    ): Promise<RunnerPluginCatalogState | null> => {
      const isConflictRetry = opts?.isConflictRetry === true;
      const scopeGen = scopeGenRef.current;
      clearConflictRetryTimer(deviceId);
      if (!isConflictRetry && !pendingReconcileRunnersRef.current.has(deviceId)) {
        conflictRetriesRef.current.delete(deviceId);
      }
      const nextGen = (loadGenByRunnerRef.current.get(deviceId) ?? 0) + 1;
      loadGenByRunnerRef.current.set(deviceId, nextGen);
      if (!silent) {
        setCatalogByRunner((prev) => ({
          ...prev,
          [deviceId]: { loading: true, state: prev[deviceId]?.state ?? null },
        }));
      }
      const result = await listRunnerPlugins(deviceId, { locale });
      if (
        unmountedRef.current ||
        scopeGenRef.current !== scopeGen ||
        loadGenByRunnerRef.current.get(deviceId) !== nextGen
      ) {
        return null;
      }
      setCatalogByRunner((prev) => {
        const previousState = prev[deviceId]?.state ?? null;
        const merged = silent ? mergeSilentCatalogRefresh(previousState, result) : result;
        return {
          ...prev,
          [deviceId]: { loading: false, state: merged },
        };
      });
      const hasConflict =
        result.status === 'supported' && result.plugins.some((plugin) => plugin.sourceConflict);
      const hasTransientPartial =
        result.status === 'supported' &&
        (result.snapshotTransientError === true || result.listTransientError === true);
      if (hasTransientPartial) {
        pendingReconcileRunnersRef.current.add(deviceId);
      }
      const awaitingReconcile = pendingReconcileRunnersRef.current.has(deviceId);
      const needsReconcile =
        hasConflict ||
        hasTransientPartial ||
        (awaitingReconcile && (result.status === 'error' || (result.status === 'supported' && !result.listAvailable)));
      if (needsReconcile) {
        const retries = conflictRetriesRef.current.get(deviceId) ?? 0;
        if (retries < 2) {
          setReconcilingRunners((prev) => {
            if (prev.has(deviceId)) return prev;
            const next = new Set(prev);
            next.add(deviceId);
            return next;
          });
          const delayMs = retries === 0 ? 250 : 900;
          const timer = window.setTimeout(() => {
            conflictRetryTimersRef.current.delete(deviceId);
            if (
              unmountedRef.current ||
              scopeGenRef.current !== scopeGen ||
              loadGenByRunnerRef.current.get(deviceId) !== nextGen
            ) {
              return;
            }
            conflictRetriesRef.current.set(deviceId, retries + 1);
            void loadRunner(deviceId, true, { isConflictRetry: true });
          }, delayMs);
          conflictRetryTimersRef.current.set(deviceId, timer);
        } else {
          pendingReconcileRunnersRef.current.delete(deviceId);
          conflictRetriesRef.current.delete(deviceId);
          setReconcilingRunners((prev) => {
            if (!prev.has(deviceId)) return prev;
            const next = new Set(prev);
            next.delete(deviceId);
            return next;
          });
        }
      } else {
        pendingReconcileRunnersRef.current.delete(deviceId);
        conflictRetriesRef.current.delete(deviceId);
        setReconcilingRunners((prev) => {
          if (!prev.has(deviceId)) return prev;
          const next = new Set(prev);
          next.delete(deviceId);
          return next;
        });
      }
      return result;
    },
    [clearConflictRetryTimer, locale],
  );

  useEffect(() => {
    unmountedRef.current = false;
    const timers = conflictRetryTimersRef.current;
    return () => {
      unmountedRef.current = true;
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  useEffect(() => {
    if (prevAuthScopeKeyRef.current === authScopeKey) return;
    prevAuthScopeKeyRef.current = authScopeKey;
    scopeGenRef.current += 1;
    for (const timer of conflictRetryTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    conflictRetryTimersRef.current.clear();
    conflictRetriesRef.current.clear();
    pendingReconcileRunnersRef.current.clear();
    loadGenByRunnerRef.current.clear();
    toggleGenRef.current.clear();
    loadedRunnersRef.current.clear();
    setCatalogByRunner({});
    setReconcilingRunners(new Set());
    setTogglingKeys(new Set());
  }, [authScopeKey]);

  useEffect(() => {
    const ids = onlineRunnerIdsKey ? onlineRunnerIdsKey.split(',') : [];
    const onlineSet = new Set(ids);
    for (const prevId of [...loadedRunnersRef.current]) {
      if (!onlineSet.has(prevId)) {
        loadedRunnersRef.current.delete(prevId);
        clearConflictRetryTimer(prevId);
        conflictRetriesRef.current.delete(prevId);
        pendingReconcileRunnersRef.current.delete(prevId);
        setReconcilingRunners((prev) => {
          if (!prev.has(prevId)) return prev;
          const next = new Set(prev);
          next.delete(prevId);
          return next;
        });
      }
    }
    for (const id of ids) {
      const alreadyLoaded = loadedRunnersRef.current.has(id);
      loadedRunnersRef.current.add(id);
      void loadRunner(id, alreadyLoaded);
    }
    return watchPluginChanges(ids, (id) => void loadRunner(id, true));
  }, [authScopeKey, clearConflictRetryTimer, loadRunner, onlineRunnerIdsKey]);

  const handleToggleEnabled = useCallback(
    async (runnerId: string, plugin: NaraInstalledPlugin) => {
      const key = `${runnerId}::${plugin.id}`;
      const scopeGen = scopeGenRef.current;
      const nextEnabled = !plugin.enabled;
      const gen = (toggleGenRef.current.get(key) ?? 0) + 1;
      toggleGenRef.current.set(key, gen);
      setTogglingKeys((prev) => {
        const next = new Set(prev);
        next.add(key);
        return next;
      });
      try {
        await setPluginEnabled(runnerId, plugin.id, nextEnabled, { locale });
        if (
          unmountedRef.current ||
          scopeGenRef.current !== scopeGen ||
          toggleGenRef.current.get(key) !== gen
        ) {
          return;
        }
        setCatalogByRunner((prev) => {
          const current = prev[runnerId];
          const state = current?.state;
          if (!state || state.status !== 'supported') return prev;
          return {
            ...prev,
            [runnerId]: {
              loading: current.loading,
              state: {
                ...state,
                plugins: state.plugins.map((item) =>
                  item.id === plugin.id
                    ? {
                        ...item,
                        enabled: nextEnabled,
                        hasSettingsPage: state.supportsSettingsWebview && item.hasSettingsHtml && nextEnabled,
                        hasMobileSettingsPage: nextEnabled ? item.hasMobileSettingsPage : false,
                        surfaces: nextEnabled ? item.surfaces : [],
                        canToggle: false,
                        sourceConflict: true,
                      }
                    : item,
                ),
              },
            },
          };
        });
        pendingReconcileRunnersRef.current.add(runnerId);
        conflictRetriesRef.current.delete(runnerId);
        await loadRunner(runnerId, true);
      } catch {
        if (
          !unmountedRef.current &&
          scopeGenRef.current === scopeGen &&
          toggleGenRef.current.get(key) === gen
        ) {
          onToast?.(t('plugins.error.toggleFailed'), 'error');
        }
      } finally {
        if (
          !unmountedRef.current &&
          scopeGenRef.current === scopeGen &&
          toggleGenRef.current.get(key) === gen
        ) {
          setTogglingKeys((prev) => {
            if (!prev.has(key)) return prev;
            const next = new Set(prev);
            next.delete(key);
            return next;
          });
        }
      }
    },
    [loadRunner, locale, onToast, t],
  );

  const [uninstalling, setUninstalling] = useState<{ runnerId: string; plugin: NaraInstalledPlugin } | null>(null);
  useEffect(() => setUninstalling(null), [selectedRunnerId, selectedPluginId]);
  const selectionRef = useRef<{ runner?: string; plugin?: string }>({});
  selectionRef.current = { runner: selectedRunnerId, plugin: market ? undefined : selectedPluginId };
  const operationOf = usePluginOperations({
    scope: authScopeKey,
    runnerIds: onlineRunners.map((runner) => runner.deviceId),
    readInstalled: async (runnerId) => {
      const state = await loadRunner(runnerId, true);
      if (!state?.snapshotAvailable) return null;
      // The list next to it can still have a plugin that is gone, whose approval nobody knows then.
      return state.plugins.filter((plugin) => plugin.approval.state !== 'unknown');
    },
    onEnded: (runnerId, operation) => {
      const refreshed = loadRunner(runnerId, true);
      if (operation.phase !== 'succeeded') return;
      const changePlugins = (change: (plugins: NaraInstalledPlugin[]) => NaraInstalledPlugin[]) =>
        setCatalogByRunner((prev) => {
          const state = prev[runnerId]?.state;
          if (!state) return prev;
          return { ...prev, [runnerId]: { ...prev[runnerId]!, state: { ...state, plugins: change(state.plugins) } } };
        });
      if (operation.kind === 'install') {
        const device = runners.find((runner) => runner.deviceId === runnerId)?.name ?? '';
        onToast?.(t('plugins.install.done', { name: operation.name, device }), 'info');
        return;
      }
      if (operation.update) {
        const { version } = operation.update;
        onToast?.(t('plugins.update.done', { name: operation.name, version }), 'info');
        changePlugins((plugins) =>
          plugins.map((plugin) =>
            plugin.id === operation.pluginId && plugin.approvalToken === operation.approval
              ? { ...plugin, version, update: null }
              : plugin,
          ),
        );
        return;
      }
      onToast?.(t('plugins.uninstall.done', { name: operation.name }), 'info');
      // It can have been installed again since.
      const isRemoved = (plugin: NaraInstalledPlugin) =>
        plugin.id === operation.pluginId &&
        (plugin.approval.state === 'unknown' || plugin.approvalToken === operation.approval);
      changePlugins((plugins) => plugins.filter((plugin) => !isRemoved(plugin)));
      const leave = (plugins: readonly NaraInstalledPlugin[]) => {
        if (plugins.some((plugin) => plugin.id === operation.pluginId && !isRemoved(plugin))) return;
        const { runner, plugin } = selectionRef.current;
        if (runner === runnerId && plugin === operation.pluginId) onClearSelection();
      };
      const shown = catalogByRunner[runnerId]?.state?.plugins;
      if (shown) return leave(shown);
      void refreshed.then((state) => {
        if (state?.snapshotAvailable && !unmountedRef.current) leave(state.plugins);
      });
    },
  });
  const problemOf = (operation: PluginOperation | undefined, version?: string): string | null => {
    if (operation?.kind === 'install') {
      if (operation.phase === 'unconfirmed') return t('plugins.install.unconfirmed');
      if (operation.phase !== 'failed') return null;
      return operation.code
        ? t('plugins.install.failedCode', { code: operation.code })
        : t('plugins.install.failed');
    }
    if (operation?.update) {
      if (operation.phase === 'unconfirmed' && version) return t('plugins.update.unconfirmed', { version });
      if (operation.phase !== 'failed' && operation.phase !== 'unconfirmed') return null;
      return operation.code
        ? t('plugins.update.failedCode', { code: operation.code })
        : t('plugins.update.failed');
    }
    if (operation?.phase === 'unconfirmed') return t('plugins.uninstall.unconfirmed');
    if (operation?.phase !== 'failed') return null;
    return operation.code
      ? t('plugins.uninstall.failedCode', { code: operation.code })
      : t('plugins.uninstall.failed');
  };

  const reconnectText = (plugin: NaraInstalledPlugin, device: string): string =>
    t(plugin.accountReconnect === 'source' ? 'plugins.reconnect.source' : 'plugins.reconnect.here', { device });

  const surfaceLabel = (surface: NaraPluginPageSurface): string => {
    if (surface === 'panel') return t('plugins.surface.panel');
    if (surface === 'taskView') return t('plugins.surface.taskView');
    return t('plugins.surface.mainView');
  };

  if (selectedRunnerId && market) {
    const catalog = catalogByRunner[selectedRunnerId]?.state;
    const place = { scope: authScopeKey, runnerId: selectedRunnerId };
    return (
      <PluginMarket
        key={`${authScopeKey}::${selectedRunnerId}`}
        runnerId={selectedRunnerId}
        runner={runners.find((r) => r.deviceId === selectedRunnerId) ?? null}
        installed={catalog?.snapshotAvailable ? catalog.plugins : null}
        entryId={selectedPluginId}
        onOpenEntry={(pluginId) => onOpenMarket(selectedRunnerId, pluginId)}
        onOpenList={() => onOpenMarket(selectedRunnerId)}
        onOpenPlugin={(pluginId) => onSelectPlugin(selectedRunnerId, pluginId)}
        onClose={onClearSelection}
        operationOf={(pluginId) => operationOf(selectedRunnerId, installKey(pluginId))}
        problemOf={problemOf}
        onInstall={(entry) => void installPlugin(place, entry, { pageConsent: catalog?.pageConsent })}
        onAnswer={(operation, allowed) => void answerPluginOperation(place, operation, allowed)}
        onForget={(operation) => forgetPluginOperation(place, operation.operationId)}
      />
    );
  }

  if (selectedRunnerId && selectedPluginId) {
    const runner = runners.find((r) => r.deviceId === selectedRunnerId) ?? null;
    const runnerOnline = Boolean(runner?.online && runner?.remoteControlEnabled);
    const entry = runner ? catalogByRunner[selectedRunnerId] : undefined;
    const catalog = entry?.state ?? null;
    const plugin = catalog?.plugins.find((p) => p.id === selectedPluginId) ?? null;
    const toggleKey = `${selectedRunnerId}::${selectedPluginId}`;
    const aboutKey = `${toggleKey}:${plugin?.version}:${plugin?.approvalToken}`;
    const operation = operationOf(selectedRunnerId, selectedPluginId);
    const busy = operation?.phase === 'running';
    const problem = problemOf(operation, plugin?.version);
    const canUninstall =
      runnerOnline && !busy && plugin?.builtin === false && plugin.approval.state !== 'unknown';
    // Another installation can take its place while the question is open.
    const asking =
      canUninstall &&
      uninstalling?.runnerId === selectedRunnerId &&
      uninstalling.plugin.id === plugin.id &&
      uninstalling.plugin.approvalToken === plugin.approvalToken &&
      uninstalling.plugin.version === plugin.version
        ? uninstalling.plugin
        : null;

    return (
      <div className="nara-settings-stack nara-plugin-detail" data-testid="nara-plugin-detail">
        <div className="nara-plugin-detail-bar">
          <button
            type="button"
            className="nara-icon-btn"
            aria-label={t('plugins.backToList')}
            title={t('plugins.backToList')}
            onClick={() => {
              if (operation && !busy) {
                forgetPluginOperation({ scope: authScopeKey, runnerId: selectedRunnerId }, operation.operationId);
              }
              onClearSelection();
            }}
          >
            <ChevronLeft size={16} aria-hidden="true" />
          </button>

          {plugin ? (
            <div className="nara-plugin-detail-identity">
              <PluginAvatar plugin={plugin} size={28} />
              <div className="nara-plugin-detail-titles">
                <div className="nara-plugin-detail-name-row">
                  <span className="nara-plugin-detail-name">{plugin.name}</span>
                  {plugin.version && <span className="nara-plugin-version">v{plugin.version}</span>}
                </div>
                {runner && (
                  <div className="nara-plugin-detail-sub">
                    <Monitor size={11} aria-hidden="true" />
                    <span>{runner.name}</span>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="nara-plugin-detail-identity">
              <span className="nara-plugin-detail-name">{selectedPluginId}</span>
            </div>
          )}

          {plugin && !busy && (
            <div className="nara-plugin-detail-actions">
              {canUninstall && (
                <button
                  type="button"
                  className="nara-icon-btn"
                  title={t('plugins.uninstall')}
                  aria-label={t('plugins.uninstall')}
                  onClick={() => setUninstalling({ runnerId: selectedRunnerId, plugin })}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              )}
              {plugin.enabled &&
                plugin.surfaces.map((surface) => (
                  <button
                    key={surface}
                    type="button"
                    className="nara-icon-btn"
                    title={surfaceLabel(surface)}
                    aria-label={surfaceLabel(surface)}
                    onClick={() => onOpenPluginSurface(selectedRunnerId, plugin.id, surface)}
                  >
                    <SurfaceIcon surface={surface} />
                  </button>
                ))}
              {plugin.canToggle && runnerOnline && (
                <>
                  {togglingKeys.has(toggleKey) && (
                    <span className="nara-working-light" aria-hidden="true" />
                  )}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={plugin.enabled}
                    aria-busy={togglingKeys.has(toggleKey)}
                    aria-label={plugin.enabled ? t('plugins.disable') : t('plugins.enable')}
                    title={plugin.enabled ? t('plugins.disable') : t('plugins.enable')}
                    className={`nara-switch${plugin.enabled ? ' on' : ''}`}
                    disabled={togglingKeys.has(toggleKey)}
                    onClick={() => void handleToggleEnabled(selectedRunnerId, plugin)}
                  >
                    <span className="nara-switch-thumb" />
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {asking && (
          <PluginConfirmDialog
            confirm={{
              id: asking.id,
              title: t('plugins.uninstall.title', { name: asking.name }),
              body: t('plugins.uninstall.body', { device: runner!.name }),
              confirmText: t('plugins.uninstall'),
              danger: true,
            }}
            onDecision={(accepted) => {
              setUninstalling(null);
              if (accepted) void uninstallPlugin({ scope: authScopeKey, runnerId: selectedRunnerId }, asking);
            }}
          />
        )}

        <section className="nara-settings-card nara-plugin-detail-card">
          {problem && runnerOnline && (
            <div className="nara-plugin-error-card" role="alert">
              <div className="nara-plugin-error-row">
                <AlertCircle size={15} aria-hidden="true" />
                <span>{problem}</span>
              </div>
            </div>
          )}
          {!runner || !runnerOnline ? (
            <div className="nara-plugin-state-note">{t('plugins.runnerOffline')}</div>
          ) : busy && operation.question && operation.update && (plugin || !entry?.loading) ? (
            <PluginUpdateQuestion
              key={operation.question.requestId}
              question={operation.question}
              update={operation.update}
              installedVersion={plugin?.approvalToken === operation.approval ? plugin.version : null}
              onAnswer={(allowed) =>
                void answerPluginOperation({ scope: authScopeKey, runnerId: selectedRunnerId }, operation, allowed)
              }
            />
          ) : busy ? (
            <div className="nara-plugin-loading-row" role="status">
              <span className="nara-working-light" aria-hidden="true" />
              <span>{t(operation.update ? 'plugins.update.running' : 'plugins.uninstall.running')}</span>
            </div>
          ) : entry?.loading && !plugin ? (
            <div className="nara-plugin-loading-row">
              <span className="nara-working-light" aria-hidden="true" />
              <span>{t('plugins.loading')}</span>
            </div>
          ) : catalog?.status === 'unsupported' ? (
            <div className="nara-plugin-state-note">{t('plugins.unsupportedRunner')}</div>
          ) : catalog?.status === 'error' ? (
            <div className="nara-plugin-error-card" role="alert">
              <div className="nara-plugin-error-row">
                <AlertCircle size={15} aria-hidden="true" />
                <span>{t('plugins.error.listFailed')}</span>
              </div>
              <button
                type="button"
                className="nara-btn-secondary nara-plugin-retry-btn"
                onClick={() => void loadRunner(selectedRunnerId, false)}
              >
                <RotateCcw size={13} aria-hidden="true" />
                <span>{t('plugins.retry')}</span>
              </button>
            </div>
          ) : !plugin ? (
            <div className="nara-plugin-state-note">{t('plugins.notFound')}</div>
          ) : (() => {
            const displayStatus = resolveDisplayStatusLabel(plugin.statusLabel);
            const showApprovalBadge =
              plugin.approval.state === 'invalid' || plugin.approval.state === 'legacy-unapproved';
            return (
              <>
                {(plugin.description || showApprovalBadge || displayStatus || plugin.accountReconnect) && (
                  <div className="nara-plugin-detail-meta">
                    {plugin.description && (
                      <p className="nara-plugin-detail-desc">{plugin.description}</p>
                    )}
                    {(displayStatus || showApprovalBadge || plugin.accountReconnect) && (
                      <div className="nara-plugin-badges">
                        {displayStatus && (
                          <span
                            className={`nara-settings-pill${plugin.statusTone === 'positive' ? ' ok' : ''}`}
                          >
                            {displayStatus}
                          </span>
                        )}
                        {plugin.approval.state === 'invalid' && (
                          <span className="nara-settings-pill nara-plugin-pill-warn">
                            {t('plugins.approval.invalid')}
                          </span>
                        )}
                        {plugin.approval.state === 'legacy-unapproved' && (
                          <span className="nara-settings-pill nara-plugin-pill-warn">
                            {t('plugins.approval.pending')}
                          </span>
                        )}
                        {plugin.accountReconnect && (
                          <span className="nara-settings-pill nara-plugin-pill-warn is-wrapping">
                            {reconnectText(plugin, runner.name)}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {plugin.update && (
                  <div className="nara-plugin-task-actions">
                    <button
                      type="button"
                      className="nara-btn-secondary"
                      onClick={() =>
                        void updatePlugin({ scope: authScopeKey, runnerId: selectedRunnerId }, plugin, plugin.update!, {
                          pageConsent: catalog?.pageConsent,
                        })
                      }
                    >
                      <CircleArrowUp size={14} aria-hidden="true" />
                      <span>{t('plugins.update.to', { version: plugin.update.version })}</span>
                    </button>
                  </div>
                )}

                {plugin.enabled && !showApprovalBadge && catalog && (
                  <PluginTaskActions
                    key={toggleKey}
                    deviceId={selectedRunnerId}
                    plugin={plugin}
                    catalog={catalog}
                    onNewTask={(change) => onNewTask(selectedRunnerId, change)}
                    onUseInTask={onUseInTask}
                  />
                )}

                {!plugin.enabled ? (
                  <div className="nara-plugin-state-note">{t('plugins.settings.disabledHint')}</div>
                ) : plugin.hasSettingsPage ? (
                  <PluginSettingsPane
                    runner={runner}
                    plugin={plugin}
                    auth={auth}
                    onToast={onToast}
                  />
                ) : plugin.hasMobileSettingsPage ? (
                  <div className="nara-plugin-state-action">
                    <button
                      type="button"
                      className="nara-btn-secondary"
                      onClick={() => onOpenPluginSurface(selectedRunnerId, plugin.id, 'settings')}
                    >
                      <Settings2 size={14} aria-hidden="true" />
                      <span>{t('plugins.settings.openPage')}</span>
                    </button>
                  </div>
                ) : !catalog?.supportsSettingsWebview && plugin.hasSettingsHtml ? (
                  <div className="nara-plugin-state-note">
                    {t('plugins.settings.headlessUnsupported')}
                  </div>
                ) : catalog?.snapshotTransientError &&
                  !catalog.snapshotAvailable &&
                  reconcilingRunners.has(selectedRunnerId) ? (
                  <div className="nara-plugin-loading-row">
                    <span className="nara-working-light" aria-hidden="true" />
                    <span>{t('plugins.loading')}</span>
                  </div>
                ) : withoutTaskSettings === aboutKey ? (
                  <div className="nara-plugin-state-note">{t('plugins.settings.noSettingsUi')}</div>
                ) : null}
              </>
            );
          })()}
        </section>

        {plugin && runnerOnline && !busy && (
          <PluginAbout
            key={aboutKey}
            deviceId={selectedRunnerId}
            pluginId={plugin.id}
            running={plugin.enabled && plugin.approval.state === 'approved'}
            onKnown={(hasTaskSettings) => setWithoutTaskSettings(hasTaskSettings ? null : aboutKey)}
          />
        )}
      </div>
    );
  }

  if (onlineRunners.length === 0) {
    return (
      <div className="nara-settings-stack">
        <section className="nara-settings-card">
          <div className="nara-plugin-state-note">{t('plugins.noOnlineRunner')}</div>
        </section>
      </div>
    );
  }

  return (
    <div className="nara-settings-stack" data-testid="nara-plugins-list">
      {onlineRunners.map((runner) => {
        const entry = catalogByRunner[runner.deviceId];
        const catalog = entry?.state ?? null;
        const loading = entry ? entry.loading : true;
        return (
          <section key={runner.deviceId} className="nara-settings-card nara-plugin-runner-card">
            <div className="nara-plugin-runner-head">
              <div className="nara-plugin-runner-title">
                <Monitor size={14} aria-hidden="true" />
                <span>{runner.name}</span>
              </div>
              {loading && <span className="nara-working-light" aria-hidden="true" />}
              {!loading && catalog?.status === 'supported' && (
                <span className="nara-plugin-runner-count">{catalog.plugins.length}</span>
              )}
              {catalog?.hasMarket && (
                <button
                  type="button"
                  className="nara-icon-btn"
                  title={t('plugins.market')}
                  aria-label={t('plugins.market')}
                  onClick={() => onOpenMarket(runner.deviceId)}
                >
                  <Store size={14} aria-hidden="true" />
                </button>
              )}
            </div>

            {listPluginOperations({ scope: authScopeKey, runnerId: runner.deviceId })
              .filter((operation) => operation.kind === 'install')
              .map((operation) => (
                <div key={operation.operationId} className="nara-plugin-row">
                  <button
                    type="button"
                    className="nara-plugin-row-main"
                    onClick={() => onOpenMarket(runner.deviceId, operation.update!.pluginId)}
                  >
                    <span className="nara-plugin-row-copy">
                      <span className="nara-plugin-row-title-line">
                        <span className="nara-plugin-row-name">{operation.name}</span>
                        <InstallState operation={operation} />
                      </span>
                    </span>
                    <ChevronRight size={15} aria-hidden="true" />
                  </button>
                </div>
              ))}
            {loading && !catalog ? (
              <div className="nara-plugin-loading-row">
                <span className="nara-working-light" aria-hidden="true" />
                <span>{t('plugins.loading')}</span>
              </div>
            ) : catalog?.status === 'unsupported' ? (
              <div className="nara-plugin-state-note">{t('plugins.unsupportedRunner')}</div>
            ) : catalog?.status === 'error' ? (
              <div className="nara-plugin-error-card" role="alert">
                <div className="nara-plugin-error-row">
                  <AlertCircle size={15} aria-hidden="true" />
                  <span>{t('plugins.error.listFailed')}</span>
                </div>
                <button
                  type="button"
                  className="nara-btn-secondary nara-plugin-retry-btn"
                  onClick={() => void loadRunner(runner.deviceId, false)}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>{t('plugins.retry')}</span>
                </button>
              </div>
            ) : !catalog || catalog.plugins.length === 0 ? (
              <div className="nara-plugin-state-note">{t('plugins.empty')}</div>
            ) : (
              <div className="nara-plugin-list">
                {catalog.plugins.map((plugin) => {
                  const toggleKey = `${runner.deviceId}::${plugin.id}`;
                  const operation = operationOf(runner.deviceId, plugin.id);
                  const busy = operation?.phase === 'running';
                  return (
                    <div
                      key={plugin.id}
                      className={`nara-plugin-row${plugin.enabled ? '' : ' is-disabled'}`}
                      data-testid={`nara-plugin-row-${plugin.id}`}
                    >
                      <button
                        type="button"
                        className="nara-plugin-row-main"
                        onClick={() => onSelectPlugin(runner.deviceId, plugin.id)}
                      >
                        <PluginAvatar plugin={plugin} size={28} />
                        <span className="nara-plugin-row-copy">
                          <span className="nara-plugin-row-title-line">
                            <span className="nara-plugin-row-name">{plugin.name}</span>
                            {operation && (
                              <span className={`nara-settings-pill${busy && !operation.question ? '' : ' nara-plugin-pill-warn'}`}>
                                {operation.question
                                  ? t('plugins.update.waiting')
                                  : operation.update
                                    ? t(busy ? 'plugins.update.running' : 'plugins.update.failed')
                                    : t(busy ? 'plugins.uninstall.running' : 'plugins.uninstall.failed')}
                              </span>
                            )}
                            {!operation && plugin.update && (
                              <span
                                role="img"
                                className="nara-plugin-row-update"
                                aria-label={t('plugins.update.available')}
                                title={t('plugins.update.available')}
                              >
                                <CircleArrowUp size={14} aria-hidden="true" />
                              </span>
                            )}
                            {!plugin.enabled && (
                              <span className="nara-settings-pill">{t('plugins.disabled')}</span>
                            )}
                            {plugin.enabled &&
                              (plugin.approval.state === 'invalid' ||
                                plugin.approval.state === 'legacy-unapproved') && (
                                <span className="nara-settings-pill nara-plugin-pill-warn">
                                  {plugin.approval.state === 'invalid'
                                    ? t('plugins.approval.invalid')
                                    : t('plugins.approval.pending')}
                                </span>
                              )}
                            {plugin.enabled &&
                              plugin.statusLabel &&
                              plugin.statusTone === 'warning' && (
                                <span className="nara-settings-pill nara-plugin-pill-warn">
                                  {plugin.statusLabel}
                                </span>
                              )}
                            {plugin.accountReconnect && (
                              <span
                                className="nara-settings-pill nara-plugin-pill-warn is-wrapping"
                                title={reconnectText(plugin, runner.name)}
                              >
                                {t('plugins.reconnect')}
                              </span>
                            )}
                          </span>
                          {plugin.description && (
                            <span className="nara-plugin-row-desc">{plugin.description}</span>
                          )}
                        </span>
                      </button>

                      <div className="nara-plugin-row-actions">
                        {busy && !operation.question && <span className="nara-working-light" aria-hidden="true" />}
                        {plugin.enabled &&
                          !busy &&
                          plugin.surfaces.map((surface) => (
                            <button
                              key={surface}
                              type="button"
                              className="nara-icon-btn"
                              title={surfaceLabel(surface)}
                              aria-label={surfaceLabel(surface)}
                              onClick={() => onOpenPluginSurface(runner.deviceId, plugin.id, surface)}
                            >
                              <SurfaceIcon surface={surface} />
                            </button>
                          ))}
                        {plugin.canToggle && !busy && (
                          <>
                            {togglingKeys.has(toggleKey) && (
                              <span className="nara-working-light" aria-hidden="true" />
                            )}
                            <button
                              type="button"
                              role="switch"
                              aria-checked={plugin.enabled}
                              aria-busy={togglingKeys.has(toggleKey)}
                              aria-label={plugin.enabled ? t('plugins.disable') : t('plugins.enable')}
                              title={plugin.enabled ? t('plugins.disable') : t('plugins.enable')}
                              className={`nara-switch${plugin.enabled ? ' on' : ''}`}
                              disabled={togglingKeys.has(toggleKey)}
                              onClick={() => void handleToggleEnabled(runner.deviceId, plugin)}
                            >
                              <span className="nara-switch-thumb" />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          className="nara-icon-btn"
                          title={t('plugins.openSettings')}
                          aria-label={t('plugins.openSettings')}
                          onClick={() => onSelectPlugin(runner.deviceId, plugin.id)}
                        >
                          <ChevronRight size={15} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
