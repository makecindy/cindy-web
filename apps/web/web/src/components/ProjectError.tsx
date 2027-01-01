import { useI18n, type MessageKey } from '../i18n';
import { PROJECT_ERROR_KEYS, type ProjectErrorCode } from '../projects';

/**
 * A failed project action: the failures the page has words for are named, anything else gets a
 * plain line with the device's own text kept on hover for a bug report.
 */
export function ProjectError({ message, reason }: { message: string; reason?: MessageKey }) {
  const { t } = useI18n();
  const known = Object.hasOwn(PROJECT_ERROR_KEYS, message)
    ? PROJECT_ERROR_KEYS[message as ProjectErrorCode]
    : null;
  return (
    <div className="nara-action-modal-err" role="alert" title={known ? undefined : message}>
      {t(known ?? reason ?? 'projects.actionFailed')}
    </div>
  );
}
