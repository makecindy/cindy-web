import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, MessageSquare, RotateCcw, Search, SquarePen } from 'lucide-react';
import { api } from '../api';
import { formatThreadDisplayTitle, useI18n } from '../i18n';
import { isOrcaTeamWorkerThread } from '../orca';
import { isPluginPageThread } from '../pluginPageActivity';
import { leadDraftWithPlugin, type DraftChange } from '../pluginCommands';
import {
  isPluginUsableInTasks,
  type NaraInstalledPlugin,
  type RunnerPluginCatalogState,
} from '../plugins/pluginClient';
import { getThreadRecencyTimestamp } from '../threadFilters';
import type { UnifiedThread } from '../types';
import { ActionModal } from './ActionModal';

const TASK_LIMIT = 500;
/** When to ask again after the computer could not be asked. */
const RETRY_DELAYS_MS = [2_000, 10_000, 30_000];

function PluginTaskPicker({
  deviceId,
  onClose,
  onSelect,
}: {
  deviceId: string;
  onClose: () => void;
  onSelect: (thread: UnifiedThread) => void;
}) {
  const { t } = useI18n();
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [threads, setThreads] = useState<readonly UnifiedThread[] | 'loading' | 'failed'>('loading');

  useEffect(() => {
    let current = true;
    setThreads('loading');
    api.listThreads('active', TASK_LIMIT, deviceId).then(
      (response) => {
        if (!current) return;
        const tasks = response.threads.filter(
          (thread) =>
            thread.executorId === deviceId &&
            thread.status === 'active' &&
            !thread.isBuddyThread &&
            !isOrcaTeamWorkerThread(thread) &&
            !isPluginPageThread(thread),
        );
        const failed = response.cancelled || response.errors.length > 0;
        setThreads(
          failed && tasks.length === 0
            ? 'failed'
            : tasks.sort((a, b) => getThreadRecencyTimestamp(b) - getThreadRecencyTimestamp(a)),
        );
      },
      () => {
        if (current) setThreads('failed');
      },
    );
    return () => {
      current = false;
    };
  }, [attempt, deviceId]);

  const rows = useMemo(() => {
    const words = query.trim().toLowerCase();
    return typeof threads === 'string'
      ? []
      : threads.filter((thread) =>
          `${formatThreadDisplayTitle(thread.title, t)} ${thread.projectName ?? ''}`.toLowerCase().includes(words),
        );
  }, [query, t, threads]);

  return (
    <ActionModal
      title={t('plugins.chooseTask')}
      titleId="nara-plugin-task-title"
      closeLabel={t('overlay.close')}
      className="nara-plugin-picker-modal"
      initialFocusRef={searchRef}
      onClose={onClose}
    >
      <div className="nara-search-box nara-plugin-model-search">
        <Search size={13} className="nara-search-icon" aria-hidden="true" />
        <input
          ref={searchRef}
          type="text"
          className="nara-search-input"
          value={query}
          placeholder={t('automationEditor.searchThreads')}
          aria-label={t('automationEditor.searchThreads')}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="nara-plugin-model-list">
        {threads === 'loading' ? (
          <div className="nara-plugin-loading-row">
            <span className="nara-working-light" aria-hidden="true" />
            <span>{t('plugins.loading')}</span>
          </div>
        ) : threads === 'failed' ? (
          <div className="nara-plugin-error-card" role="alert">
            <div className="nara-plugin-error-row">
              <AlertCircle size={15} aria-hidden="true" />
              <span>{t('plugins.error.tasksFailed')}</span>
            </div>
            <button
              type="button"
              className="nara-btn-secondary nara-plugin-retry-btn"
              onClick={() => setAttempt((value) => value + 1)}
            >
              <RotateCcw size={13} aria-hidden="true" />
              <span>{t('plugins.retry')}</span>
            </button>
          </div>
        ) : rows.length === 0 ? (
          <div className="nara-popover-empty">
            {t(threads.length > 0 ? 'search.noResults' : 'automationEditor.noThreads')}
          </div>
        ) : (
          rows.map((thread) => (
            <button key={thread.id} type="button" className="nara-popover-row" onClick={() => onSelect(thread)}>
              <span className="nara-popover-row-body">
                <span className="nara-popover-row-title">{formatThreadDisplayTitle(thread.title, t)}</span>
                {thread.projectName && <span className="nara-popover-row-sub">{thread.projectName}</span>}
              </span>
            </button>
          ))
        )}
      </div>
    </ActionModal>
  );
}

/** Both only fill in a draft; the user still writes and sends the message. */
export function PluginTaskActions({
  deviceId,
  plugin,
  catalog,
  onNewTask,
  onUseInTask,
}: {
  deviceId: string;
  plugin: NaraInstalledPlugin;
  catalog: RunnerPluginCatalogState;
  onNewTask: (change: DraftChange) => void;
  onUseInTask: (thread: UnifiedThread, change: DraftChange) => void;
}) {
  const { t, locale } = useI18n();
  const [usable, setUsable] = useState(false);
  const [choosing, setChoosing] = useState(false);

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async (retry: number) => {
      const next = await isPluginUsableInTasks(deviceId, plugin.id, { locale });
      if (!current) return;
      if (next !== null) setUsable(next);
      else if (retry < RETRY_DELAYS_MS.length) timer = setTimeout(() => void ask(retry + 1), RETRY_DELAYS_MS[retry]);
    };
    void ask(0);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // The catalog is read again whenever the computer reports a change to its plugins.
  }, [catalog, deviceId, locale, plugin.id]);

  if (!usable) return null;
  const change = leadDraftWithPlugin(
    plugin.composer,
    catalog.plugins.flatMap((other) => other.composer ?? []),
    t('plugins.taskDraft', { name: plugin.name }),
  );
  return (
    <div className="nara-plugin-task-actions">
      <button type="button" className="nara-btn-secondary" onClick={() => onNewTask(change)}>
        <SquarePen size={14} aria-hidden="true" />
        <span>{t('plugins.newTask')}</span>
      </button>
      <button type="button" className="nara-btn-secondary" onClick={() => setChoosing(true)}>
        <MessageSquare size={14} aria-hidden="true" />
        <span>{t('plugins.chooseTask')}</span>
      </button>
      {choosing && (
        <PluginTaskPicker
          deviceId={deviceId}
          onClose={() => setChoosing(false)}
          onSelect={(thread) => {
            setChoosing(false);
            onUseInTask(thread, change);
          }}
        />
      )}
    </div>
  );
}
