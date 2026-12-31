import { useEffect, useState } from 'react';
import type { PresentationLocalizer } from '@cindy/maker-shared/presentation-localization';
import {
  buildScheduleDeletePreview,
  DELETE_PREVIEW_RUN_LIMIT,
  describeScheduleDeletePreview,
} from '@cindy/maker-shared/schedule-delete';
import { api } from '../../api';
import { useI18n, type I18nContextValue } from '../../i18n';
import type { UnifiedSchedule } from '../../types';
import { automationActionErrorText } from './automationErrors';
import { ActionModal } from '../ActionModal';
import { Spinner } from '../Spinner';

const MAX_PREVIEW_WAIT_MS = 5_000;

function useDeletePreview(
  schedule: UnifiedSchedule,
  t: I18nContextValue['t'],
): { pending: boolean; text: string | null } {
  const { id, targetThreadId } = schedule;
  const [pending, setPending] = useState(true);
  const [inflight, setInflight] = useState(0);
  const [listedThreadIds, setListedThreadIds] = useState<string[] | null>(null);

  useEffect(() => {
    let active = true;
    const countInflight = api.getScheduleInflightCount(id).then((count) => {
      if (active) setInflight(count);
    });
    const listTasks = api.listScheduleRuns(id, DELETE_PREVIEW_RUN_LIMIT).then((runs) => {
      if (active) setListedThreadIds(runs.flatMap((run) => run.threadId ?? []));
    });
    const stopWaiting = () => {
      if (active) setPending(false);
    };
    void Promise.allSettled([countInflight, listTasks]).then(stopWaiting);
    // The preview informs the choice; a slow computer must not block it.
    const timer = setTimeout(stopWaiting, MAX_PREVIEW_WAIT_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id]);

  if (pending) return { pending, text: null };
  // The cached links can miss older tasks, so only the full history gives a count.
  if (!listedThreadIds) {
    const text =
      inflight > 0
        ? t('automationRuns.deletePreview.withInflight', { count: inflight, tasks: '' }).trim()
        : null;
    return { pending, text };
  }
  const localizer: PresentationLocalizer = {
    translate: (key, fallback, values = {}) => {
      const count = Number(values.count ?? 0);
      if (key.endsWith('.noSessions')) return t('automationRuns.deletePreview.none');
      if (key.endsWith('.sessions')) return t('automationRuns.deletePreview.tasks', { count });
      if (key.endsWith('.withInflight')) {
        return t('automationRuns.deletePreview.withInflight', { count, tasks: String(values.sessions) });
      }
      return fallback;
    },
  };
  const text = describeScheduleDeletePreview(
    buildScheduleDeletePreview([], inflight, listedThreadIds, targetThreadId ?? undefined),
    localizer,
  );
  return { pending, text };
}

export function DeleteAutomationDialog({
  schedule,
  onClose,
  onDelete,
}: {
  schedule: UnifiedSchedule;
  onClose: () => void;
  onDelete: () => Promise<unknown>;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { pending, text: preview } = useDeletePreview(schedule, t);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onDelete();
      onClose();
    } catch (failure) {
      setError(automationActionErrorText(failure, t));
      setBusy(false);
    }
  };
  return (
    <ActionModal
      variant="confirm"
      title={t('automations.action.deleteTitle')}
      titleId="nara-delete-automation-title"
      closeDisabled={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nara-btn-secondary" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="nara-btn-danger" disabled={busy || pending} onClick={() => void confirm()}>
            {t('automations.action.delete')}
          </button>
        </>
      }
    >
      <p className="nara-confirm-dialog-body">{error ?? schedule.name}</p>
      {(pending || preview) && !error && (
        <p className="nara-confirm-dialog-desc" aria-live="polite" aria-busy={pending}>
          {pending ? <Spinner size={13} /> : preview}
        </p>
      )}
    </ActionModal>
  );
}
