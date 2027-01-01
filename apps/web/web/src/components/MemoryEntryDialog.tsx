import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Trash2 } from 'lucide-react';
import { MAKER_MEMORY_TITLE_MAX } from '@cindy/maker-shared/maker-memory-remote';
import { useI18n, type MessageKey } from '../i18n';
import {
  deleteMemoryEntry,
  isMemoryBodyTooLong,
  MemoryEntryError,
  memoryText,
  openMemoryEntry,
  rereadMemoryEntry,
  sameMemoryText,
  updateMemoryEntry,
  type MemoryEntry,
  type MemoryEntryTarget,
  type MemoryText,
} from '../net/makerMemory';
import { isAnswerLost } from '../net/uncertainDelivery';
import { ActionModal } from './ActionModal';
import { DiscardChangesDialog } from './DiscardChangesDialog';
import { useBackLayer } from '../app/useBackLayer';
import { MEMORY_TYPE_LABEL_KEYS } from './memoryTypeLabels';
import { Spinner } from './Spinner';

const isMissing = (error: unknown) => error instanceof MemoryEntryError && error.code === 'NOT_FOUND';

function problemOf(error: unknown, fallback: MessageKey): MessageKey {
  if (isAnswerLost(error)) return 'checkout.unconfirmed';
  if (!(error instanceof MemoryEntryError)) return fallback;
  if (error.changed) return 'message.memory.changed';
  if (error.code === 'NOT_FOUND') return 'message.memory.missing';
  if (error.code === 'UNSUPPORTED_CAPABILITY') return 'message.memory.needsUpdate';
  if (error.code === 'INVALID_PARAMS') return 'buddy.settings.err.invalidInput';
  if (error.code === 'PRECONDITION_FAILED' || error.code === 'MAKER_MEMORY_NOT_READY')
    return 'buddy.settings.err.unavailableNow';
  return fallback;
}

/** One saved memory of a computer. It is keyed by computer, conversation and memory. */
export function MemoryEntryDialog({
  deviceId,
  deviceName,
  online,
  target,
  onToast,
  onClose,
}: {
  deviceId: string;
  deviceName: string;
  online: boolean;
  target: MemoryEntryTarget;
  onToast?: (message: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(true);
  const [entry, setEntry] = useState<MemoryEntry | null>(null);
  const [draft, setDraft] = useState<MemoryText>({ title: '', body: '' });
  /** What the computer has instead, after somebody else changed the text that is being edited. */
  const [latest, setLatest] = useState<MemoryEntry | null>(null);
  /** A save that failed without a fresh copy may be tried again, even when the text looks unchanged. */
  const [unsaved, setUnsaved] = useState(false);
  const [busy, setBusy] = useState<'reading' | 'saving' | 'deleting' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [problem, setProblem] = useState<MessageKey | null>(null);

  const show = (next: MemoryEntry) => {
    setEntry(next);
    setDraft({ title: next.detail.title, body: next.detail.body });
    setLatest(null);
    setUnsaved(false);
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (entry) return;
    if (!online) {
      setBusy(null);
      return;
    }
    let stale = false;
    setBusy('reading');
    setProblem(null);
    openMemoryEntry(deviceId, target)
      .then(
        (next) => !stale && show(next),
        (error: unknown) =>
          !stale && setProblem(isAnswerLost(error) ? 'message.memory.loadFailed' : problemOf(error, 'message.memory.loadFailed')),
      )
      .finally(() => !stale && setBusy(null));
    return () => {
      stale = true;
    };
    // Read once, and again after a reconnect if that failed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  const gone = problem === 'message.memory.missing';
  const text = memoryText(draft);
  const dirty = entry !== null && !sameMemoryText(draft, entry.detail);
  const tooLong = isMemoryBodyTooLong(draft.body);
  const canSave = Boolean(online && !busy && !gone && text.title && text.body && !tooLong);

  /**
   * Whatever a failed write says, the computer's copy tells what happened to it. A write is bound to
   * the version it started from, so it is never repeated and cannot replace a newer one.
   */
  const settle = async (base: MemoryEntry, error: unknown, done: (now: MemoryEntry | null) => boolean, failed: MessageKey) => {
    if (!mountedRef.current) return false;
    let now: MemoryEntry | null | undefined;
    try {
      now = await rereadMemoryEntry(deviceId, base);
    } catch (failure) {
      if (isMissing(failure)) now = null;
    }
    if (!mountedRef.current) return false;
    if (now !== undefined && done(now)) return true;
    if (now === null) {
      setLatest(null);
      setProblem('message.memory.missing');
    } else if (now && now.detail.updatedAt !== base.detail.updatedAt) {
      if (failed === 'message.memory.deleteFailed' && !dirty) show(now);
      else setLatest(now);
      setProblem('message.memory.changed');
    } else {
      // Without a fresh copy, a newer version shown before may itself be outdated by now.
      if (!now && latest) {
        setLatest(null);
        setUnsaved(true);
      }
      setProblem(problemOf(error, failed));
    }
    return false;
  };

  const save = async (base: MemoryEntry) => {
    setBusy('saving');
    setProblem(null);
    const saved = await updateMemoryEntry(deviceId, base, text).then(
      () => mountedRef.current,
      (error: unknown) =>
        settle(base, error, (now) => now !== null && sameMemoryText(now.detail, text), 'message.memory.saveFailed'),
    );
    if (!mountedRef.current) return;
    setBusy(null);
    if (!saved) return;
    onToast?.(t('buddy.settings.memory.saved'));
    onClose();
  };

  const remove = async (base: MemoryEntry) => {
    setBusy('deleting');
    setProblem(null);
    const deleted = await deleteMemoryEntry(deviceId, base).then(
      () => mountedRef.current,
      (error: unknown) => settle(base, error, (now) => now === null, 'message.memory.deleteFailed'),
    );
    if (!mountedRef.current) return;
    setBusy(null);
    setConfirming(false);
    if (!deleted) return;
    onToast?.(t('buddy.settings.memory.deleted'));
    onClose();
  };

  const working = busy === 'saving' || busy === 'deleting';
  const shownProblem = online ? problem : 'automations.action.offlineHint';

  const close = () => {
    if (dirty || unsaved) setLeaving(true);
    else onClose();
  };
  useBackLayer(Boolean(dirty || unsaved), close, true);

  return createPortal(
    <ActionModal
      title={
        <>
          {t('buddy.settings.tab.memory')}
          {entry && <span className="nara-buddy-memory-badge">{t(MEMORY_TYPE_LABEL_KEYS[entry.detail.type])}</span>}
          {entry?.projectName && (
            <span className="nara-buddy-memory-badge nara-memory-dialog-project" title={entry.projectName}>
              {entry.projectName}
            </span>
          )}
        </>
      }
      titleId={titleId}
      className="nara-memory-dialog"
      closeLabel={t('overlay.close')}
      closeDisabled={working}
      closeButtonRef={closeRef}
      initialFocusRef={closeRef}
      onClose={close}
      onEscape={() => {
        if (working) return;
        if (confirming) setConfirming(false);
        else close();
      }}
      footerClassName="is-wrapping"
      footer={
        entry &&
        !gone &&
        (latest ? (
          <>
            <button
              type="button"
              className="nara-btn-secondary"
              disabled={working}
              onClick={() => {
                show(latest);
                setProblem(null);
              }}
            >
              {t('message.memory.useLatest')}
            </button>
            <button
              type="button"
              className="nara-btn-primary"
              disabled={!canSave}
              aria-busy={busy === 'saving'}
              onClick={() => void save(latest)}
            >
              {busy === 'saving' && <Spinner size={12} />}
              {t('message.memory.keepMine')}
            </button>
          </>
        ) : confirming ? (
          <Fragment key="confirm">
            <span className="nara-memory-dialog-ask">{t('buddy.settings.memory.confirmDelete')}</span>
            <button
              type="button"
              className="nara-btn-secondary"
              autoFocus
              disabled={working}
              onClick={() => setConfirming(false)}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="nara-btn-danger"
              disabled={!online || working}
              aria-busy={busy === 'deleting'}
              onClick={() => void remove(entry)}
            >
              {busy === 'deleting' && <Spinner size={12} />}
              {t('threadMenu.delete')}
            </button>
          </Fragment>
        ) : (
          <>
            <button
              type="button"
              className="nara-icon-btn nara-icon-btn-danger nara-memory-dialog-delete"
              disabled={!online || working}
              title={t('buddy.settings.memory.delete')}
              aria-label={t('buddy.settings.memory.delete')}
              onClick={() => setConfirming(true)}
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="nara-btn-primary"
              disabled={!canSave || !(dirty || unsaved)}
              aria-busy={busy === 'saving'}
              onClick={() => void save(entry)}
            >
              {busy === 'saving' && <Spinner size={12} />}
              {t('common.save')}
            </button>
          </>
        ))
      }
    >
      {entry ? (
        <>
          <label className="nara-buddy-field">
            <span className="nara-buddy-field-label">{t('buddy.settings.memory.entryTitle')}</span>
            <input
              type="text"
              className="nara-buddy-input"
              value={draft.title}
              maxLength={MAKER_MEMORY_TITLE_MAX}
              readOnly={working || gone}
              onChange={({ target: { value } }) => setDraft((prev) => ({ ...prev, title: value }))}
            />
          </label>
          <label className="nara-buddy-field">
            <span className="nara-buddy-field-label">{t('buddy.settings.memory.entryBody')}</span>
            <textarea
              className="nara-buddy-textarea"
              rows={8}
              value={draft.body}
              readOnly={working || gone}
              onChange={({ target: { value } }) => setDraft((prev) => ({ ...prev, body: value }))}
            />
          </label>
        </>
      ) : (
        busy === 'reading' && (
          <div className="nara-action-modal-loading" role="status" aria-label={t('plugins.loading')}>
            <Spinner size={14} />
          </div>
        )
      )}
      {shownProblem && (
        <p className="nara-action-modal-err" role="alert">
          {t(shownProblem, { device: deviceName })}
        </p>
      )}
      {tooLong && (
        <p className="nara-action-modal-err" role="alert">
          {t('buddy.settings.memory.bodyTooLong')}
        </p>
      )}
      {latest && (
        <div className="nara-memory-dialog-latest">
          <strong>{latest.detail.title}</strong>
          <p>{latest.detail.body}</p>
        </div>
      )}
      {leaving && <DiscardChangesDialog onKeep={() => setLeaving(false)} onDiscard={onClose} />}
    </ActionModal>,
    document.body,
  );
}
