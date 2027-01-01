import { useState } from 'react';
import { AlertCircle, CalendarClock, X } from 'lucide-react';
import {
  compareFailedScheduleRuns,
  scheduleFailureDetails,
  stripScheduleAutoResumePrefix,
} from '@cindy/maker-shared/schedule-model';
import { localizeCodedError } from '../../codedError';
import type { ErrorDiagnosisSource } from '../../errorDiagnosisPrompt';
import { useI18n } from '../../i18n';
import {
  describeScheduleRunFailure,
  describeScheduleRunPrecheck,
  failedRunSnapshot,
} from '../../scheduleFailureReason';
import type { FailedTaskRun } from '../../schedules';
import { DiagnoseErrorButton } from './DiagnoseErrorButton';

const DISMISSED_KEY = 'nara:schedule-failure-dismissed:v1';
const DISMISSED_LIMIT = 100;

interface DismissedRun {
  task: string;
  runId: string;
  firedAt: number;
}

function readDismissed(): DismissedRun[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter(
          (item) =>
            typeof item?.task === 'string' &&
            typeof item.runId === 'string' &&
            Number.isFinite(item.firedAt),
        )
      : [];
  } catch {
    return [];
  }
}

/** Render with a key per account and task, given as `task`. */
export function FailedScheduleNotice({
  task,
  failure: { schedule, run },
  onOpenAutomation,
  onDiagnose,
}: {
  task: string;
  failure: FailedTaskRun;
  onOpenAutomation?: () => void;
  onDiagnose?: (error: ErrorDiagnosisSource) => void;
}) {
  const { t, locale } = useI18n();
  const [dismissed, setDismissed] = useState(() =>
    readDismissed().find((item) => item.task === task),
  );
  const snapshot = failedRunSnapshot(run, schedule);
  // Also hides an earlier run that is the latest again after the dismissed one was deleted.
  if (
    dismissed &&
    (dismissed.runId === run.id || compareFailedScheduleRuns(dismissed, snapshot) >= 0)
  ) {
    return null;
  }

  const dismiss = () => {
    const entry = { task, runId: run.id, firedAt: run.firedAt };
    setDismissed(entry);
    try {
      const others = readDismissed().filter((item) => item.task !== task);
      localStorage.setItem(
        DISMISSED_KEY,
        JSON.stringify([...others, entry].slice(-DISMISSED_LIMIT)),
      );
    } catch {
      return;
    }
  };

  const reason = describeScheduleRunFailure(run, t, locale);
  const message = reason ?? t('thread.scheduleFailure.text');
  const detail =
    describeScheduleRunPrecheck(run, t)?.replaceAll('\n', ' · ') ??
    ((!reason || run.preRunBlocked) && snapshot.errorMsg
      ? localizeCodedError(stripScheduleAutoResumePrefix(snapshot.errorMsg), t, { locale })
      : null);
  const openLabel = t('thread.scheduleFailure.open');
  return (
    <div className="nara-msg-error nara-input-error-bar" role="status">
      <span className="nara-input-error-text">
        <AlertCircle size={14} className="nara-input-error-icon" />
        <span className="nara-auto-continue-text">
          <span>
            <strong>{schedule.name || t('automations.untitled')}</strong> · {message}
          </span>
          {detail && <span className="nara-auto-continue-detail">{detail}</span>}
        </span>
      </span>
      <span className="nara-input-error-actions">
        {onOpenAutomation && (
          <button
            type="button"
            className="nara-input-icon-btn"
            title={openLabel}
            aria-label={openLabel}
            onClick={onOpenAutomation}
          >
            <CalendarClock size={13} aria-hidden="true" />
          </button>
        )}
        {onDiagnose && snapshot.errorMsg && (
          <DiagnoseErrorButton
            onClick={() => onDiagnose({ message, details: scheduleFailureDetails(snapshot) })}
          />
        )}
        <button
          type="button"
          className="nara-input-icon-btn"
          title={t('thread.inputDismiss')}
          aria-label={t('thread.inputDismiss')}
          onClick={dismiss}
        >
          <X size={13} />
        </button>
      </span>
    </div>
  );
}
