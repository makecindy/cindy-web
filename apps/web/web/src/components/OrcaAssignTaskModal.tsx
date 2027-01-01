import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Send } from 'lucide-react';
import { localizeCodedError } from '../codedError';
import { useI18n } from '../i18n';
import { isImeComposing } from '../ime';
import type { OrcaAssignmentFailure } from '../orcaAssignment';
import { ActionModal } from './ActionModal';
import { Spinner } from './Spinner';

export function OrcaAssignTaskModal({
  workerName,
  unsettled,
  busyWorker,
  unavailable,
  onAssign,
  onClose,
  onToast,
}: {
  workerName: string;
  /** A task this Worker did not take, or may not have taken, to go on with. */
  unsettled: { task: string; unconfirmed: boolean } | null;
  busyWorker: boolean;
  /** Why nothing can be sent right now. */
  unavailable: string | null;
  onAssign: (task: string) => Promise<OrcaAssignmentFailure | null>;
  onClose: () => void;
  onToast?: (message: string, kind?: 'info' | 'error') => void;
}) {
  const { t, locale } = useI18n();
  const describe = (failure: OrcaAssignmentFailure) =>
    failure.kind === 'failed'
      ? t('orca.assign.failed', {
          name: workerName,
          reason: localizeCodedError(failure.reason ?? '', t, { locale }).replace(
            /^(?:\[[A-Z0-9_]+\]\s*)+/,
            '',
          ),
        }).trim()
      : t(`orca.assign.${failure.kind}`, { name: workerName });
  const [task, setTask] = useState(unsettled?.task ?? '');
  const [error, setError] = useState(() =>
    unsettled?.unconfirmed ? describe({ kind: 'unconfirmed' }) : null,
  );
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const submit = async () => {
    const trimmed = task.trim();
    if (!trimmed || sending || unavailable) return;
    setSending(true);
    setError(null);
    const failure = await onAssign(trimmed);
    if (!mountedRef.current) {
      if (failure) onToast?.(describe(failure), 'error');
      return;
    }
    setSending(false);
    if (failure) setError(describe(failure));
    else onClose();
  };

  return (
    <ActionModal
      title={`${t('orca.assign.action')} · ${workerName}`}
      titleId="nara-orca-assign-title"
      className="nara-orca-modal"
      wrapBody={false}
      onClose={onClose}
      closeLabel={t('overlay.close')}
      closeTitle={t('overlay.close')}
      closeDisabled={sending}
      initialFocusRef={inputRef}
    >
      <form
        className="nara-orca-modal-body"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="nara-orca-task-box">
          <textarea
            ref={inputRef}
            className="nara-orca-task-textarea"
            rows={5}
            value={task}
            onChange={(event) => setTask(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
              if (isImeComposing(event)) return;
              event.preventDefault();
              void submit();
            }}
            placeholder={t('orca.assign.placeholder')}
            aria-label={t('orca.assign.placeholder')}
            disabled={sending}
          />
        </div>
        <p className="nara-orca-field-hint" role={unavailable ? 'status' : undefined}>
          {unavailable ??
            [busyWorker && t('orca.assign.queuedHint'), t('orca.assign.hint')].filter(Boolean).join(' ')}
        </p>
        {error && (
          <div className="nara-orca-modal-error" role="alert">
            <AlertCircle size={14} />
            <span>{error}</span>
          </div>
        )}
        <div className="nara-orca-modal-footer">
          <button type="button" className="nara-btn-secondary" onClick={onClose} disabled={sending}>
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            className="nara-btn-primary"
            disabled={sending || !task.trim() || Boolean(unavailable)}
          >
            {sending ? <Spinner size={12} /> : <Send size={14} />}
            <span>{t('orca.assign.submit')}</span>
          </button>
        </div>
      </form>
    </ActionModal>
  );
}
