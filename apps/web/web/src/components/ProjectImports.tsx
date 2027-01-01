import { useState } from 'react';
import { CircleAlert, RotateCw, X } from 'lucide-react';
import { api } from '../api';
import { useI18n, type MessageKey } from '../i18n';
import {
  cloneProgressText,
  projectImportFailureKey,
  readableGitError,
  type ProjectImportAction,
} from '../projectImports';
import type { DeviceProjectImport } from '../useProjectImports';
import { ProjectError } from './ProjectError';

const ACTION_LABELS = {
  cancel: 'projects.clone.cancel',
  retry: 'projects.clone.retry',
  dismiss: 'projects.clone.dismiss',
} as const satisfies Record<ProjectImportAction, MessageKey>;

function ProjectImportRow({
  entry: { device, job },
  onActed,
}: {
  entry: DeviceProjectImport;
  onActed: (deviceId: string) => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState<ProjectImportAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const online = device.online && device.remoteControlEnabled;
  const failed = job.status === 'failed';
  const percent = job.progress?.percent;
  const status = failed
    ? t(projectImportFailureKey(job))
    : job.status === 'cancelling'
      ? t('projects.clone.cancelling')
      : cloneProgressText(job.progress, t);

  const act = async (action: ProjectImportAction) => {
    if (busy) return;
    setBusy(action);
    setError(null);
    try {
      await api.actOnProjectImport(device.deviceId, job.id, action);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      // Also when the answer was lost: the device may have done it.
      onActed(device.deviceId);
    }
  };
  const button = (action: ProjectImportAction) => {
    const label = t(ACTION_LABELS[action]);
    return (
      <button
        type="button"
        className="nara-icon-btn"
        disabled={!online || busy !== null}
        title={online ? label : t('threads.offlineTooltip', { title: label, device: device.name })}
        aria-label={`${label}: ${job.name}`}
        onClick={() => void act(action)}
      >
        {busy === action ? (
          <span className="nara-working-light" aria-hidden="true" />
        ) : action === 'retry' ? (
          <RotateCw size={14} />
        ) : (
          <X size={14} />
        )}
      </button>
    );
  };

  return (
    <li className={`nara-project-import${failed ? ' is-failed' : ''}`}>
      <span className="nara-project-import-glyph" aria-hidden="true">
        {failed ? <CircleAlert size={16} /> : online ? <span className="nara-working-light" /> : null}
      </span>
      <span className="nara-project-import-main">
        <span className="nara-projects-table-title">{job.name}</span>
        <span className="nara-projects-table-sub">
          <span className={`nara-dot ${online ? 'online' : ''}`} />
          <span>{device.name}</span>
        </span>
        <span className="nara-project-import-status" title={failed ? undefined : job.directory}>
          {online ? status : t('threads.offlineTooltip', { title: status, device: device.name })}
        </span>
        {failed && job.errorDetail && (
          <span className="nara-project-import-detail" lang="en">
            {readableGitError(job.errorDetail)}
          </span>
        )}
        {error && <ProjectError message={error} />}
      </span>
      {job.status === 'cloning' && button('cancel')}
      {failed && button('retry')}
      {failed && button('dismiss')}
      {!failed && online && (
        <span
          className={`nara-project-import-bar${percent === undefined ? ' is-unmeasured' : ''}`}
          role="progressbar"
          aria-label={job.name}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <span style={percent === undefined ? undefined : { width: `${percent}%` }} />
        </span>
      )}
    </li>
  );
}

/** Repositories on their way to becoming projects, and the ones that did not make it. */
export function ProjectImports({
  imports,
  onActed,
}: {
  imports: readonly DeviceProjectImport[];
  onActed: (deviceId: string) => void;
}) {
  // Once it is done, the project itself is in the list.
  const pending = imports.filter(({ job }) => job.status !== 'completed');
  if (pending.length === 0) return null;
  return (
    <ul className="nara-project-imports">
      {pending.map((entry) => (
        <ProjectImportRow
          key={`${entry.device.deviceId}:${entry.job.id}`}
          entry={entry}
          onActed={onActed}
        />
      ))}
    </ul>
  );
}
