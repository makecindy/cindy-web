import { useEffect, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { api } from '../api';
import { useI18n, type MessageKey } from '../i18n';
import { isUnsupportedChannelError } from '../net/channelErrors';
import { usesExtraDirs } from '../threadExtraDirs';
import type { UnifiedThread } from '../types';
import { formatWorkdirDisplay } from './ComposerPickers';

interface FailedRemoval {
  dir: string;
  key: MessageKey;
  detail?: string;
}

/**
 * The folders this task's agent may read besides its own. New ones are given to the project, so a
 * task's own can only be taken away. The list is always what the computer last said.
 */
export function ThreadExtraFolders({ thread, canEdit }: { thread: UnifiedThread; canEdit: boolean }) {
  const { t } = useI18n();
  const [removing, setRemoving] = useState<string | null>(null);
  const [failed, setFailed] = useState<FailedRemoval | null>(null);
  const [changedInTurn, setChangedInTurn] = useState(false);
  // The answer to a removal can be here before the task list carries it.
  const [answer, setAnswer] = useState<{ dirs: string[]; over: string } | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);

  const listed = thread.extraDirs ?? [];
  const listedKey = listed.join('\n');
  const dirs = answer?.over === listedKey ? answer.dirs : listed;
  const running = thread.running;
  const runningRef = useRef(running);
  runningRef.current = running;

  useEffect(() => setAnswer(null), [listedKey]);

  useEffect(() => {
    if (!running) setChangedInTurn(false);
  }, [running]);

  // When only the answer was lost, the list still shows that the folder is gone.
  const settled = failed !== null && !dirs.includes(failed.dir);
  useEffect(() => {
    if (settled) setFailed(null);
  }, [settled]);

  // A removed folder takes the focused button with it.
  const wasRemoving = useRef(false);
  useEffect(() => {
    if (wasRemoving.current && removing === null && document.activeElement === document.body) {
      rowRef.current?.querySelector('button')?.focus({ preventScroll: true });
    }
    wasRemoving.current = removing !== null;
  }, [removing]);

  // The turn in progress still has a folder taken away during it, even the last one.
  const pendingTurn = changedInTurn && running;
  if ((dirs.length === 0 && !pendingTurn) || !usesExtraDirs(thread)) return null;

  const remove = async (dir: string) => {
    if (removing !== null) return;
    setRemoving(dir);
    setFailed(null);
    try {
      const kept = await api.removeThreadExtraDir(thread.id, dir);
      setAnswer({ dirs: kept, over: listedKey });
      if (kept.includes(dir)) setFailed({ dir, key: 'thread.sidebar.folders.failed' });
      else setChangedInTurn(runningRef.current);
    } catch (err) {
      setFailed({
        dir,
        key: isUnsupportedChannelError(err)
          ? 'thread.sidebar.folders.unsupported'
          : 'thread.sidebar.folders.failed',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
    setRemoving(null);
  };

  const error = settled ? null : failed;

  return (
    <div ref={rowRef} className="nara-rside-meta-row is-path nara-rside-folders">
      <dt className="nara-rside-meta-label">{t('thread.sidebar.folders.title')}</dt>
      {dirs.map((dir) => {
        const label = t('thread.sidebar.folders.remove', { name: formatWorkdirDisplay(dir).basename });
        return (
          <dd key={dir} className="nara-rside-meta-value-wrap">
            <span className="nara-rside-meta-path" title={dir}>
              {dir}
            </span>
            {canEdit && (
              <button
                type="button"
                className="nara-icon-btn nara-rside-copy-btn"
                aria-disabled={removing !== null || undefined}
                aria-busy={removing === dir || undefined}
                title={label}
                aria-label={label}
                onClick={() => void remove(dir)}
              >
                {removing === dir ? (
                  <Loader2 size={12} className="nara-spin" aria-hidden="true" />
                ) : (
                  <X size={12} aria-hidden="true" />
                )}
              </button>
            )}
          </dd>
        );
      })}
      {error && (
        <dd role="alert" className="nara-rside-usage-error" title={error.detail}>
          {t(error.key)}
        </dd>
      )}
      {pendingTurn && !error && (
        <dd role="status" className="nara-rside-usage-note">
          {t('thread.sidebar.folders.nextTurn')}
        </dd>
      )}
    </div>
  );
}
